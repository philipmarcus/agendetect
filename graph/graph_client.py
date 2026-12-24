"""Memgraph Bolt client for schema initialization, batched entity ingestion, and KG cluster scoring."""

from __future__ import annotations

import logging
from pathlib import Path
import time
from typing import Any, Sequence

from neo4j import Driver, GraphDatabase
from neo4j.exceptions import Neo4jError

from graph.models import VALID_CLASSIFICATIONS, NormalizedEvent, build_cypher_batches
from graph.scoring import (
    SWARM_MAX_AVG_POINTER_ENTROPY,
    SWARM_MIN_DISTINCT_IPS,
    SWARM_MIN_UNVERIFIED_SESSIONS,
    ClusterScoringReport,
    SessionGraphFeatures,
    SessionScoreResult,
    SwarmCandidate,
    SwarmClusterResult,
    evaluate_swarm_cluster,
    score_session_traversal,
)

logger = logging.getLogger(__name__)

DEFAULT_SCHEMA_PATH = Path(__file__).resolve().parent / "cypher" / "schema.cypher"

CYPHER_SEED_VERDICTS = """
UNWIND $labels AS lbl
MERGE (:Verdict {label: lbl})
"""

CYPHER_INGEST_CORE = """
UNWIND $events AS ev
MERGE (s:Session {id: ev.session_id})
ON CREATE SET
    s.site_id = ev.site_id,
    s.ua = ev.ua,
    s.risk_score = ev.risk_score,
    s.edge_risk_score = ev.risk_score,
    s.classification = ev.classification,
    s.first_seen = ev.ts_ms,
    s.last_seen = ev.ts_ms,
    s.request_count = CASE WHEN ev.event_type = 'http' THEN 1 ELSE 0 END,
    s.pointer_entropy = ev.pointer_entropy,
    s.scroll_entropy = ev.scroll_entropy,
    s.webdriver = ev.webdriver,
    s.software_gl = ev.software_gl
ON MATCH SET
    s.site_id = CASE WHEN ev.site_id <> '' THEN ev.site_id ELSE coalesce(s.site_id, 'demo.agendetect.com') END,
    s.ua = CASE WHEN ev.ua <> '' THEN ev.ua ELSE coalesce(s.ua, '') END,
    s.edge_risk_score = ev.risk_score,
    s.risk_score = CASE
        WHEN s.classification = 'scraper_swarm' AND ev.risk_score < coalesce(s.risk_score, 0.0)
        THEN s.risk_score
        ELSE ev.risk_score
    END,
    s.classification = CASE
        WHEN s.classification = 'scraper_swarm' AND ev.classification <> 'verified_agent'
        THEN s.classification
        ELSE ev.classification
    END,
    s.first_seen = CASE WHEN ev.ts_ms < coalesce(s.first_seen, ev.ts_ms) THEN ev.ts_ms ELSE coalesce(s.first_seen, ev.ts_ms) END,
    s.last_seen = CASE WHEN ev.ts_ms > coalesce(s.last_seen, 0) THEN ev.ts_ms ELSE coalesce(s.last_seen, ev.ts_ms) END,
    s.request_count = coalesce(s.request_count, 0) + CASE WHEN ev.event_type = 'http' THEN 1 ELSE 0 END,
    s.pointer_entropy = CASE
        WHEN ev.has_pointer_entropy THEN ev.pointer_entropy
        ELSE coalesce(s.pointer_entropy, 0.0)
    END,
    s.scroll_entropy = CASE
        WHEN ev.event_type = 'telemetry' OR ev.scroll_entropy > 0.0 THEN ev.scroll_entropy
        ELSE coalesce(s.scroll_entropy, 0.0)
    END,
    s.webdriver = coalesce(s.webdriver, false) OR ev.webdriver,
    s.software_gl = coalesce(s.software_gl, false) OR ev.software_gl
MERGE (v:Verdict {label: ev.classification})
MERGE (s)-[adj:ADJUDICATED_AS {source: 'edge'}]->(v)
SET adj.confidence = ev.confidence,
    adj.reasoning = ev.reasoning,
    adj.rule_hint = '',
    adj.ts = ev.ts_ms
"""

CYPHER_INGEST_IP_ASN = """
UNWIND $events AS ev
MATCH (s:Session {id: ev.session_id})
MERGE (ip:IP {addr: ev.ip})
ON CREATE SET
    ip.risk_score = ev.risk_score,
    ip.last_seen = ev.ts_ms
ON MATCH SET
    ip.risk_score = CASE
        WHEN ev.risk_score > coalesce(ip.risk_score, 0.0) THEN ev.risk_score
        ELSE round((coalesce(ip.risk_score, 0.0) * 0.8 + ev.risk_score * 0.2) * 10000.0) / 10000.0
    END,
    ip.last_seen = CASE WHEN ev.ts_ms > coalesce(ip.last_seen, 0) THEN ev.ts_ms ELSE ip.last_seen END
MERGE (s)-[:FROM_IP]->(ip)
MERGE (asn:ASN {number: ev.asn})
ON CREATE SET
    asn.org = ev.asn_org,
    asn.is_hosting = ev.asn_is_hosting
ON MATCH SET
    asn.org = CASE
        WHEN ev.asn_org <> '' AND ev.asn_org <> 'Unknown' THEN ev.asn_org
        ELSE coalesce(asn.org, 'Unknown')
    END,
    asn.is_hosting = coalesce(asn.is_hosting, false) OR ev.asn_is_hosting
MERGE (ip)-[:IN_ASN]->(asn)
"""

CYPHER_INGEST_JA4 = """
UNWIND $events AS ev
MATCH (s:Session {id: ev.session_id})
MERGE (ja4:JA4Fingerprint {hash: ev.ja4})
ON CREATE SET
    ja4.risk_score = ev.risk_score,
    ja4.ip_count = 1,
    ja4.session_count = 1,
    ja4.last_seen = ev.ts_ms
ON MATCH SET
    ja4.last_seen = CASE WHEN ev.ts_ms > coalesce(ja4.last_seen, 0) THEN ev.ts_ms ELSE coalesce(ja4.last_seen, ev.ts_ms) END
MERGE (s)-[:USED_TLS]->(ja4)
"""

CYPHER_INGEST_DEVICE = """
UNWIND $events AS ev
MATCH (s:Session {id: ev.session_id})
MERGE (dev:DeviceFingerprint {hash: ev.device_fp})
ON CREATE SET
    dev.webgl_renderer = ev.webgl_renderer,
    dev.software_gl = ev.software_gl,
    dev.risk_score = ev.risk_score,
    dev.ip_count = 1,
    dev.session_count = 1,
    dev.last_seen = ev.ts_ms
ON MATCH SET
    dev.webgl_renderer = CASE
        WHEN ev.webgl_renderer <> '' THEN ev.webgl_renderer
        ELSE coalesce(dev.webgl_renderer, '')
    END,
    dev.software_gl = coalesce(dev.software_gl, false) OR ev.software_gl,
    dev.last_seen = CASE WHEN ev.ts_ms > coalesce(dev.last_seen, 0) THEN ev.ts_ms ELSE coalesce(dev.last_seen, ev.ts_ms) END
MERGE (s)-[:USED_DEVICE]->(dev)
"""

CYPHER_INGEST_AGENT = """
UNWIND $events AS ev
MATCH (s:Session {id: ev.session_id})
MERGE (ag:AgentIdentity {id: ev.agent_id})
ON CREATE SET
    ag.operator = ev.agent_operator,
    ag.agent_name = ev.agent_name,
    ag.purpose = ev.agent_purpose,
    ag.max_rps = ev.agent_max_rps,
    ag.verified = ev.agent_verified
ON MATCH SET
    ag.operator = CASE WHEN ev.agent_operator <> '' THEN ev.agent_operator ELSE coalesce(ag.operator, '') END,
    ag.agent_name = CASE WHEN ev.agent_name <> '' THEN ev.agent_name ELSE coalesce(ag.agent_name, '') END,
    ag.purpose = CASE WHEN ev.agent_purpose <> '' THEN ev.agent_purpose ELSE coalesce(ag.purpose, '') END,
    ag.max_rps = CASE WHEN ev.agent_max_rps > 0 THEN ev.agent_max_rps ELSE coalesce(ag.max_rps, 0) END,
    ag.verified = ev.agent_verified
MERGE (s)-[:CLAIMED_ID]->(ag)
"""

CYPHER_INGEST_HTTP_HIT = """
UNWIND $events AS ev
MATCH (s:Session {id: ev.session_id})
MERGE (ep:Endpoint {path: ev.path})
ON CREATE SET
    ep.site_id = ev.site_id,
    ep.is_trap = ev.is_trap
ON MATCH SET
    ep.site_id = CASE WHEN ev.site_id <> '' THEN ev.site_id ELSE coalesce(ep.site_id, 'demo.agendetect.com') END,
    ep.is_trap = coalesce(ep.is_trap, false) OR ev.is_trap
MERGE (s)-[:HIT {
    ts: ev.ts_ms,
    latency: ev.edge_latency_us,
    status: ev.status,
    method: ev.method
}]->(ep)
"""

CYPHER_DETECT_JA4_FANOUT = """
MATCH (ja4:JA4Fingerprint)<-[:USED_TLS]-(s:Session)-[:FROM_IP]->(ip:IP)
WHERE coalesce(s.last_seen, 0) >= $window_start_ms
OPTIONAL MATCH (s)-[:CLAIMED_ID]->(ag:AgentIdentity)
WITH ja4, s, ip, coalesce(ag.verified, false) AS is_verified
WHERE NOT is_verified AND coalesce(s.classification, '') <> 'verified_agent'
OPTIONAL MATCH (ip)-[:IN_ASN]->(asn:ASN)
WITH ja4,
     collect(DISTINCT ip.addr) AS ips,
     count(DISTINCT ip) AS distinct_ips,
     collect(DISTINCT CASE WHEN coalesce(asn.is_hosting, false) THEN ip.addr ELSE null END) AS hosting_ips_raw,
     collect(DISTINCT s.id) AS session_ids,
     count(DISTINCT s) AS distinct_sessions,
     avg(coalesce(s.pointer_entropy, 0.0)) AS avg_pointer_entropy,
     sum(CASE WHEN coalesce(s.webdriver, false) OR coalesce(s.software_gl, false) THEN 1 ELSE 0 END) AS headless_count
SET ja4.ip_count = distinct_ips,
    ja4.session_count = distinct_sessions
WITH ja4, ips, distinct_ips,
     [x IN hosting_ips_raw WHERE x IS NOT NULL] AS hosting_ips,
     session_ids, distinct_sessions, avg_pointer_entropy, headless_count
WHERE (distinct_ips >= $min_ips OR distinct_sessions >= $min_sessions)
  AND avg_pointer_entropy < $max_entropy
RETURN ja4.hash AS fingerprint_hash,
       ips,
       distinct_ips,
       size(hosting_ips) AS hosting_ip_count,
       session_ids,
       distinct_sessions,
       avg_pointer_entropy,
       headless_count
"""

CYPHER_DETECT_DEVICE_FANOUT = """
MATCH (dev:DeviceFingerprint)<-[:USED_DEVICE]-(s:Session)-[:FROM_IP]->(ip:IP)
WHERE coalesce(s.last_seen, 0) >= $window_start_ms
OPTIONAL MATCH (s)-[:CLAIMED_ID]->(ag:AgentIdentity)
WITH dev, s, ip, coalesce(ag.verified, false) AS is_verified
WHERE NOT is_verified AND coalesce(s.classification, '') <> 'verified_agent'
OPTIONAL MATCH (ip)-[:IN_ASN]->(asn:ASN)
WITH dev,
     collect(DISTINCT ip.addr) AS ips,
     count(DISTINCT ip) AS distinct_ips,
     collect(DISTINCT CASE WHEN coalesce(asn.is_hosting, false) THEN ip.addr ELSE null END) AS hosting_ips_raw,
     collect(DISTINCT s.id) AS session_ids,
     count(DISTINCT s) AS distinct_sessions,
     avg(coalesce(s.pointer_entropy, 0.0)) AS avg_pointer_entropy,
     sum(CASE WHEN coalesce(s.webdriver, false) OR coalesce(s.software_gl, false) OR coalesce(dev.software_gl, false) THEN 1 ELSE 0 END) AS headless_count
SET dev.ip_count = distinct_ips,
    dev.session_count = distinct_sessions
WITH dev, ips, distinct_ips,
     [x IN hosting_ips_raw WHERE x IS NOT NULL] AS hosting_ips,
     session_ids, distinct_sessions, avg_pointer_entropy, headless_count
WHERE (distinct_ips >= $min_ips OR distinct_sessions >= $min_sessions)
  AND avg_pointer_entropy < $max_entropy
RETURN dev.hash AS fingerprint_hash,
       ips,
       distinct_ips,
       size(hosting_ips) AS hosting_ip_count,
       session_ids,
       distinct_sessions,
       avg_pointer_entropy,
       headless_count
"""

CYPHER_CLUSTER_ENDPOINTS = """
MATCH (s:Session)-[:HIT]->(ep:Endpoint)
WHERE s.id IN $session_ids
RETURN ep.path AS path,
       count(*) AS hits,
       sum(CASE WHEN coalesce(ep.is_trap, false) THEN 1 ELSE 0 END) AS trap_hits
ORDER BY hits DESC
LIMIT 5
"""

CYPHER_APPLY_JA4_SWARM_SCORE = """
UNWIND $clusters AS c
MATCH (ja4:JA4Fingerprint {hash: c.fingerprint_hash})
SET ja4.risk_score = c.risk_score,
    ja4.ip_count = c.distinct_ips,
    ja4.session_count = c.distinct_sessions
"""

CYPHER_APPLY_DEVICE_SWARM_SCORE = """
UNWIND $clusters AS c
MATCH (dev:DeviceFingerprint {hash: c.fingerprint_hash})
SET dev.risk_score = c.risk_score,
    dev.ip_count = c.distinct_ips,
    dev.session_count = c.distinct_sessions
"""

CYPHER_APPLY_SWARM_VERDICTS = """
UNWIND $rows AS row
MATCH (s:Session {id: row.session_id})
WHERE coalesce(s.pointer_entropy, 0.0) < 1.0
  AND coalesce(s.classification, '') <> 'verified_agent'
SET s.risk_score = CASE
        WHEN row.risk_score > coalesce(s.risk_score, 0.0) THEN row.risk_score
        ELSE s.risk_score
    END,
    s.classification = 'scraper_swarm'
MERGE (v:Verdict {label: 'scraper_swarm'})
MERGE (s)-[adj:ADJUDICATED_AS {source: 'graph'}]->(v)
SET adj.confidence = row.confidence,
    adj.reasoning = row.reasoning,
    adj.rule_hint = row.rule_hint,
    adj.ts = row.ts_ms
"""

CYPHER_APPLY_SWARM_IP_SCORES = """
UNWIND $rows AS row
MATCH (ip:IP {addr: row.ip})
SET ip.risk_score = CASE
    WHEN row.risk_score > coalesce(ip.risk_score, 0.0) THEN row.risk_score
    ELSE ip.risk_score
END
"""

CYPHER_ACTIVE_SESSIONS = """
MATCH (s:Session)
WHERE coalesce(s.last_seen, 0) >= $active_since_ms
WITH s ORDER BY s.last_seen DESC LIMIT $limit
OPTIONAL MATCH (s)-[:FROM_IP]->(ip:IP)
OPTIONAL MATCH (ip)-[:IN_ASN]->(asn:ASN)
WITH s, head(collect(ip)) AS ip, head(collect(asn)) AS asn
OPTIONAL MATCH (s)-[:USED_TLS]->(ja4:JA4Fingerprint)
OPTIONAL MATCH (s)-[:USED_DEVICE]->(dev:DeviceFingerprint)
OPTIONAL MATCH (s)-[:CLAIMED_ID]->(ag:AgentIdentity)
WITH s, ip, asn,
     head(collect(ja4)) AS ja4,
     head(collect(dev)) AS dev,
     head(collect(ag)) AS ag
OPTIONAL MATCH (s)-[adj_any:ADJUDICATED_AS]->(:Verdict)
WITH s, ip, asn, ja4, dev, ag,
     sum(CASE WHEN adj_any.source IN ['llm', 'human_feedback'] THEN 1 ELSE 0 END) AS finalized_count
OPTIONAL MATCH (s)-[:HIT]->(ep:Endpoint)
WITH s, ip, asn, ja4, dev, ag, finalized_count,
     count(ep) AS hit_edges_count,
     count(DISTINCT ep) AS distinct_endpoints,
     sum(CASE WHEN coalesce(ep.is_trap, false) THEN 1 ELSE 0 END) AS trap_hit_count
RETURN s.id AS session_id,
       coalesce(s.site_id, 'demo.agendetect.com') AS site_id,
       coalesce(s.ua, '') AS ua,
       coalesce(s.edge_risk_score, s.risk_score, 0.0) AS edge_risk_score,
       coalesce(s.risk_score, 0.0) AS current_risk_score,
       coalesce(s.classification, 'human') AS current_classification,
       coalesce(s.first_seen, 0) AS first_seen,
       coalesce(s.last_seen, 0) AS last_seen,
       coalesce(s.request_count, 0) AS request_count,
       coalesce(s.pointer_entropy, 0.0) AS pointer_entropy,
       coalesce(s.scroll_entropy, 0.0) AS scroll_entropy,
       coalesce(s.webdriver, false) AS webdriver,
       coalesce(s.software_gl, false) OR coalesce(dev.software_gl, false) AS software_gl,
       coalesce(ip.addr, '') AS ip,
       coalesce(asn.number, 'AS0') AS asn,
       coalesce(asn.is_hosting, false) AS is_hosting,
       coalesce(ja4.hash, '') AS ja4,
       coalesce(ja4.ip_count, 1) AS ja4_ip_count,
       coalesce(dev.hash, '') AS device_fp,
       coalesce(dev.ip_count, 1) AS device_ip_count,
       coalesce(ag.id, '') AS agent_id,
       coalesce(ag.verified, false) AS agent_verified,
       finalized_count > 0 AS has_final_verdict,
       hit_edges_count,
       distinct_endpoints,
       trap_hit_count > 0 AS hit_trap
"""

CYPHER_UPDATE_SESSION_SCORES = """
UNWIND $updates AS upd
MATCH (s:Session {id: upd.session_id})
SET s.risk_score = upd.graph_score,
    s.classification = upd.classification
"""

CYPHER_APPLY_HIGH_RISK_GRAPH_VERDICTS = """
UNWIND $updates AS upd
MATCH (s:Session {id: upd.session_id})
MERGE (v:Verdict {label: upd.classification})
MERGE (s)-[adj:ADJUDICATED_AS {source: 'graph'}]->(v)
SET adj.confidence = upd.confidence,
    adj.reasoning = upd.reasoning,
    adj.rule_hint = upd.rule_hint,
    adj.ts = upd.ts_ms
"""

CYPHER_COUNT_SESSIONS = "MATCH (s:Session) RETURN count(s) AS total"

CYPHER_PRUNE_SESSIONS = """
MATCH (s:Session)
WHERE coalesce(s.last_seen, 0) < $cutoff_ms
WITH s LIMIT $batch_limit
DETACH DELETE s
RETURN count(*) AS deleted
"""

CYPHER_PRUNE_ORPHAN_IPS = """
MATCH (ip:IP)
WHERE coalesce(ip.last_seen, 0) < $cutoff_ms
OPTIONAL MATCH (s_ref:Session)-[:FROM_IP]->(ip)
WITH ip, count(s_ref) AS ref_count
WHERE ref_count = 0
WITH ip LIMIT $batch_limit
DETACH DELETE ip
RETURN count(*) AS deleted
"""


def parse_schema_statements(cypher_text: str) -> list[str]:
    """Extract executable Cypher statements from a semicolon-delimited .cypher file."""
    cleaned_lines: list[str] = []
    for line in cypher_text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("//") or stripped.startswith("--"):
            continue
        cleaned_lines.append(line)
    joined = "\n".join(cleaned_lines)
    return [stmt.strip() for stmt in joined.split(";") if stmt.strip()]


def is_index_already_exists_error(exc: Exception) -> bool:
    """Return True if a Bolt/Memgraph error indicates an index already exists."""
    msg = str(exc).lower()
    return "already exists" in msg or "equivalent index" in msg


class GraphClient:
    """Memgraph Knowledge Graph wrapper over the official Bolt v4/v5 Python driver."""

    def __init__(
        self,
        host: str = "memgraph",
        port: int = 7687,
        user: str = "",
        password: str = "",
        driver: Driver | None = None,
    ) -> None:
        self.uri = f"bolt://{host}:{port}"
        self._driver: Driver = driver or GraphDatabase.driver(
            self.uri,
            auth=(user, password),
            max_connection_lifetime=3600,
            connection_acquisition_timeout=10.0,
        )

    def close(self) -> None:
        self._driver.close()

    def ping(self) -> bool:
        """Verify Bolt connectivity to Memgraph."""
        with self._driver.session() as session:
            rec = session.run("RETURN 1 AS ok").single()
            return bool(rec and rec["ok"] == 1)

    def initialize_schema(self, schema_path: Path | None = None) -> int:
        """Execute all index definitions from schema.cypher, tolerating existing indexes."""
        target_path = schema_path or DEFAULT_SCHEMA_PATH
        statements = parse_schema_statements(target_path.read_text(encoding="utf-8"))
        applied = 0
        with self._driver.session() as session:
            for stmt in statements:
                try:
                    session.run(stmt).consume()
                    applied += 1
                except (Neo4jError, Exception) as exc:
                    if is_index_already_exists_error(exc):
                        logger.debug("Memgraph index already exists (ignored): %s", stmt)
                        continue
                    raise
        return applied

    def seed_verdicts(self) -> None:
        """Seed the 4 canonical Verdict nodes in Memgraph."""
        with self._driver.session() as session:
            session.run(CYPHER_SEED_VERDICTS, labels=list(VALID_CLASSIFICATIONS)).consume()

    def ingest_events(self, events: Sequence[NormalizedEvent]) -> int:
        """Batch-resolve entities and relationships into Memgraph using UNWIND."""
        batches = build_cypher_batches(events)
        if not batches["core"]:
            return 0

        with self._driver.session() as session:
            session.run(CYPHER_INGEST_CORE, events=batches["core"]).consume()
            if batches["ip"]:
                session.run(CYPHER_INGEST_IP_ASN, events=batches["ip"]).consume()
            if batches["ja4"]:
                session.run(CYPHER_INGEST_JA4, events=batches["ja4"]).consume()
            if batches["device"]:
                session.run(CYPHER_INGEST_DEVICE, events=batches["device"]).consume()
            if batches["agent"]:
                session.run(CYPHER_INGEST_AGENT, events=batches["agent"]).consume()
            if batches["http_hits"]:
                session.run(CYPHER_INGEST_HTTP_HIT, events=batches["http_hits"]).consume()

        return len(batches["core"])

    def _collect_swarm_clusters(
        self,
        session: Any,
        fingerprint_type: str,
        query: str,
        window_start_ms: int,
        now_ms: int,
    ) -> list[SwarmClusterResult]:
        records = list(
            session.run(
                query,
                window_start_ms=window_start_ms,
                min_ips=SWARM_MIN_DISTINCT_IPS,
                min_sessions=SWARM_MIN_UNVERIFIED_SESSIONS,
                max_entropy=SWARM_MAX_AVG_POINTER_ENTROPY,
            )
        )
        clusters: list[SwarmClusterResult] = []
        for rec in records:
            session_ids = [str(sid) for sid in (rec["session_ids"] or []) if sid]
            ips = [str(addr) for addr in (rec["ips"] or []) if addr]
            distinct_ips = int(rec["distinct_ips"] or len(ips))
            distinct_sessions = int(rec["distinct_sessions"] or len(session_ids))
            hosting_ip_count = int(rec["hosting_ip_count"] or 0)
            hosting_ratio = hosting_ip_count / max(1, distinct_ips)

            top_endpoints: list[str] = []
            trap_hits = 0
            if session_ids:
                ep_rows = list(session.run(CYPHER_CLUSTER_ENDPOINTS, session_ids=session_ids))
                for ep_row in ep_rows:
                    if ep_row["path"]:
                        top_endpoints.append(str(ep_row["path"]))
                    trap_hits += int(ep_row["trap_hits"] or 0)

            candidate = SwarmCandidate(
                fingerprint_type=fingerprint_type,
                fingerprint_hash=str(rec["fingerprint_hash"]),
                distinct_ips=distinct_ips,
                distinct_sessions=distinct_sessions,
                avg_pointer_entropy=float(rec["avg_pointer_entropy"] or 0.0),
                ips=ips,
                session_ids=session_ids,
                top_endpoints=top_endpoints,
                hosting_ratio=hosting_ratio,
                headless_count=int(rec["headless_count"] or 0),
                trap_hits=trap_hits,
            )
            evaluated = evaluate_swarm_cluster(candidate, now_ms=now_ms)
            if evaluated is not None:
                clusters.append(evaluated)
        return clusters

    def run_cluster_scoring(
        self,
        now_ms: int | None = None,
        swarm_window_ms: int = 30 * 60 * 1000,
        active_window_ms: int = 10 * 60 * 1000,
        ambiguous_high: float = 0.75,
        max_active_sessions: int = 500,
    ) -> ClusterScoringReport:
        """Execute Shared-JA4/Device swarm detection and active session traversal scoring."""
        current_ms = now_ms if now_ms is not None else int(time.time() * 1000)
        window_start_ms = current_ms - swarm_window_ms
        active_since_ms = current_ms - active_window_ms

        with self._driver.session() as session:
            # 1. Shared-JA4 & Shared-Device Swarm Detection
            ja4_clusters = self._collect_swarm_clusters(
                session=session,
                fingerprint_type="ja4",
                query=CYPHER_DETECT_JA4_FANOUT,
                window_start_ms=window_start_ms,
                now_ms=current_ms,
            )
            device_clusters = self._collect_swarm_clusters(
                session=session,
                fingerprint_type="device",
                query=CYPHER_DETECT_DEVICE_FANOUT,
                window_start_ms=window_start_ms,
                now_ms=current_ms,
            )
            all_clusters = ja4_clusters + device_clusters

            if ja4_clusters:
                session.run(
                    CYPHER_APPLY_JA4_SWARM_SCORE,
                    clusters=[
                        {
                            "fingerprint_hash": c.fingerprint_hash,
                            "risk_score": c.risk_score,
                            "distinct_ips": c.distinct_ips,
                            "distinct_sessions": c.distinct_sessions,
                        }
                        for c in ja4_clusters
                    ],
                ).consume()

            if device_clusters:
                session.run(
                    CYPHER_APPLY_DEVICE_SWARM_SCORE,
                    clusters=[
                        {
                            "fingerprint_hash": c.fingerprint_hash,
                            "risk_score": c.risk_score,
                            "distinct_ips": c.distinct_ips,
                            "distinct_sessions": c.distinct_sessions,
                        }
                        for c in device_clusters
                    ],
                ).consume()

            swarm_session_scores: dict[str, float] = {}
            verdict_rows: list[dict[str, Any]] = []
            ip_rows: list[dict[str, Any]] = []

            for cluster in all_clusters:
                for sid in cluster.session_ids:
                    prev = swarm_session_scores.get(sid, 0.0)
                    if cluster.risk_score >= prev:
                        swarm_session_scores[sid] = cluster.risk_score
                        verdict_rows.append(
                            {
                                "session_id": sid,
                                "risk_score": cluster.risk_score,
                                "confidence": cluster.confidence,
                                "reasoning": cluster.reason,
                                "rule_hint": cluster.rule_hint,
                                "ts_ms": current_ms,
                            }
                        )
                for ip_addr in cluster.ips:
                    ip_rows.append({"ip": ip_addr, "risk_score": cluster.risk_score})

            if verdict_rows:
                session.run(CYPHER_APPLY_SWARM_VERDICTS, rows=verdict_rows).consume()
            if ip_rows:
                session.run(CYPHER_APPLY_SWARM_IP_SCORES, rows=ip_rows).consume()

            # 2. Session Traversal & Cadence Scoring
            active_rows = list(
                session.run(
                    CYPHER_ACTIVE_SESSIONS,
                    active_since_ms=active_since_ms,
                    limit=max_active_sessions,
                )
            )

            session_scores: list[SessionScoreResult] = []
            score_updates: list[dict[str, Any]] = []
            high_risk_verdicts: list[dict[str, Any]] = []

            for row in active_rows:
                features = SessionGraphFeatures(
                    session_id=str(row["session_id"]),
                    site_id=str(row["site_id"] or "demo.agendetect.com"),
                    ua=str(row["ua"] or ""),
                    edge_risk_score=float(row["edge_risk_score"] or 0.0),
                    current_risk_score=float(row["current_risk_score"] or 0.0),
                    current_classification=str(row["current_classification"] or "human"),
                    first_seen=int(row["first_seen"] or current_ms),
                    last_seen=int(row["last_seen"] or current_ms),
                    request_count=int(row["request_count"] or 0),
                    hit_edges_count=int(row["hit_edges_count"] or 0),
                    distinct_endpoints=int(row["distinct_endpoints"] or 0),
                    hit_trap=bool(row["hit_trap"]),
                    pointer_entropy=float(row["pointer_entropy"] or 0.0),
                    scroll_entropy=float(row["scroll_entropy"] or 0.0),
                    webdriver=bool(row["webdriver"]),
                    software_gl=bool(row["software_gl"]),
                    ip=str(row["ip"] or ""),
                    asn=str(row["asn"] or "AS0"),
                    is_hosting=bool(row["is_hosting"]),
                    ja4=str(row["ja4"] or ""),
                    ja4_ip_count=int(row["ja4_ip_count"] or 1),
                    device_fp=str(row["device_fp"] or ""),
                    device_ip_count=int(row["device_ip_count"] or 1),
                    agent_id=str(row["agent_id"] or ""),
                    agent_verified=bool(row["agent_verified"]),
                    has_final_verdict=bool(row["has_final_verdict"]),
                )
                scored = score_session_traversal(
                    features,
                    swarm_session_scores=swarm_session_scores,
                )
                session_scores.append(scored)

                if features.has_final_verdict or features.agent_verified:
                    continue
                if features.session_id in swarm_session_scores:
                    continue

                if (
                    abs(scored.graph_score - features.current_risk_score) >= 0.01
                    or scored.classification != features.current_classification
                ):
                    upd = {
                        "session_id": scored.session_id,
                        "graph_score": scored.graph_score,
                        "classification": scored.classification,
                        "confidence": scored.confidence,
                        "reasoning": scored.primary_reason,
                        "rule_hint": scored.rule_hint,
                        "ts_ms": current_ms,
                    }
                    score_updates.append(upd)
                    if scored.graph_score > ambiguous_high:
                        high_risk_verdicts.append(upd)

            if score_updates:
                session.run(CYPHER_UPDATE_SESSION_SCORES, updates=score_updates).consume()
            if high_risk_verdicts:
                session.run(
                    CYPHER_APPLY_HIGH_RISK_GRAPH_VERDICTS,
                    updates=high_risk_verdicts,
                ).consume()

        return ClusterScoringReport(
            ts_ms=current_ms,
            clusters=all_clusters,
            session_scores=session_scores,
        )

    def prune_old_sessions(
        self,
        now_ms: int | None = None,
        max_sessions: int = 5000,
        max_age_ms: int = 2 * 3600 * 1000,
        batch_limit: int = 1000,
    ) -> int:
        """Trim sessions older than 2 hours when total Session count exceeds 5000."""
        current_ms = now_ms if now_ms is not None else int(time.time() * 1000)
        cutoff_ms = current_ms - max_age_ms

        with self._driver.session() as session:
            count_rec = session.run(CYPHER_COUNT_SESSIONS).single()
            total_sessions = int(count_rec["total"]) if count_rec else 0
            if total_sessions <= max_sessions:
                return 0

            del_rec = session.run(
                CYPHER_PRUNE_SESSIONS,
                cutoff_ms=cutoff_ms,
                batch_limit=batch_limit,
            ).single()
            deleted = int(del_rec["deleted"]) if del_rec else 0

            if deleted > 0:
                session.run(
                    CYPHER_PRUNE_ORPHAN_IPS,
                    cutoff_ms=cutoff_ms,
                    batch_limit=min(batch_limit, 500),
                ).consume()
                logger.info(
                    "Pruned %d expired sessions from Memgraph (previous total=%d)",
                    deleted,
                    total_sessions,
                )
            return deleted
