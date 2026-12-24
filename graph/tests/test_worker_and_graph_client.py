"""Tests for GraphClient Bolt execution, Redis Hot Cache writebacks, and ambiguous [0.40, 0.75] routing."""

from __future__ import annotations

import json
from typing import Any

import pytest

from graph.graph_client import (
    CYPHER_COUNT_SESSIONS,
    CYPHER_PRUNE_SESSIONS,
    GraphClient,
)
from graph.models import PolicyConfig, normalize_stream_event
from graph.scoring import (
    ClusterScoringReport,
    SessionScoreResult,
    SwarmClusterResult,
)
from graph.worker import (
    ACTIVE_CLUSTERS_KEY,
    CONSUMER_GROUP,
    HOT_CACHE_TTL_SEC,
    LIVE_PUBSUB_CHANNEL,
    POLICY_HASH_KEY,
    STREAM_ADJUDICATE_KEY,
    STREAM_EVENTS_KEY,
    GraphWorker,
    seed_default_policy,
    sync_scoring_to_redis,
)


class FakeRedisPipeline:
    def __init__(self, store: "FakeRedis") -> None:
        self._store = store
        self._ops: list[tuple[str, tuple[Any, ...], dict[str, Any]]] = []

    def hget(self, key: str, field: str) -> "FakeRedisPipeline":
        self._ops.append(("hget", (key, field), {}))
        return self

    def hset(
        self,
        key: str,
        field: str | None = None,
        value: str | None = None,
        mapping: dict[str, str] | None = None,
    ) -> "FakeRedisPipeline":
        self._ops.append(("hset", (key, field, value), {"mapping": mapping}))
        return self

    def expire(self, key: str, ttl_sec: int) -> "FakeRedisPipeline":
        self._ops.append(("expire", (key, ttl_sec), {}))
        return self

    def execute(self) -> list[Any]:
        results: list[Any] = []
        for method_name, args, kwargs in self._ops:
            fn = getattr(self._store, method_name)
            results.append(fn(*args, **kwargs))
        self._ops.clear()
        return results


class FakeRedis:
    """In-memory Redis fake implementing hashes, TTLs, NX cooldown locks, Pub/Sub, and Streams."""

    def __init__(self) -> None:
        self.hashes: dict[str, dict[str, str]] = {}
        self.kv: dict[str, str] = {}
        self.ttls: dict[str, int] = {}
        self.published: list[tuple[str, str]] = []
        self.streams: dict[str, list[tuple[str, dict[str, str]]]] = {}
        self.acked: list[tuple[str, str, tuple[str, ...]]] = []
        self.groups: set[tuple[str, str]] = set()
        self._seq = 1

    def ping(self) -> bool:
        return True

    def close(self) -> None:
        pass

    def pipeline(self, transaction: bool = False) -> FakeRedisPipeline:
        return FakeRedisPipeline(self)

    def hsetnx(self, key: str, field: str, value: str) -> int:
        bucket = self.hashes.setdefault(key, {})
        if field in bucket:
            return 0
        bucket[field] = value
        return 1

    def hset(
        self,
        key: str,
        field: str | None = None,
        value: str | None = None,
        mapping: dict[str, str] | None = None,
    ) -> int:
        bucket = self.hashes.setdefault(key, {})
        added = 0
        if field is not None and value is not None:
            if field not in bucket:
                added += 1
            bucket[field] = str(value)
        if mapping:
            for k, v in mapping.items():
                if k not in bucket:
                    added += 1
                bucket[k] = str(v)
        return added

    def hget(self, key: str, field: str) -> str | None:
        return self.hashes.get(key, {}).get(field)

    def hgetall(self, key: str) -> dict[str, str]:
        return dict(self.hashes.get(key, {}))

    def hdel(self, key: str, *fields: str) -> int:
        bucket = self.hashes.get(key, {})
        removed = 0
        for f in fields:
            if f in bucket:
                del bucket[f]
                removed += 1
        return removed

    def expire(self, key: str, ttl_sec: int) -> bool:
        self.ttls[key] = ttl_sec
        return True

    def set(
        self,
        key: str,
        value: str,
        ex: int | None = None,
        nx: bool = False,
    ) -> bool:
        if nx and key in self.kv:
            return False
        self.kv[key] = str(value)
        if ex is not None:
            self.ttls[key] = ex
        return True

    def publish(self, channel: str, message: str) -> int:
        self.published.append((channel, message))
        return 1

    def xgroup_create(
        self,
        name: str,
        groupname: str,
        id: str = "0",
        mkstream: bool = False,
    ) -> bool:
        if mkstream:
            self.streams.setdefault(name, [])
        self.groups.add((name, groupname))
        return True

    def xadd(
        self,
        name: str,
        fields: dict[str, str],
        maxlen: int | None = None,
        approximate: bool = True,
    ) -> str:
        msg_id = f"1798183800000-{self._seq}"
        self._seq += 1
        bucket = self.streams.setdefault(name, [])
        bucket.append((msg_id, {str(k): str(v) for k, v in fields.items()}))
        if maxlen is not None and len(bucket) > maxlen:
            del bucket[:-maxlen]
        return msg_id

    def xack(self, stream: str, group: str, *msg_ids: str) -> int:
        self.acked.append((stream, group, msg_ids))
        return len(msg_ids)


class FakeBoltResult:
    def __init__(self, rows: list[dict[str, Any]] | None = None) -> None:
        self._rows = rows or []

    def __iter__(self):
        return iter(self._rows)

    def single(self) -> dict[str, Any] | None:
        return self._rows[0] if self._rows else None

    def consume(self) -> None:
        return None


class FakeBoltSession:
    def __init__(self, driver: "FakeBoltDriver") -> None:
        self._driver = driver

    def __enter__(self) -> "FakeBoltSession":
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        return None

    def run(self, query: str, **params: Any) -> FakeBoltResult:
        self._driver.executed.append((query.strip(), params))
        handler = self._driver.handler
        if handler is not None:
            return handler(query.strip(), params)
        return FakeBoltResult()


class FakeBoltDriver:
    def __init__(self, handler: Any = None) -> None:
        self.executed: list[tuple[str, dict[str, Any]]] = []
        self.handler = handler
        self.closed = False

    def session(self) -> FakeBoltSession:
        return FakeBoltSession(self)

    def close(self) -> None:
        self.closed = True


class TestGraphClientBoltWrapper:
    def test_initialize_schema_tolerates_index_already_exists(self) -> None:
        calls = 0

        def handler(query: str, _params: dict[str, Any]) -> FakeBoltResult:
            nonlocal calls
            calls += 1
            if calls in (2, 5):
                raise RuntimeError("ClientError: Index already exists on :IP(addr)")
            return FakeBoltResult()

        driver = FakeBoltDriver(handler=handler)
        client = GraphClient(driver=driver)  # type: ignore[arg-type]
        applied = client.initialize_schema()
        assert len(driver.executed) == 8
        assert applied == 6

    def test_initialize_schema_reraises_unexpected_errors(self) -> None:
        def handler(_query: str, _params: dict[str, Any]) -> FakeBoltResult:
            raise RuntimeError("SyntaxError: unexpected token")

        driver = FakeBoltDriver(handler=handler)
        client = GraphClient(driver=driver)  # type: ignore[arg-type]
        with pytest.raises(RuntimeError, match="SyntaxError"):
            client.initialize_schema()

    def test_ingest_events_executes_only_needed_unwind_batches(self) -> None:
        driver = FakeBoltDriver()
        client = GraphClient(driver=driver)  # type: ignore[arg-type]

        ev1 = normalize_stream_event(
            {
                "session_id": "ses_1",
                "ip": "203.0.113.1",
                "asn": "AS16509",
                "ja4": "ja4_abc",
                "event_type": "http",
                "path": "/pricing",
                "risk_score": "0.32",
                "classification": "human",
            }
        )
        ev2 = normalize_stream_event(
            {
                "session_id": "ses_1",
                "ip": "203.0.113.1",
                "device_fp": "dev_xyz",
                "event_type": "telemetry",
                "pointer_entropy": "2.9",
                "risk_score": "0.10",
                "classification": "human",
            }
        )
        assert ev1 and ev2
        count = client.ingest_events([ev1, ev2])
        assert count == 2
        # Core (2) + IP/ASN (2) + JA4 (1) + Device (1) + HTTP_HIT (1); NO AgentIdentity query
        assert len(driver.executed) == 5
        queries_text = "\n".join(q for q, _ in driver.executed)
        assert "AgentIdentity" not in queries_text
        assert "JA4Fingerprint" in queries_text
        assert "DeviceFingerprint" in queries_text

    def test_prune_old_sessions_only_deletes_when_above_5000(self) -> None:
        total_sessions = 4200

        def handler(query: str, _params: dict[str, Any]) -> FakeBoltResult:
            if query == CYPHER_COUNT_SESSIONS.strip():
                return FakeBoltResult([{"total": total_sessions}])
            if query == CYPHER_PRUNE_SESSIONS.strip():
                return FakeBoltResult([{"deleted": 350}])
            return FakeBoltResult([{"deleted": 40}])

        driver = FakeBoltDriver(handler=handler)
        client = GraphClient(driver=driver)  # type: ignore[arg-type]

        assert client.prune_old_sessions(now_ms=1798183800000) == 0
        assert len(driver.executed) == 1

        total_sessions = 6100
        assert client.prune_old_sessions(now_ms=1798183800000) == 350


class TestRedisHotCacheAndAmbiguousRouting:
    def test_sync_writes_clusters_hot_cache_ttls_live_pubsub_and_ambiguous_adjudicate_with_cooldown(
        self,
    ) -> None:
        fake_redis = FakeRedis()
        seed_default_policy(fake_redis)
        assert fake_redis.hget(POLICY_HASH_KEY, "ambiguous_low") == "0.40"
        assert fake_redis.hget(POLICY_HASH_KEY, "ambiguous_high") == "0.75"

        # Pre-populate a manual human_feedback override on one IP to verify we respect it
        fake_redis.hset(
            "ag:risk:ip:198.51.100.99",
            mapping={"score": "0.05", "classification": "human", "source": "human_feedback"},
        )
        # Pre-populate a stale cluster (>30 min old) to verify pruning from ag:clusters:active
        fake_redis.hset(
            ACTIVE_CLUSTERS_KEY,
            "cls_ja4_ancient",
            json.dumps({"cluster_id": "cls_ja4_ancient", "updated_at": 1000}),
        )

        now_ms = 1798183800000
        swarm_cluster = SwarmClusterResult(
            cluster_id="cls_ja4_9a4c1e2b",
            fingerprint_type="ja4",
            fingerprint_hash="ja4_h2_t13_9a4c1e2b",
            distinct_ips=5,
            distinct_sessions=6,
            sample_ips=["198.51.100.1", "198.51.100.2", "198.51.100.99"],
            ips=["198.51.100.1", "198.51.100.2", "198.51.100.99"],
            session_ids=["ses_sw_1", "ses_sw_2"],
            top_endpoints=["/catalog/gpu-clusters"],
            risk_score=0.93,
            confidence=0.95,
            classification="scraper_swarm",
            reason="shared_ja4_across_5_ips_6_sessions, low_pointer_entropy_0.05",
            rule_hint="throttle_or_block_ja4:ja4_h2_t13_9a4c1e2b",
            updated_at=now_ms,
        )

        session_scores = [
            # 1. Human (< 0.40) -> NOT queued to ag:adjudicate
            SessionScoreResult(
                session_id="ses_human",
                site_id="demo.agendetect.com",
                ip="192.0.2.1",
                ja4="ja4_chrome",
                device_fp="dev_mac",
                graph_score=0.14,
                confidence=0.85,
                classification="human",
                reasons=["organic_pointer_scroll_entropy"],
                rule_hint="monitor_session",
                agent_verified=False,
                has_final_verdict=False,
                hit_trap=False,
            ),
            # 2. Ambiguous stealth session #1 (0.40 <= 0.58 <= 0.75) -> QUEUED to ag:adjudicate!
            SessionScoreResult(
                session_id="ses_ambig_1",
                site_id="demo.agendetect.com",
                ip="203.0.113.50",
                ja4="ja4_stealth_1",
                device_fp="",
                graph_score=0.58,
                confidence=0.60,
                classification="unverified_agent",
                reasons=["hosting_asn_AS24940", "missing_device_telemetry_with_browser_ua"],
                rule_hint="monitor_session",
                agent_verified=False,
                has_final_verdict=False,
                hit_trap=False,
            ),
            # 3. Ambiguous boundary session #2 (exact 0.40 lower bound) -> QUEUED to ag:adjudicate!
            SessionScoreResult(
                session_id="ses_ambig_low_edge",
                site_id="demo.agendetect.com",
                ip="203.0.113.51",
                ja4="ja4_stealth_2",
                device_fp="",
                graph_score=0.40,
                confidence=0.61,
                classification="unverified_agent",
                reasons=["endpoint_fanout_5"],
                rule_hint="monitor_session",
                agent_verified=False,
                has_final_verdict=False,
                hit_trap=False,
            ),
            # 4. Ambiguous score BUT already finalized by Tier 3 LLM -> NOT re-queued!
            SessionScoreResult(
                session_id="ses_already_llm",
                site_id="demo.agendetect.com",
                ip="203.0.113.52",
                ja4="ja4_stealth_3",
                device_fp="",
                graph_score=0.63,
                confidence=0.64,
                classification="unverified_agent",
                reasons=["endpoint_fanout_6"],
                rule_hint="throttle_unverified_agent",
                agent_verified=False,
                has_final_verdict=True,
                hit_trap=False,
            ),
            # 5. High-certainty trap crawler (> 0.75) -> Hot cache writeback, NOT queued to LLM!
            SessionScoreResult(
                session_id="ses_trap_high",
                site_id="demo.agendetect.com",
                ip="203.0.113.88",
                ja4="ja4_crawler",
                device_fp="",
                graph_score=0.95,
                confidence=0.99,
                classification="unverified_agent",
                reasons=["honeypot_trap_hit"],
                rule_hint="block_trap_actor",
                agent_verified=False,
                has_final_verdict=False,
                hit_trap=True,
            ),
        ]

        report = ClusterScoringReport(
            ts_ms=now_ms,
            clusters=[swarm_cluster],
            session_scores=session_scores,
        )
        policy = PolicyConfig(ambiguous_low=0.40, ambiguous_high=0.75)

        stats = sync_scoring_to_redis(fake_redis, report, policy)
        assert stats.clusters_written == 1
        assert stats.adjudications_queued == 2
        assert stats.cooldown_skipped == 0

        # Verify ag:clusters:active updated and stale cluster pruned
        active_clusters = fake_redis.hgetall(ACTIVE_CLUSTERS_KEY)
        assert "cls_ja4_9a4c1e2b" in active_clusters
        assert "cls_ja4_ancient" not in active_clusters
        saved_cluster = json.loads(active_clusters["cls_ja4_9a4c1e2b"])
        assert saved_cluster["distinct_ips"] == 5
        assert saved_cluster["classification"] == "scraper_swarm"

        # Verify Redis Hot Cache keys & 1800s TTLs
        ja4_cache = fake_redis.hgetall("ag:risk:ja4:ja4_h2_t13_9a4c1e2b")
        assert ja4_cache["classification"] == "scraper_swarm"
        assert ja4_cache["source"] == "graph"
        assert ja4_cache["rule_action"] == "BLOCK"
        assert fake_redis.ttls["ag:risk:ja4:ja4_h2_t13_9a4c1e2b"] == HOT_CACHE_TTL_SEC

        ip1_cache = fake_redis.hgetall("ag:risk:ip:198.51.100.1")
        assert ip1_cache["cluster_id"] == "cls_ja4_9a4c1e2b"
        assert fake_redis.ttls["ag:risk:ip:198.51.100.1"] == HOT_CACHE_TTL_SEC

        # Manual human_feedback override must be preserved untouched
        assert fake_redis.hget("ag:risk:ip:198.51.100.99", "source") == "human_feedback"
        assert fake_redis.hget("ag:risk:ip:198.51.100.99", "classification") == "human"

        # High-certainty trap session & IP written directly to Hot Cache
        assert fake_redis.hget("ag:risk:session:ses_trap_high", "rule_action") == "BLOCK"
        assert fake_redis.hget("ag:risk:ip:203.0.113.88", "reason") == "honeypot_trap_hit"

        # Verify ag:live Pub/Sub cluster broadcast
        assert len(fake_redis.published) == 1
        channel, raw_live = fake_redis.published[0]
        assert channel == LIVE_PUBSUB_CHANNEL
        live_obj = json.loads(raw_live)
        assert live_obj["type"] == "cluster"
        assert live_obj["payload"]["cluster_id"] == "cls_ja4_9a4c1e2b"

        # Verify Tier 3 ag:adjudicate queue entries & 120s cooldown NX gate
        adj_entries = fake_redis.streams[STREAM_ADJUDICATE_KEY]
        assert len(adj_entries) == 2
        queued_sids = [fields["session_id"] for _, fields in adj_entries]
        assert queued_sids == ["ses_ambig_1", "ses_ambig_low_edge"]
        assert adj_entries[0][1]["risk_score"] == "0.5800"
        assert fake_redis.ttls["ag:adj:cooldown:ses_ambig_1"] == 120

        # Running sync a second time within cooldown window must skip re-enqueueing!
        stats_repeat = sync_scoring_to_redis(fake_redis, report, policy)
        assert stats_repeat.adjudications_queued == 0
        assert stats_repeat.cooldown_skipped == 2
        assert len(fake_redis.streams[STREAM_ADJUDICATE_KEY]) == 2

    def test_worker_process_stream_entries_ingests_and_xacks(self) -> None:
        fake_redis = FakeRedis()
        driver = FakeBoltDriver()
        graph_client = GraphClient(driver=driver)  # type: ignore[arg-type]
        worker = GraphWorker(redis_client=fake_redis, graph_client=graph_client)

        ingested = worker.process_stream_entries(
            [
                (
                    "1798183800000-0",
                    {
                        "session_id": "ses_stream_1",
                        "ip": "198.51.100.12",
                        "asn": "AS14061",
                        "ja4": "ja4_do_bot",
                        "event_type": "http",
                        "path": "/catalog",
                        "risk_score": "0.52",
                        "classification": "unverified_agent",
                    },
                ),
                (
                    "1798183800001-0",
                    {"path": "/corrupt_without_session_or_ip"},
                ),
            ]
        )
        assert ingested == 1
        assert fake_redis.acked == [
            (STREAM_EVENTS_KEY, CONSUMER_GROUP, ("1798183800000-0", "1798183800001-0"))
        ]

    def test_device_swarm_writes_ag_risk_device_key_with_1800s_ttl(self) -> None:
        fake_redis = FakeRedis()
        now_ms = 1798183900000
        dev_cluster = SwarmClusterResult(
            cluster_id="cls_device_83ab901c22f1",
            fingerprint_type="device",
            fingerprint_hash="dev_83ab901c22f1",
            distinct_ips=4,
            distinct_sessions=6,
            sample_ips=["198.51.100.10", "198.51.100.11"],
            ips=["198.51.100.10", "198.51.100.11", "198.51.100.12", "198.51.100.13"],
            session_ids=["ses_d1", "ses_d2"],
            top_endpoints=["/catalog"],
            risk_score=0.89,
            confidence=0.91,
            classification="scraper_swarm",
            reason="shared_device_across_4_ips_6_sessions",
            rule_hint="throttle_or_block_device:dev_83ab901c22f1",
            updated_at=now_ms,
        )
        report = ClusterScoringReport(ts_ms=now_ms, clusters=[dev_cluster], session_scores=[])
        sync_scoring_to_redis(fake_redis, report, PolicyConfig())

        dev_cache = fake_redis.hgetall("ag:risk:device:dev_83ab901c22f1")
        assert dev_cache["classification"] == "scraper_swarm"
        assert dev_cache["source"] == "graph"
        assert fake_redis.ttls["ag:risk:device:dev_83ab901c22f1"] == HOT_CACHE_TTL_SEC

    def test_run_cluster_scoring_applies_graph_verdict_edges_and_scores_sessions(self) -> None:
        now_ms = 1798183950000

        def handler(query: str, _params: dict[str, Any]) -> FakeBoltResult:
            if "MATCH (ja4:JA4Fingerprint)<-[:USED_TLS]" in query:
                return FakeBoltResult(
                    [
                        {
                            "fingerprint_hash": "ja4_swarm_99",
                            "ips": ["203.0.113.1", "203.0.113.2", "203.0.113.3", "203.0.113.4"],
                            "distinct_ips": 4,
                            "hosting_ip_count": 4,
                            "session_ids": ["ses_sw_a", "ses_sw_b", "ses_sw_c", "ses_sw_d"],
                            "distinct_sessions": 4,
                            "avg_pointer_entropy": 0.0,
                            "headless_count": 2,
                        }
                    ]
                )
            if "MATCH (dev:DeviceFingerprint)<-[:USED_DEVICE]" in query:
                return FakeBoltResult([])
            if "WHERE s.id IN $session_ids" in query:
                return FakeBoltResult([{"path": "/catalog/gpu-clusters", "hits": 12, "trap_hits": 0}])
            if "WITH s ORDER BY s.last_seen DESC LIMIT $limit" in query:
                return FakeBoltResult(
                    [
                        {
                            "session_id": "ses_sw_a",
                            "site_id": "demo.agendetect.com",
                            "ua": "Mozilla/5.0 Chrome/126.0 Safari/537.36",
                            "edge_risk_score": 0.30,
                            "current_risk_score": 0.30,
                            "current_classification": "human",
                            "first_seen": now_ms - 5000,
                            "last_seen": now_ms - 1000,
                            "request_count": 3,
                            "pointer_entropy": 0.0,
                            "scroll_entropy": 0.0,
                            "webdriver": False,
                            "software_gl": False,
                            "ip": "203.0.113.1",
                            "asn": "AS16509",
                            "is_hosting": True,
                            "ja4": "ja4_swarm_99",
                            "ja4_ip_count": 4,
                            "device_fp": "",
                            "device_ip_count": 1,
                            "agent_id": "",
                            "agent_verified": False,
                            "has_final_verdict": False,
                            "hit_edges_count": 3,
                            "distinct_endpoints": 3,
                            "hit_trap": False,
                        },
                        {
                            "session_id": "ses_ambig_live",
                            "site_id": "demo.agendetect.com",
                            "ua": "Mozilla/5.0 Chrome/126.0 Safari/537.36",
                            "edge_risk_score": 0.44,
                            "current_risk_score": 0.44,
                            "current_classification": "unverified_agent",
                            "first_seen": now_ms - 10000,
                            "last_seen": now_ms - 500,
                            "request_count": 5,
                            "pointer_entropy": 0.0,
                            "scroll_entropy": 0.0,
                            "webdriver": False,
                            "software_gl": False,
                            "ip": "203.0.113.77",
                            "asn": "AS24940",
                            "is_hosting": True,
                            "ja4": "ja4_single",
                            "ja4_ip_count": 1,
                            "device_fp": "",
                            "device_ip_count": 1,
                            "agent_id": "",
                            "agent_verified": False,
                            "has_final_verdict": False,
                            "hit_edges_count": 5,
                            "distinct_endpoints": 4,
                            "hit_trap": False,
                        },
                    ]
                )
            return FakeBoltResult()

        driver = FakeBoltDriver(handler=handler)
        client = GraphClient(driver=driver)  # type: ignore[arg-type]
        report = client.run_cluster_scoring(now_ms=now_ms)

        assert len(report.clusters) == 1
        assert report.clusters[0].classification == "scraper_swarm"
        assert 0.82 <= report.clusters[0].risk_score <= 0.97

        executed_queries = "\n".join(q for q, _ in driver.executed)
        assert "MERGE (v:Verdict {label: 'scraper_swarm'})" in executed_queries
        assert "ADJUDICATED_AS {source: 'graph'}" in executed_queries

        by_sid = {s.session_id: s for s in report.session_scores}
        assert by_sid["ses_sw_a"].classification == "scraper_swarm"
        assert 0.40 <= by_sid["ses_ambig_live"].graph_score <= 0.75

    def test_worker_connect_with_retry_recovers_after_boot_failure(self) -> None:
        fake_redis = FakeRedis()
        attempts = 0

        def handler(query: str, _params: dict[str, Any]) -> FakeBoltResult:
            nonlocal attempts
            if query == "RETURN 1 AS ok":
                attempts += 1
                if attempts < 2:
                    raise ConnectionError("Memgraph still booting")
                return FakeBoltResult([{"ok": 1}])
            return FakeBoltResult()

        driver = FakeBoltDriver(handler=handler)
        graph_client = GraphClient(driver=driver)  # type: ignore[arg-type]
        worker = GraphWorker(redis_client=fake_redis, graph_client=graph_client)

        worker.connect_with_retry(max_attempts=4, initial_delay_sec=0.01, max_delay_sec=0.02)
        assert attempts == 2
        assert (STREAM_EVENTS_KEY, CONSUMER_GROUP) in fake_redis.groups
        assert fake_redis.hget(POLICY_HASH_KEY, "ambiguous_low") == "0.40"
