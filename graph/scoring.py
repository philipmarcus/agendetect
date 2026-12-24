"""Composite Tier 2 Knowledge Graph risk scoring and swarm cluster fan-out evaluation."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Sequence

from graph.models import PolicyConfig, looks_like_browser_ua

SWARM_MIN_DISTINCT_IPS = 4
SWARM_MIN_UNVERIFIED_SESSIONS = 5
SWARM_MAX_AVG_POINTER_ENTROPY = 1.0
SWARM_SCORE_MIN = 0.82
SWARM_SCORE_MAX = 0.97


@dataclass(frozen=True)
class SwarmCandidate:
    """Aggregated neighborhood metrics for a JA4Fingerprint or DeviceFingerprint."""

    fingerprint_type: str  # "ja4" | "device"
    fingerprint_hash: str
    distinct_ips: int
    distinct_sessions: int
    avg_pointer_entropy: float
    ips: list[str] = field(default_factory=list)
    session_ids: list[str] = field(default_factory=list)
    top_endpoints: list[str] = field(default_factory=list)
    hosting_ratio: float = 0.0
    headless_count: int = 0
    trap_hits: int = 0


@dataclass(frozen=True)
class SwarmClusterResult:
    """Evaluated scraper_swarm cluster ready for Memgraph verdict edges & Redis writeback."""

    cluster_id: str
    fingerprint_type: str
    fingerprint_hash: str
    distinct_ips: int
    distinct_sessions: int
    sample_ips: list[str]
    ips: list[str]
    session_ids: list[str]
    top_endpoints: list[str]
    risk_score: float
    confidence: float
    classification: str
    reason: str
    rule_hint: str
    updated_at: int

    def to_redis_dict(self) -> dict[str, Any]:
        """Serialize to exact ag:clusters:active contract JSON structure."""
        return {
            "cluster_id": self.cluster_id,
            "fingerprint_type": self.fingerprint_type,
            "fingerprint_hash": self.fingerprint_hash,
            "distinct_ips": self.distinct_ips,
            "distinct_sessions": self.distinct_sessions,
            "sample_ips": self.sample_ips,
            "top_endpoints": self.top_endpoints,
            "risk_score": self.risk_score,
            "classification": self.classification,
            "reason": self.reason,
            "updated_at": self.updated_at,
        }


@dataclass(frozen=True)
class SessionGraphFeatures:
    """Extracted graph neighborhood and behavioral features for an active session."""

    session_id: str
    site_id: str
    ua: str
    edge_risk_score: float
    current_risk_score: float
    current_classification: str
    first_seen: int
    last_seen: int
    request_count: int
    hit_edges_count: int
    distinct_endpoints: int
    hit_trap: bool
    pointer_entropy: float
    scroll_entropy: float
    webdriver: bool
    software_gl: bool
    ip: str
    asn: str
    is_hosting: bool
    ja4: str = ""
    ja4_ip_count: int = 1
    device_fp: str = ""
    device_ip_count: int = 1
    agent_id: str = ""
    agent_verified: bool = False
    has_final_verdict: bool = False


@dataclass(frozen=True)
class SessionScoreResult:
    """Refined Tier 2 graph score and routing decision for a session."""

    session_id: str
    site_id: str
    ip: str
    ja4: str
    device_fp: str
    graph_score: float
    confidence: float
    classification: str
    reasons: list[str]
    rule_hint: str
    agent_verified: bool
    has_final_verdict: bool
    hit_trap: bool

    @property
    def primary_reason(self) -> str:
        return ", ".join(self.reasons[:5]) if self.reasons else "graph_traversal_eval"

    def is_ambiguous(self, policy: PolicyConfig) -> bool:
        """Return True if this session should be queued to ag:adjudicate for Tier 3 LLM."""
        if self.agent_verified or self.has_final_verdict:
            return False
        if self.classification in ("verified_agent", "scraper_swarm"):
            return False
        return policy.ambiguous_low <= self.graph_score <= policy.ambiguous_high


@dataclass(frozen=True)
class ClusterScoringReport:
    """Complete output of a periodic Tier 2 run_cluster_scoring cycle."""

    ts_ms: int
    clusters: list[SwarmClusterResult] = field(default_factory=list)
    session_scores: list[SessionScoreResult] = field(default_factory=list)


def make_cluster_id(fingerprint_type: str, fingerprint_hash: str) -> str:
    """Build a deterministic, readable cluster_id for ag:clusters:active."""
    fp_type = fingerprint_type.lower().strip()
    clean = fingerprint_hash.strip()
    for prefix in ("ja4_", "dev_", "device_"):
        if clean.lower().startswith(prefix):
            clean = clean[len(prefix) :]
            break
    return f"cls_{fp_type}_{clean}"


def rule_action_for_score(score: float, policy: PolicyConfig) -> str:
    """Map a refined risk score to a hot-cache rule_action hint."""
    if score >= policy.block_threshold:
        return "BLOCK"
    if score >= policy.throttle_threshold:
        return "THROTTLE"
    return "ALLOW"


def is_swarm_candidate(candidate: SwarmCandidate) -> bool:
    """Check whether a fingerprint's fan-out and entropy qualify as a scraper_swarm."""
    if not candidate.fingerprint_hash:
        return False
    if candidate.avg_pointer_entropy >= SWARM_MAX_AVG_POINTER_ENTROPY:
        return False
    return (
        candidate.distinct_ips >= SWARM_MIN_DISTINCT_IPS
        or candidate.distinct_sessions >= SWARM_MIN_UNVERIFIED_SESSIONS
    )


def compute_swarm_risk(candidate: SwarmCandidate) -> float:
    """Compute bounded swarm risk score in [0.82, 0.97] from cluster fan-out signals."""
    score = SWARM_SCORE_MIN
    # Rotating IP breadth boost: up to +0.070
    score += min(0.070, max(0, candidate.distinct_ips - SWARM_MIN_DISTINCT_IPS) * 0.008)
    # Unverified session count boost: up to +0.030
    score += min(
        0.030, max(0, candidate.distinct_sessions - SWARM_MIN_UNVERIFIED_SESSIONS) * 0.003
    )
    # Datacenter / hosting ASN concentration boost: up to +0.025
    hosting_ratio = max(0.0, min(1.0, candidate.hosting_ratio))
    score += hosting_ratio * 0.025
    # Low behavioral entropy boost: up to +0.015
    clamped_entropy = max(0.0, min(1.0, candidate.avg_pointer_entropy))
    score += (1.0 - clamped_entropy) * 0.015
    # Headless / trap hit confirmation boost: +0.010
    if candidate.headless_count > 0 or candidate.trap_hits > 0:
        score += 0.010

    return round(max(SWARM_SCORE_MIN, min(SWARM_SCORE_MAX, score)), 4)


def evaluate_swarm_cluster(
    candidate: SwarmCandidate,
    now_ms: int,
) -> SwarmClusterResult | None:
    """Evaluate a SwarmCandidate and produce a SwarmClusterResult if it qualifies."""
    if not is_swarm_candidate(candidate):
        return None

    risk_score = compute_swarm_risk(candidate)
    confidence = round(min(0.99, risk_score + 0.02), 4)
    fp_type = "device" if candidate.fingerprint_type == "device" else "ja4"
    cluster_id = make_cluster_id(fp_type, candidate.fingerprint_hash)

    reason_parts = [
        f"shared_{fp_type}_across_{candidate.distinct_ips}_ips_{candidate.distinct_sessions}_sessions",
        f"low_pointer_entropy_{candidate.avg_pointer_entropy:.2f}",
    ]
    if candidate.hosting_ratio >= 0.5:
        reason_parts.append("hosting_asn_concentration")
    if candidate.headless_count > 0:
        reason_parts.append("headless_artifacts")
    if candidate.trap_hits > 0:
        reason_parts.append("trap_endpoint_hits")

    sample_ips = sorted(dict.fromkeys(candidate.ips))[:8]
    top_endpoints = list(dict.fromkeys(candidate.top_endpoints))[:5]
    rule_hint = f"throttle_or_block_{fp_type}:{candidate.fingerprint_hash}"

    return SwarmClusterResult(
        cluster_id=cluster_id,
        fingerprint_type=fp_type,
        fingerprint_hash=candidate.fingerprint_hash,
        distinct_ips=candidate.distinct_ips,
        distinct_sessions=candidate.distinct_sessions,
        sample_ips=sample_ips,
        ips=list(dict.fromkeys(candidate.ips)),
        session_ids=list(dict.fromkeys(candidate.session_ids)),
        top_endpoints=top_endpoints,
        risk_score=risk_score,
        confidence=confidence,
        classification="scraper_swarm",
        reason=", ".join(reason_parts),
        rule_hint=rule_hint,
        updated_at=now_ms,
    )


def score_session_traversal(
    features: SessionGraphFeatures,
    swarm_session_scores: dict[str, float] | None = None,
) -> SessionScoreResult:
    """Compute refined Tier 2 graph_score (0.0-1.0) from traversal, telemetry, and ASN graph signals."""
    # 1. Cryptographically verified self-identifying agents always keep clean access.
    if features.agent_verified or features.current_classification == "verified_agent":
        clean_score = round(max(0.01, min(0.10, features.edge_risk_score)), 4)
        return SessionScoreResult(
            session_id=features.session_id,
            site_id=features.site_id,
            ip=features.ip,
            ja4=features.ja4,
            device_fp=features.device_fp,
            graph_score=clean_score,
            confidence=0.99,
            classification="verified_agent",
            reasons=["verified_agent_signature"],
            rule_hint="allow_verified_agent",
            agent_verified=True,
            has_final_verdict=features.has_final_verdict,
            hit_trap=False,
        )

    # 2. Sessions matched in active scraper_swarm clusters inherit swarm classification.
    if swarm_session_scores and features.session_id in swarm_session_scores:
        swarm_score = swarm_session_scores[features.session_id]
        return SessionScoreResult(
            session_id=features.session_id,
            site_id=features.site_id,
            ip=features.ip,
            ja4=features.ja4,
            device_fp=features.device_fp,
            graph_score=swarm_score,
            confidence=round(min(0.99, swarm_score + 0.02), 4),
            classification="scraper_swarm",
            reasons=["active_fingerprint_swarm_member"],
            rule_hint="block_swarm_member",
            agent_verified=False,
            has_final_verdict=features.has_final_verdict,
            hit_trap=features.hit_trap,
        )

    reasons: list[str] = []
    hit_count = max(features.request_count, features.hit_edges_count)
    distinct_eps = features.distinct_endpoints
    is_browser_ua = looks_like_browser_ua(features.ua)
    has_device = bool(features.device_fp)

    # Anchor softly on Tier 1 edge heuristic score
    score = 0.35 * max(0.0, min(1.0, features.edge_risk_score))

    # Hosting / datacenter / simulated cloud ASN
    if features.is_hosting:
        score += 0.16
        reasons.append(f"hosting_asn_{features.asn}")

    # Browser UA vs SDK telemetry coherence
    if is_browser_ua and not has_device and features.pointer_entropy <= 0.0:
        if hit_count >= 2:
            score += 0.18
            reasons.append("missing_device_telemetry_with_browser_ua")
        elif hit_count == 1:
            score += 0.08
    elif not is_browser_ua and not features.agent_verified and hit_count >= 1:
        score += 0.16
        reasons.append("non_browser_unverified_ua")

    if has_device and features.pointer_entropy < 0.4 and features.scroll_entropy < 0.3 and hit_count >= 2:
        score += 0.15
        reasons.append("zero_interaction_entropy_with_beacon")

    # Headless & software rendering signals
    if features.webdriver:
        score += 0.24
        reasons.append("navigator_webdriver_true")
    if features.software_gl:
        score += 0.14
        reasons.append("software_webgl_renderer")

    # Endpoint traversal fan-out
    if distinct_eps >= 3:
        fanout_boost = min(0.18, (distinct_eps - 2) * 0.03)
        score += fanout_boost
        reasons.append(f"endpoint_fanout_{distinct_eps}")

    if hit_count >= 4 and distinct_eps >= 3:
        unique_ratio = distinct_eps / max(1, hit_count)
        if unique_ratio >= 0.75:
            score += 0.07
            reasons.append("sequential_crawl_traversal")

    # Request volume & burst cadence
    if hit_count >= 5:
        score += min(0.10, (hit_count - 4) * 0.012)
        duration_sec = max(0.5, (features.last_seen - features.first_seen) / 1000.0)
        rps = hit_count / duration_sec
        if rps >= 2.0:
            score += 0.10
            reasons.append(f"high_session_cadence_{rps:.1f}rps")
        elif rps >= 0.8:
            score += 0.05
            reasons.append("elevated_session_cadence")

    # Sub-swarm shared fingerprint neighborhood signal (2-3 IPs sharing same JA4/device)
    if features.ja4_ip_count >= 2 or features.device_ip_count >= 2:
        max_shared = max(features.ja4_ip_count, features.device_ip_count)
        if features.pointer_entropy < 1.0:
            score += min(0.10, (max_shared - 1) * 0.04)
            reasons.append(f"shared_fingerprint_{max_shared}_ips")

    # Organic human interaction relief
    if (
        (features.pointer_entropy >= 1.2 or features.scroll_entropy >= 0.9)
        and not features.webdriver
        and not features.hit_trap
    ):
        relief = min(
            0.25,
            0.10
            + max(0.0, min(features.pointer_entropy, 4.0) - 1.0) * 0.04
            + max(0.0, min(features.scroll_entropy, 3.0) - 0.5) * 0.02,
        )
        score -= relief
        reasons.append("organic_pointer_scroll_entropy")

    # Honeypot trap override (/_ag/trap)
    if features.hit_trap:
        score = max(score, 0.95)
        reasons.insert(0, "honeypot_trap_hit")

    graph_score = round(max(0.02, min(0.99, score)), 4)

    if features.current_classification == "scraper_swarm" and graph_score >= 0.80:
        classification = "scraper_swarm"
    elif graph_score >= 0.40:
        classification = "unverified_agent"
    else:
        classification = "human"

    confidence = round(max(0.52, min(0.98, 0.52 + abs(graph_score - 0.5) * 0.92)), 4)
    if features.hit_trap:
        confidence = 0.99

    rule_hint = (
        "block_trap_actor"
        if features.hit_trap
        else ("throttle_unverified_agent" if graph_score >= 0.62 else "monitor_session")
    )

    return SessionScoreResult(
        session_id=features.session_id,
        site_id=features.site_id,
        ip=features.ip,
        ja4=features.ja4,
        device_fp=features.device_fp,
        graph_score=graph_score,
        confidence=confidence,
        classification=classification,
        reasons=reasons or ["baseline_session_traversal"],
        rule_hint=rule_hint,
        agent_verified=False,
        has_final_verdict=features.has_final_verdict,
        hit_trap=features.hit_trap,
    )


def filter_ambiguous_sessions(
    scores: Sequence[SessionScoreResult],
    policy: PolicyConfig,
) -> list[SessionScoreResult]:
    """Select unverified sessions falling inside [ambiguous_low, ambiguous_high]."""
    return [res for res in scores if res.is_ambiguous(policy)]
