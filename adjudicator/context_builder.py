"""Knowledge Graph + Redis fallback context builder for Tier 3 LLM Adjudicator."""

from __future__ import annotations

import json
import logging
import os
import statistics
import time
from dataclasses import asdict, dataclass, field
from typing import Any

from neo4j import Driver, GraphDatabase
import redis

logger = logging.getLogger("adjudicator.context_builder")


def _to_float(val: Any, default: float | None = None) -> float | None:
    if val is None or val == "":
        return default
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


def _to_int(val: Any, default: int = 0) -> int:
    if val is None or val == "":
        return default
    try:
        return int(float(val))
    except (TypeError, ValueError):
        return default


def _to_bool(val: Any, default: bool | None = None) -> bool | None:
    if val is None or val == "":
        return default
    if isinstance(val, bool):
        return val
    s = str(val).strip().lower()
    if s in ("true", "1", "yes"):
        return True
    if s in ("false", "0", "no"):
        return False
    return default


def _normalize_ts_ms(val: Any) -> int:
    ts = _to_float(val, 0.0) or 0.0
    if ts <= 0:
        return 0
    # Normalize Unix seconds vs Unix milliseconds
    if ts < 1e11:
        return int(ts * 1000)
    return int(ts)


@dataclass
class TraversalHit:
    path: str
    method: str = "GET"
    status: int = 200
    ts_ms: int = 0
    latency_us: int = 0
    is_trap: bool = False


@dataclass
class TraversalStats:
    sampled_hits: int = 0
    unique_paths: int = 0
    trap_hits: int = 0
    catalog_or_api_hits: int = 0
    delta_mean_ms: float | None = None
    delta_std_ms: float | None = None
    delta_cv: float | None = None
    delta_min_ms: float | None = None
    delta_max_ms: float | None = None
    ordered_hits: list[TraversalHit] = field(default_factory=list)


@dataclass
class SessionAdjudicationContext:
    session_id: str
    site_id: str = "demo.agendetect.com"
    trigger_reason: str = "ambiguous_band"
    trigger_risk_score: float = 0.55

    # Session properties
    ua: str = ""
    risk_score: float = 0.55
    current_classification: str = "unverified_agent"
    pointer_entropy: float | None = None
    scroll_entropy: float | None = None
    webdriver: bool | None = None
    request_count: int = 0
    has_telemetry: bool = False

    # 2-hop KG neighborhood: IP & ASN
    ip: str = ""
    ip_risk_score: float | None = None
    ip_other_sessions: int = 0
    asn_number: str = ""
    asn_org: str = ""
    asn_is_hosting: bool | None = None

    # JA4 TLS fingerprint neighborhood
    ja4_hash: str = ""
    ja4_risk_score: float | None = None
    ja4_shared_other_ips: int = 0
    ja4_shared_other_sessions: int = 0

    # Device fingerprint neighborhood
    device_fp: str = ""
    device_webgl_renderer: str = ""
    device_software_gl: bool | None = None
    device_risk_score: float | None = None
    device_shared_other_ips: int = 0
    device_shared_other_sessions: int = 0

    # Self-identification claim
    agent_id: str = ""
    agent_operator: str = ""
    agent_name: str = ""
    agent_purpose: str = ""
    agent_max_rps: int | None = None
    agent_verified: bool = False

    # Active cluster / neighbor verdicts
    cluster_id: str = ""
    neighbor_verdicts: list[dict[str, Any]] = field(default_factory=list)
    edge_reasons: list[str] = field(default_factory=list)

    # Ordered traversal sequence & inter-request timing statistics
    traversal: TraversalStats = field(default_factory=TraversalStats)

    # Provenance diagnostics
    data_sources: list[str] = field(default_factory=list)

    @property
    def sample_paths(self) -> list[str]:
        seen: list[str] = []
        for hit in self.traversal.ordered_hits:
            if hit.path and hit.path not in seen:
                seen.append(hit.path)
            if len(seen) >= 6:
                break
        return seen

    def to_prompt_dict(self) -> dict[str, Any]:
        """Compact, structured JSON payload tailored for <1s Tier 3 LLM reasoning."""
        hits_compact = [
            {
                "method": h.method,
                "path": h.path,
                "status": h.status,
                "ts_ms": h.ts_ms,
                **({"is_trap": True} if h.is_trap else {}),
            }
            for h in self.traversal.ordered_hits[-20:]
        ]
        return {
            "session": {
                "session_id": self.session_id,
                "site_id": self.site_id,
                "ua": self.ua or "unknown",
                "tier1_2_risk_score": round(self.risk_score, 4),
                "trigger_reason": self.trigger_reason,
                "request_count": max(self.request_count, self.traversal.sampled_hits),
                "has_js_telemetry": self.has_telemetry,
                "pointer_entropy": self.pointer_entropy,
                "scroll_entropy": self.scroll_entropy,
                "webdriver": self.webdriver,
                "edge_reasons": self.edge_reasons[:8],
            },
            "traversal": {
                "sampled_hits": self.traversal.sampled_hits,
                "unique_paths": self.traversal.unique_paths,
                "trap_hits": self.traversal.trap_hits,
                "catalog_or_api_hits": self.traversal.catalog_or_api_hits,
                "inter_request_delta_mean_ms": self.traversal.delta_mean_ms,
                "inter_request_delta_std_ms": self.traversal.delta_std_ms,
                "inter_request_delta_cv": self.traversal.delta_cv,
                "inter_request_delta_min_ms": self.traversal.delta_min_ms,
                "inter_request_delta_max_ms": self.traversal.delta_max_ms,
                "sequence": hits_compact,
            },
            "kg_neighborhood": {
                "ip": {
                    "addr": self.ip or "unknown",
                    "risk_score": self.ip_risk_score,
                    "other_sessions_on_ip": self.ip_other_sessions,
                    "asn": self.asn_number or "unknown",
                    "asn_org": self.asn_org or "unknown",
                    "is_hosting": self.asn_is_hosting,
                },
                "ja4_fingerprint": {
                    "hash": self.ja4_hash or "unknown",
                    "risk_score": self.ja4_risk_score,
                    "shared_other_distinct_ips": self.ja4_shared_other_ips,
                    "shared_other_distinct_sessions": self.ja4_shared_other_sessions,
                },
                "device_fingerprint": {
                    "hash": self.device_fp or "none",
                    "webgl_renderer": self.device_webgl_renderer or "none",
                    "software_gl": self.device_software_gl,
                    "shared_other_distinct_ips": self.device_shared_other_ips,
                    "shared_other_distinct_sessions": self.device_shared_other_sessions,
                },
                "agent_identity_claim": (
                    {
                        "agent_id": self.agent_id,
                        "operator": self.agent_operator,
                        "agent_name": self.agent_name,
                        "purpose": self.agent_purpose,
                        "max_rps": self.agent_max_rps,
                        "verified": self.agent_verified,
                    }
                    if self.agent_id
                    else None
                ),
                "cluster_id": self.cluster_id or None,
                "neighbor_verdicts": self.neighbor_verdicts,
            },
        }


def compute_traversal_stats(hits: list[TraversalHit]) -> TraversalStats:
    """Order hits chronologically and compute inter-request delta mean & std (ms)."""
    if not hits:
        return TraversalStats()

    ordered = sorted(hits, key=lambda h: h.ts_ms)[-20:]
    unique_paths = len({h.path for h in ordered if h.path})
    trap_hits = sum(
        1 for h in ordered if h.is_trap or h.path.startswith("/_ag/trap")
    )
    catalog_or_api_hits = sum(
        1
        for h in ordered
        if any(
            prefix in h.path
            for prefix in ("/catalog", "/api/", "/pricing-feed", "page=")
        )
    )

    deltas: list[float] = []
    for idx in range(1, len(ordered)):
        prev_ts = ordered[idx - 1].ts_ms
        curr_ts = ordered[idx].ts_ms
        if prev_ts > 0 and curr_ts >= prev_ts:
            deltas.append(float(curr_ts - prev_ts))

    mean_ms: float | None = None
    std_ms: float | None = None
    cv: float | None = None
    min_ms: float | None = None
    max_ms: float | None = None

    if deltas:
        mean_ms = round(statistics.fmean(deltas), 2)
        std_ms = round(statistics.pstdev(deltas) if len(deltas) > 1 else 0.0, 2)
        if mean_ms and mean_ms > 0:
            cv = round(std_ms / mean_ms, 3)
        min_ms = round(min(deltas), 2)
        max_ms = round(max(deltas), 2)

    return TraversalStats(
        sampled_hits=len(ordered),
        unique_paths=unique_paths,
        trap_hits=trap_hits,
        catalog_or_api_hits=catalog_or_api_hits,
        delta_mean_ms=mean_ms,
        delta_std_ms=std_ms,
        delta_cv=cv,
        delta_min_ms=min_ms,
        delta_max_ms=max_ms,
        ordered_hits=ordered,
    )


_HOSTING_KEYWORDS = (
    "hetzner",
    "digitalocean",
    "amazon",
    "aws",
    "google cloud",
    "gcp",
    "microsoft",
    "azure",
    "ovh",
    "linode",
    "akamai",
    "vultr",
    "choopa",
    "leaseweb",
    "contabo",
    "m247",
    "datacamp",
)


def _infer_is_hosting(asn_number: str, asn_org: str) -> bool | None:
    known_hosting_asns = {
        "AS24940",
        "AS14061",
        "AS16509",
        "AS14618",
        "AS15169",
        "AS8075",
        "AS16276",
        "AS20473",
        "AS63949",
    }
    known_residential_asns = {"AS7922", "AS7018", "AS3320", "AS701", "AS20115"}
    norm_asn = asn_number.strip().upper()
    if norm_asn and not norm_asn.startswith("AS") and norm_asn.isdigit():
        norm_asn = f"AS{norm_asn}"
    if norm_asn in known_hosting_asns:
        return True
    if norm_asn in known_residential_asns:
        return False
    if asn_org:
        lowered = asn_org.lower()
        if any(k in lowered for k in _HOSTING_KEYWORDS):
            return True
        if any(
            k in lowered
            for k in ("comcast", "at&t", "telekom", "verizon", "charter", "cox")
        ):
            return False
    return None


class ContextBuilder:
    """Queries Memgraph 2-hop neighborhood + traversal path with graceful Redis fallback."""

    _NEIGHBORHOOD_QUERY = """
    MATCH (s:Session {id: $sid})
    OPTIONAL MATCH (s)-[:FROM_IP]->(ip:IP)
    OPTIONAL MATCH (ip)-[:IN_ASN]->(asn:ASN)
    OPTIONAL MATCH (ip)<-[:FROM_IP]-(other_ip_s:Session)
    WHERE other_ip_s.id <> s.id
    WITH s, ip, asn, count(DISTINCT other_ip_s.id) AS ip_other_sessions

    OPTIONAL MATCH (s)-[:USED_TLS]->(ja4:JA4Fingerprint)
    OPTIONAL MATCH (ja4)<-[:USED_TLS]-(ja4_s:Session)
    WHERE ja4_s.id <> s.id
    OPTIONAL MATCH (ja4_s)-[:FROM_IP]->(ja4_ip:IP)
    WHERE ip IS NULL OR ja4_ip.addr <> ip.addr
    WITH s, ip, asn, ip_other_sessions, ja4,
         count(DISTINCT ja4_s.id) AS ja4_other_sessions,
         count(DISTINCT ja4_ip.addr) AS ja4_other_ips

    OPTIONAL MATCH (s)-[:USED_DEVICE]->(dev:DeviceFingerprint)
    OPTIONAL MATCH (dev)<-[:USED_DEVICE]-(dev_s:Session)
    WHERE dev_s.id <> s.id
    OPTIONAL MATCH (dev_s)-[:FROM_IP]->(dev_ip:IP)
    WHERE ip IS NULL OR dev_ip.addr <> ip.addr
    WITH s, ip, asn, ip_other_sessions, ja4, ja4_other_sessions, ja4_other_ips,
         dev,
         count(DISTINCT dev_s.id) AS dev_other_sessions,
         count(DISTINCT dev_ip.addr) AS dev_other_ips

    OPTIONAL MATCH (s)-[:CLAIMED_ID]->(ag:AgentIdentity)
    RETURN
      properties(s) AS session_props,
      properties(ip) AS ip_props,
      properties(asn) AS asn_props,
      ip_other_sessions,
      properties(ja4) AS ja4_props,
      ja4_other_sessions,
      ja4_other_ips,
      properties(dev) AS dev_props,
      dev_other_sessions,
      dev_other_ips,
      properties(ag) AS agent_props
    """

    _HITS_QUERY = """
    MATCH (s:Session {id: $sid})-[h:HIT]->(ep:Endpoint)
    RETURN
      ep.path AS path,
      coalesce(ep.is_trap, false) AS is_trap,
      h.ts AS ts,
      coalesce(h.latency, 0) AS latency,
      coalesce(h.status, 200) AS status,
      coalesce(h.method, 'GET') AS method
    ORDER BY h.ts DESC
    LIMIT 20
    """

    _NEIGHBOR_VERDICTS_QUERY = """
    MATCH (s:Session {id: $sid})-[:FROM_IP|USED_TLS|USED_DEVICE]->(shared)<-[:FROM_IP|USED_TLS|USED_DEVICE]-(ns:Session)
    WHERE ns.id <> s.id
    MATCH (ns)-[av:ADJUDICATED_AS]->(v:Verdict)
    RETURN
      v.label AS label,
      coalesce(av.source, 'graph') AS source,
      count(DISTINCT ns.id) AS session_count,
      avg(coalesce(av.confidence, 0.7)) AS avg_confidence
    """

    def __init__(
        self,
        neo4j_driver: Driver | None = None,
        redis_client: redis.Redis | None = None,
        memgraph_host: str | None = None,
        memgraph_port: int | None = None,
        redis_url: str | None = None,
    ) -> None:
        self._driver = neo4j_driver
        self._redis = redis_client
        self._memgraph_host = memgraph_host or os.getenv("MEMGRAPH_HOST", "memgraph")
        self._memgraph_port = int(
            memgraph_port or os.getenv("MEMGRAPH_PORT", "7687")
        )
        self._redis_url = redis_url or os.getenv("REDIS_URL", "redis://redis:6379/0")

    def _get_driver(self) -> Driver | None:
        if self._driver is not None:
            return self._driver
        try:
            user = os.getenv("MEMGRAPH_USER", "")
            password = os.getenv("MEMGRAPH_PASSWORD", "")
            auth = (user, password) if user or password else None
            self._driver = GraphDatabase.driver(
                f"bolt://{self._memgraph_host}:{self._memgraph_port}",
                auth=auth,
                connection_timeout=3.0,
            )
            return self._driver
        except Exception as exc:
            logger.warning("Memgraph driver init failed (%s); will use Redis fallback", exc)
            return None

    def _get_redis(self) -> redis.Redis | None:
        if self._redis is not None:
            return self._redis
        try:
            self._redis = redis.Redis.from_url(
                self._redis_url,
                decode_responses=True,
                socket_connect_timeout=2.5,
                socket_timeout=2.5,
            )
            return self._redis
        except Exception as exc:
            logger.warning("Redis client init failed in ContextBuilder: %s", exc)
            return None

    def close(self) -> None:
        if self._driver is not None:
            try:
                self._driver.close()
            except Exception:
                pass

    def build_context(
        self,
        session_id: str,
        trigger_fields: dict[str, Any] | None = None,
    ) -> SessionAdjudicationContext:
        trigger = trigger_fields or {}
        trigger_score = _to_float(trigger.get("risk_score"), 0.55) or 0.55
        ctx = SessionAdjudicationContext(
            session_id=session_id,
            site_id=str(trigger.get("site_id") or "demo.agendetect.com"),
            trigger_reason=str(trigger.get("trigger_reason") or "ambiguous_band"),
            trigger_risk_score=trigger_score,
            risk_score=trigger_score,
            ip=str(trigger.get("ip") or ""),
            ja4_hash=str(trigger.get("ja4") or ""),
            device_fp=str(trigger.get("device_fp") or ""),
        )
        if trigger:
            ctx.data_sources.append("stream_trigger")

        memgraph_hits: list[TraversalHit] = []
        memgraph_found = False

        driver = self._get_driver()
        if driver is not None:
            try:
                memgraph_found, memgraph_hits = self._populate_from_memgraph(driver, ctx)
            except Exception as exc:
                logger.warning(
                    "Memgraph query failed for session=%s (%s); falling back to Redis",
                    session_id,
                    exc,
                )

        # Always check Redis if Memgraph didn't index the session/edges yet or for latest hot-cache reasons
        r_client = self._get_redis()
        if r_client is not None:
            try:
                redis_hits = self._populate_from_redis(
                    r_client,
                    ctx,
                    need_events=(not memgraph_found or len(memgraph_hits) < 2),
                )
                if len(redis_hits) > len(memgraph_hits):
                    memgraph_hits = self._merge_hits(memgraph_hits, redis_hits)
            except Exception as exc:
                logger.warning(
                    "Redis enrichment failed for session=%s: %s", session_id, exc
                )

        ctx.traversal = compute_traversal_stats(memgraph_hits)
        if ctx.request_count < ctx.traversal.sampled_hits:
            ctx.request_count = ctx.traversal.sampled_hits

        if ctx.asn_is_hosting is None and (ctx.asn_number or ctx.asn_org):
            ctx.asn_is_hosting = _infer_is_hosting(ctx.asn_number, ctx.asn_org)

        if ctx.pointer_entropy is not None or ctx.scroll_entropy is not None or ctx.webdriver is not None:
            ctx.has_telemetry = True

        return ctx

    def _populate_from_memgraph(
        self,
        driver: Driver,
        ctx: SessionAdjudicationContext,
    ) -> tuple[bool, list[TraversalHit]]:
        hits: list[TraversalHit] = []
        found = False
        with driver.session() as session:
            rec = session.run(
                self._NEIGHBORHOOD_QUERY, sid=ctx.session_id
            ).single()
            if rec is not None and rec["session_props"] is not None:
                found = True
                ctx.data_sources.append("memgraph")
                s_props = dict(rec["session_props"] or {})
                ctx.ua = str(s_props.get("ua") or ctx.ua)
                s_risk = _to_float(s_props.get("risk_score"))
                if s_risk is not None:
                    ctx.risk_score = s_risk
                if s_props.get("site_id"):
                    ctx.site_id = str(s_props["site_id"])
                if s_props.get("classification"):
                    ctx.current_classification = str(s_props["classification"])
                pe = _to_float(s_props.get("pointer_entropy"))
                if pe is not None:
                    ctx.pointer_entropy = pe
                se = _to_float(s_props.get("scroll_entropy"))
                if se is not None:
                    ctx.scroll_entropy = se
                wd = _to_bool(s_props.get("webdriver"))
                if wd is not None:
                    ctx.webdriver = wd
                ctx.request_count = max(
                    ctx.request_count, _to_int(s_props.get("request_count"), 0)
                )

                ip_props = dict(rec["ip_props"] or {})
                if ip_props:
                    ctx.ip = str(ip_props.get("addr") or ctx.ip)
                    ctx.ip_risk_score = _to_float(ip_props.get("risk_score"))
                    ctx.ip_other_sessions = _to_int(rec["ip_other_sessions"], 0)

                asn_props = dict(rec["asn_props"] or {})
                if asn_props:
                    ctx.asn_number = str(asn_props.get("number") or ctx.asn_number)
                    ctx.asn_org = str(asn_props.get("org") or ctx.asn_org)
                    ctx.asn_is_hosting = _to_bool(asn_props.get("is_hosting"))

                ja4_props = dict(rec["ja4_props"] or {})
                if ja4_props:
                    ctx.ja4_hash = str(ja4_props.get("hash") or ctx.ja4_hash)
                    ctx.ja4_risk_score = _to_float(ja4_props.get("risk_score"))
                    prop_other_ips = max(0, _to_int(ja4_props.get("ip_count"), 0) - 1)
                    prop_other_sess = max(
                        0, _to_int(ja4_props.get("session_count"), 0) - 1
                    )
                    ctx.ja4_shared_other_ips = max(
                        _to_int(rec["ja4_other_ips"], 0), prop_other_ips
                    )
                    ctx.ja4_shared_other_sessions = max(
                        _to_int(rec["ja4_other_sessions"], 0), prop_other_sess
                    )

                dev_props = dict(rec["dev_props"] or {})
                if dev_props:
                    ctx.device_fp = str(dev_props.get("hash") or ctx.device_fp)
                    ctx.device_webgl_renderer = str(
                        dev_props.get("webgl_renderer") or ""
                    )
                    ctx.device_software_gl = _to_bool(dev_props.get("software_gl"))
                    ctx.device_risk_score = _to_float(dev_props.get("risk_score"))
                    prop_dev_ips = max(0, _to_int(dev_props.get("ip_count"), 0) - 1)
                    ctx.device_shared_other_ips = max(
                        _to_int(rec["dev_other_ips"], 0), prop_dev_ips
                    )
                    ctx.device_shared_other_sessions = _to_int(
                        rec["dev_other_sessions"], 0
                    )

                ag_props = dict(rec["agent_props"] or {})
                if ag_props:
                    ctx.agent_id = str(ag_props.get("id") or "")
                    ctx.agent_operator = str(ag_props.get("operator") or "")
                    ctx.agent_name = str(ag_props.get("agent_name") or "")
                    ctx.agent_purpose = str(ag_props.get("purpose") or "")
                    max_rps = _to_int(ag_props.get("max_rps"), 0)
                    ctx.agent_max_rps = max_rps if max_rps > 0 else None
                    ctx.agent_verified = bool(_to_bool(ag_props.get("verified"), False))

                for h_rec in session.run(self._HITS_QUERY, sid=ctx.session_id):
                    hits.append(
                        TraversalHit(
                            path=str(h_rec["path"] or "/"),
                            method=str(h_rec["method"] or "GET"),
                            status=_to_int(h_rec["status"], 200),
                            ts_ms=_normalize_ts_ms(h_rec["ts"]),
                            latency_us=_to_int(h_rec["latency"], 0),
                            is_trap=bool(h_rec["is_trap"]),
                        )
                    )

                verdicts: list[dict[str, Any]] = []
                for v_rec in session.run(
                    self._NEIGHBOR_VERDICTS_QUERY, sid=ctx.session_id
                ):
                    verdicts.append(
                        {
                            "label": str(v_rec["label"]),
                            "source": str(v_rec["source"]),
                            "session_count": _to_int(v_rec["session_count"], 1),
                            "avg_confidence": round(
                                _to_float(v_rec["avg_confidence"], 0.7) or 0.7, 3
                            ),
                        }
                    )
                ctx.neighbor_verdicts = verdicts

        return found, hits

    def _populate_from_redis(
        self,
        r_client: redis.Redis,
        ctx: SessionAdjudicationContext,
        need_events: bool = True,
    ) -> list[TraversalHit]:
        pipe = r_client.pipeline(transaction=False)
        pipe.hgetall(f"ag:risk:session:{ctx.session_id}")
        pipe.hgetall(f"ag:risk:ip:{ctx.ip}") if ctx.ip else pipe.echo("")
        pipe.hgetall(f"ag:risk:ja4:{ctx.ja4_hash}") if ctx.ja4_hash else pipe.echo("")
        pipe.hgetall(f"ag:risk:device:{ctx.device_fp}") if ctx.device_fp else pipe.echo("")
        pipe.hgetall("ag:clusters:active")
        results = pipe.execute()

        sess_risk = results[0] if isinstance(results[0], dict) else {}
        ip_risk = results[1] if isinstance(results[1], dict) else {}
        ja4_risk = results[2] if isinstance(results[2], dict) else {}
        dev_risk = results[3] if isinstance(results[3], dict) else {}
        active_clusters = results[4] if isinstance(results[4], dict) else {}

        if sess_risk:
            ctx.data_sources.append("redis_hot_cache")
            s_score = _to_float(sess_risk.get("score"))
            if s_score is not None and "memgraph" not in ctx.data_sources:
                ctx.risk_score = s_score
            if sess_risk.get("classification"):
                ctx.current_classification = str(sess_risk["classification"])
            if sess_risk.get("cluster_id"):
                ctx.cluster_id = str(sess_risk["cluster_id"])
            if sess_risk.get("reason"):
                ctx.edge_reasons.append(str(sess_risk["reason"]))

        if ip_risk and ctx.ip_risk_score is None:
            ctx.ip_risk_score = _to_float(ip_risk.get("score"))
        if ja4_risk:
            if ctx.ja4_risk_score is None:
                ctx.ja4_risk_score = _to_float(ja4_risk.get("score"))
            if not ctx.cluster_id and ja4_risk.get("cluster_id"):
                ctx.cluster_id = str(ja4_risk["cluster_id"])
        if dev_risk:
            if ctx.device_risk_score is None:
                ctx.device_risk_score = _to_float(dev_risk.get("score"))
            if not ctx.cluster_id and dev_risk.get("cluster_id"):
                ctx.cluster_id = str(dev_risk["cluster_id"])

        for cid, raw_cluster in active_clusters.items():
            try:
                c_obj = json.loads(raw_cluster)
            except (TypeError, json.JSONDecodeError):
                continue
            fp_type = c_obj.get("fingerprint_type")
            fp_hash = c_obj.get("fingerprint_hash")
            dist_ips = max(0, _to_int(c_obj.get("distinct_ips"), 0) - 1)
            dist_sess = max(0, _to_int(c_obj.get("distinct_sessions"), 0) - 1)
            if fp_type == "ja4" and ctx.ja4_hash and fp_hash == ctx.ja4_hash:
                ctx.cluster_id = ctx.cluster_id or str(cid)
                ctx.ja4_shared_other_ips = max(ctx.ja4_shared_other_ips, dist_ips)
                ctx.ja4_shared_other_sessions = max(
                    ctx.ja4_shared_other_sessions, dist_sess
                )
            elif (
                fp_type in ("device", "device_fp")
                and ctx.device_fp
                and fp_hash == ctx.device_fp
            ):
                ctx.cluster_id = ctx.cluster_id or str(cid)
                ctx.device_shared_other_ips = max(ctx.device_shared_other_ips, dist_ips)
                ctx.device_shared_other_sessions = max(
                    ctx.device_shared_other_sessions, dist_sess
                )

        if not need_events:
            return []

        events: list[dict[str, Any]] = []
        raw_recent = r_client.lrange("ag:recent:events", 0, 199) or []
        for item in raw_recent:
            try:
                parsed = json.loads(item)
                if isinstance(parsed, dict):
                    events.append(parsed)
            except (TypeError, json.JSONDecodeError):
                continue

        sess_events = [
            ev for ev in events if str(ev.get("session_id") or "") == ctx.session_id
        ]

        # Secondary fallback to ag:events stream if ag:recent:events rotated past this session
        if len(sess_events) < 2:
            try:
                stream_entries = r_client.xrevrange("ag:events", "+", "-", count=250)
                for _entry_id, fields in stream_entries:
                    if isinstance(fields, dict):
                        events.append(fields)
                        if str(fields.get("session_id") or "") == ctx.session_id:
                            sess_events.append(fields)
            except Exception:
                pass

        if not sess_events:
            return []

        if "redis_events_fallback" not in ctx.data_sources:
            ctx.data_sources.append("redis_events_fallback")

        hits: list[TraversalHit] = []
        ja4_ips: set[str] = set()
        ja4_sessions: set[str] = set()
        dev_ips: set[str] = set()
        dev_sessions: set[str] = set()

        for ev in sess_events:
            if not ctx.ua and ev.get("ua"):
                ctx.ua = str(ev["ua"])
            if not ctx.ip and ev.get("ip"):
                ctx.ip = str(ev["ip"])
            if not ctx.asn_number and ev.get("asn"):
                ctx.asn_number = str(ev["asn"])
            if not ctx.asn_org and ev.get("asn_org"):
                ctx.asn_org = str(ev["asn_org"])
            if not ctx.ja4_hash and ev.get("ja4"):
                ctx.ja4_hash = str(ev["ja4"])
            if not ctx.device_fp and ev.get("device_fp"):
                ctx.device_fp = str(ev["device_fp"])
            if not ctx.agent_id and ev.get("agent_id"):
                ctx.agent_id = str(ev["agent_id"])
                ctx.agent_operator = str(ev.get("agent_operator") or "")
                ctx.agent_purpose = str(ev.get("agent_purpose") or "")
                ctx.agent_verified = bool(_to_bool(ev.get("agent_verified"), False))

            pe = _to_float(ev.get("pointer_entropy"))
            if pe is not None and (ctx.pointer_entropy is None or pe > 0):
                ctx.pointer_entropy = pe
            se = _to_float(ev.get("scroll_entropy"))
            if se is not None and (ctx.scroll_entropy is None or se > 0):
                ctx.scroll_entropy = se
            wd = _to_bool(ev.get("webdriver"))
            if wd is not None:
                ctx.webdriver = wd
            sgl = _to_bool(ev.get("software_gl"))
            if sgl is not None:
                ctx.device_software_gl = sgl

            raw_reasons = ev.get("reasons_json") or ev.get("reasons")
            if isinstance(raw_reasons, str):
                try:
                    parsed_r = json.loads(raw_reasons)
                    if isinstance(parsed_r, list):
                        for r_item in parsed_r:
                            if str(r_item) not in ctx.edge_reasons:
                                ctx.edge_reasons.append(str(r_item))
                except json.JSONDecodeError:
                    pass
            elif isinstance(raw_reasons, list):
                for r_item in raw_reasons:
                    if str(r_item) not in ctx.edge_reasons:
                        ctx.edge_reasons.append(str(r_item))

            ev_type = str(ev.get("event_type") or "http")
            path = str(ev.get("path") or "/")
            if ev_type == "http" and not path.startswith("/_ag/telemetry"):
                hits.append(
                    TraversalHit(
                        path=path,
                        method=str(ev.get("method") or "GET"),
                        status=_to_int(ev.get("status"), 200),
                        ts_ms=_normalize_ts_ms(ev.get("ts_ms") or ev.get("ts") or time.time() * 1000),
                        latency_us=_to_int(ev.get("edge_latency_us"), 0),
                        is_trap=path.startswith("/_ag/trap"),
                    )
                )

        # Estimate cross-IP JA4/Device sharing from recent events if Memgraph wasn't indexed yet
        for ev in events:
            ev_sid = str(ev.get("session_id") or "")
            if not ev_sid or ev_sid == ctx.session_id:
                continue
            ev_ip = str(ev.get("ip") or "")
            if ctx.ja4_hash and str(ev.get("ja4") or "") == ctx.ja4_hash:
                ja4_sessions.add(ev_sid)
                if ev_ip and ev_ip != ctx.ip:
                    ja4_ips.add(ev_ip)
            if ctx.device_fp and str(ev.get("device_fp") or "") == ctx.device_fp:
                dev_sessions.add(ev_sid)
                if ev_ip and ev_ip != ctx.ip:
                    dev_ips.add(ev_ip)

        ctx.ja4_shared_other_ips = max(ctx.ja4_shared_other_ips, len(ja4_ips))
        ctx.ja4_shared_other_sessions = max(
            ctx.ja4_shared_other_sessions, len(ja4_sessions)
        )
        ctx.device_shared_other_ips = max(ctx.device_shared_other_ips, len(dev_ips))
        ctx.device_shared_other_sessions = max(
            ctx.device_shared_other_sessions, len(dev_sessions)
        )

        return hits

    @staticmethod
    def _merge_hits(
        primary: list[TraversalHit], secondary: list[TraversalHit]
    ) -> list[TraversalHit]:
        seen: set[tuple[str, str, int]] = set()
        merged: list[TraversalHit] = []
        for h in primary + secondary:
            # Bucket timestamp to 5ms to avoid duplicate stream + recent event entries
            key = (h.method, h.path, h.ts_ms // 5)
            if key not in seen:
                seen.add(key)
                merged.append(h)
        return sorted(merged, key=lambda item: item.ts_ms)[-20:]
