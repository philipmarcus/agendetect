"""Tests for Shared-JA4/Device swarm fan-out detection and Tier 2 session traversal scoring."""

from __future__ import annotations

from graph.models import PolicyConfig
from graph.scoring import (
    SWARM_SCORE_MAX,
    SWARM_SCORE_MIN,
    SessionGraphFeatures,
    SwarmCandidate,
    evaluate_swarm_cluster,
    filter_ambiguous_sessions,
    score_session_traversal,
)


class TestSwarmClusterScoring:
    def test_shared_ja4_across_four_ips_with_low_entropy_triggers_swarm(self) -> None:
        cand = SwarmCandidate(
            fingerprint_type="ja4",
            fingerprint_hash="ja4_h2_t13_9a4c1e2b",
            distinct_ips=6,
            distinct_sessions=8,
            avg_pointer_entropy=0.12,
            ips=[f"198.51.100.{i}" for i in range(1, 7)],
            session_ids=[f"ses_sw_{i}" for i in range(1, 9)],
            top_endpoints=["/catalog/gpu-clusters", "/pricing"],
            hosting_ratio=1.0,
            headless_count=3,
            trap_hits=0,
        )
        res = evaluate_swarm_cluster(cand, now_ms=1798183800000)
        assert res is not None
        assert res.cluster_id == "cls_ja4_h2_t13_9a4c1e2b"
        assert res.classification == "scraper_swarm"
        assert SWARM_SCORE_MIN <= res.risk_score <= SWARM_SCORE_MAX
        assert res.distinct_ips == 6
        assert res.distinct_sessions == 8

        redis_payload = res.to_redis_dict()
        assert set(redis_payload.keys()) == {
            "cluster_id",
            "fingerprint_type",
            "fingerprint_hash",
            "distinct_ips",
            "distinct_sessions",
            "sample_ips",
            "top_endpoints",
            "risk_score",
            "classification",
            "reason",
            "updated_at",
        }

    def test_shared_device_with_five_unverified_sessions_on_fewer_ips_triggers_swarm(self) -> None:
        cand = SwarmCandidate(
            fingerprint_type="device",
            fingerprint_hash="dev_83ab901c22f1",
            distinct_ips=2,
            distinct_sessions=5,
            avg_pointer_entropy=0.0,
            ips=["203.0.113.10", "203.0.113.11"],
            session_ids=[f"ses_dev_{i}" for i in range(5)],
            top_endpoints=["/api/products"],
            hosting_ratio=0.5,
        )
        res = evaluate_swarm_cluster(cand, now_ms=1798183800000)
        assert res is not None
        assert res.cluster_id == "cls_device_83ab901c22f1"
        assert SWARM_SCORE_MIN <= res.risk_score <= SWARM_SCORE_MAX

    def test_shared_browser_ja4_with_human_pointer_entropy_is_not_flagged_as_swarm(self) -> None:
        cand = SwarmCandidate(
            fingerprint_type="ja4",
            fingerprint_hash="ja4_real_chrome_macos",
            distinct_ips=15,
            distinct_sessions=20,
            avg_pointer_entropy=2.85,  # >= 1.0 human mouse movement
            ips=[f"192.0.2.{i}" for i in range(15)],
            session_ids=[f"ses_hum_{i}" for i in range(20)],
        )
        assert evaluate_swarm_cluster(cand, now_ms=1798183800000) is None

    def test_large_swarm_score_caps_at_0_97(self) -> None:
        cand = SwarmCandidate(
            fingerprint_type="ja4",
            fingerprint_hash="ja4_massive_botnet",
            distinct_ips=200,
            distinct_sessions=500,
            avg_pointer_entropy=0.0,
            hosting_ratio=1.0,
            headless_count=500,
            trap_hits=40,
        )
        res = evaluate_swarm_cluster(cand, now_ms=1798183800000)
        assert res is not None
        assert res.risk_score == SWARM_SCORE_MAX


class TestSessionTraversalAndAmbiguousRouting:
    def _base_features(self, **overrides: object) -> SessionGraphFeatures:
        defaults: dict[str, object] = {
            "session_id": "ses_test",
            "site_id": "demo.agendetect.com",
            "ua": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0 Safari/537.36",
            "edge_risk_score": 0.20,
            "current_risk_score": 0.20,
            "current_classification": "human",
            "first_seen": 1798183800000,
            "last_seen": 1798183815000,
            "request_count": 3,
            "hit_edges_count": 3,
            "distinct_endpoints": 2,
            "hit_trap": False,
            "pointer_entropy": 0.0,
            "scroll_entropy": 0.0,
            "webdriver": False,
            "software_gl": False,
            "ip": "192.0.2.55",
            "asn": "AS7922",
            "is_hosting": False,
            "ja4": "ja4_chrome",
            "ja4_ip_count": 1,
            "device_fp": "",
            "device_ip_count": 1,
            "agent_id": "",
            "agent_verified": False,
            "has_final_verdict": False,
        }
        defaults.update(overrides)
        return SessionGraphFeatures(**defaults)  # type: ignore[arg-type]

    def test_human_with_organic_pointer_entropy_scores_low_human(self) -> None:
        feat = self._base_features(
            session_id="ses_human_1",
            edge_risk_score=0.15,
            device_fp="dev_apple_m3",
            pointer_entropy=3.42,
            scroll_entropy=1.75,
            request_count=4,
            distinct_endpoints=3,
        )
        res = score_session_traversal(feat)
        assert res.classification == "human"
        assert res.graph_score < 0.40
        assert not res.is_ambiguous(PolicyConfig())

    def test_verified_agent_stays_low_risk_and_never_ambiguous(self) -> None:
        feat = self._base_features(
            session_id="ses_perplexity",
            ua="PerplexityBot-Verified/2.0",
            edge_risk_score=0.05,
            is_hosting=True,
            asn="AS16509",
            request_count=20,
            distinct_endpoints=18,
            agent_id="ag_perplexity_verified",
            agent_verified=True,
        )
        res = score_session_traversal(feat)
        assert res.classification == "verified_agent"
        assert res.graph_score <= 0.10
        assert not res.is_ambiguous(PolicyConfig())

    def test_stealth_browser_ua_agent_without_telemetry_lands_in_ambiguous_band(self) -> None:
        feat = self._base_features(
            session_id="ses_stealth_ambig",
            edge_risk_score=0.42,
            is_hosting=True,
            asn="AS24940",
            device_fp="",
            pointer_entropy=0.0,
            request_count=5,
            hit_edges_count=5,
            distinct_endpoints=4,
        )
        policy = PolicyConfig(ambiguous_low=0.40, ambiguous_high=0.75)
        res = score_session_traversal(feat)
        assert 0.40 <= res.graph_score <= 0.75
        assert res.classification == "unverified_agent"
        assert res.is_ambiguous(policy)
        assert [s.session_id for s in filter_ambiguous_sessions([res], policy)] == [
            "ses_stealth_ambig"
        ]

    def test_trap_hit_scores_at_least_0_95_and_bypasses_ambiguous_llm_queue(self) -> None:
        feat = self._base_features(
            session_id="ses_trap_bot",
            hit_trap=True,
            edge_risk_score=0.50,
        )
        policy = PolicyConfig()
        res = score_session_traversal(feat)
        assert res.graph_score >= 0.95
        assert res.classification == "unverified_agent"
        assert not res.is_ambiguous(policy)
