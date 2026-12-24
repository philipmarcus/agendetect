"""Tier 2 Stream Processor & Knowledge Graph scoring service worker."""

from __future__ import annotations

from dataclasses import dataclass
import json
import logging
import os
from pathlib import Path
import signal
import sys
import threading
import time
from typing import Any, Sequence

# Support running directly via `python graph/worker.py` as well as `python -m graph.worker`.
if not __package__:
    repo_root = str(Path(__file__).resolve().parent.parent)
    if repo_root not in sys.path:
        sys.path.insert(0, repo_root)

import redis
from redis.exceptions import RedisError, ResponseError

from graph.graph_client import GraphClient
from graph.models import (
    DEFAULT_POLICY,
    NormalizedEvent,
    PolicyConfig,
    normalize_stream_event,
    parse_policy_config,
)
from graph.scoring import (
    ClusterScoringReport,
    filter_ambiguous_sessions,
    rule_action_for_score,
)

logger = logging.getLogger("graph.worker")

STREAM_EVENTS_KEY = "ag:events"
STREAM_ADJUDICATE_KEY = "ag:adjudicate"
CONSUMER_GROUP = "ag_graph_cg"
POLICY_HASH_KEY = "ag:config:policy"
ACTIVE_CLUSTERS_KEY = "ag:clusters:active"
LIVE_PUBSUB_CHANNEL = "ag:live"

HOT_CACHE_TTL_SEC = 1800
ADJUDICATE_COOLDOWN_SEC = 120
ADJUDICATE_MAXLEN = 5000


@dataclass(frozen=True)
class RedisSyncStats:
    """Telemetry returned by sync_scoring_to_redis for observability and testing."""

    clusters_written: int
    hot_cache_keys_updated: int
    adjudications_queued: int
    cooldown_skipped: int


def seed_default_policy(redis_client: Any) -> int:
    """Initialize ag:config:policy defaults non-destructively via HSETNX."""
    created = 0
    for field_name, default_val in DEFAULT_POLICY.items():
        if redis_client.hsetnx(POLICY_HASH_KEY, field_name, default_val):
            created += 1
    return created


def ensure_consumer_group(
    redis_client: Any,
    stream_key: str = STREAM_EVENTS_KEY,
    group_name: str = CONSUMER_GROUP,
) -> None:
    """Ensure the Redis Stream consumer group exists (creating the stream if needed)."""
    try:
        redis_client.xgroup_create(
            name=stream_key,
            groupname=group_name,
            id="0",
            mkstream=True,
        )
        logger.info("Created consumer group '%s' on stream '%s'", group_name, stream_key)
    except ResponseError as exc:
        if "BUSYGROUP" in str(exc):
            return
        raise


def _build_hot_cache_mapping(
    *,
    score: float,
    classification: str,
    reason: str,
    cluster_id: str,
    rule_action: str,
    updated_at: int,
) -> dict[str, str]:
    return {
        "score": f"{score:.4f}",
        "classification": classification,
        "source": "graph",
        "reason": reason,
        "cluster_id": cluster_id,
        "rule_action": rule_action,
        "updated_at": str(updated_at),
    }


def _write_hot_cache_if_not_human_override(
    redis_client: Any,
    key_mappings: dict[str, dict[str, str]],
    ttl_sec: int = HOT_CACHE_TTL_SEC,
) -> int:
    """Batch-write ag:risk:* hashes with TTL while preserving manual human_feedback overrides."""
    if not key_mappings:
        return 0

    keys = list(key_mappings.keys())
    read_pipe = redis_client.pipeline(transaction=False)
    for key in keys:
        read_pipe.hget(key, "source")
    existing_sources = read_pipe.execute()

    write_pipe = redis_client.pipeline(transaction=False)
    written = 0
    for key, existing_src in zip(keys, existing_sources):
        src_str = (
            existing_src.decode("utf-8", errors="replace")
            if isinstance(existing_src, bytes)
            else str(existing_src or "")
        )
        if src_str == "human_feedback":
            continue
        write_pipe.hset(key, mapping=key_mappings[key])
        write_pipe.expire(key, ttl_sec)
        written += 1

    if written > 0:
        write_pipe.execute()
    return written


def sync_scoring_to_redis(
    redis_client: Any,
    report: ClusterScoringReport,
    policy: PolicyConfig,
    ttl_sec: int = HOT_CACHE_TTL_SEC,
    cooldown_sec: int = ADJUDICATE_COOLDOWN_SEC,
) -> RedisSyncStats:
    """Sync Tier 2 swarm clusters, hot-cache risk keys, live events, and Tier 3 ambiguous queue."""
    now_ms = report.ts_ms
    hot_cache_updates: dict[str, dict[str, str]] = {}
    active_cluster_ids: set[str] = set()

    # 1. Swarm clusters -> ag:clusters:active, ag:risk:{ja4,device,ip,session}, and ag:live Pub/Sub
    for cluster in report.clusters:
        active_cluster_ids.add(cluster.cluster_id)
        cluster_dict = cluster.to_redis_dict()
        cluster_json = json.dumps(cluster_dict)
        redis_client.hset(ACTIVE_CLUSTERS_KEY, cluster.cluster_id, cluster_json)

        rule_action = rule_action_for_score(cluster.risk_score, policy)
        mapping = _build_hot_cache_mapping(
            score=cluster.risk_score,
            classification="scraper_swarm",
            reason=cluster.reason,
            cluster_id=cluster.cluster_id,
            rule_action=rule_action,
            updated_at=now_ms,
        )

        if cluster.fingerprint_type == "ja4":
            hot_cache_updates[f"ag:risk:ja4:{cluster.fingerprint_hash}"] = mapping
        else:
            hot_cache_updates[f"ag:risk:device:{cluster.fingerprint_hash}"] = mapping

        for ip_addr in cluster.ips:
            if ip_addr:
                hot_cache_updates[f"ag:risk:ip:{ip_addr}"] = mapping

        for sid in cluster.session_ids:
            if sid:
                hot_cache_updates[f"ag:risk:session:{sid}"] = mapping

        live_msg = json.dumps({"type": "cluster", "payload": cluster_dict})
        redis_client.publish(LIVE_PUBSUB_CHANNEL, live_msg)

    # Prune stale cluster summaries older than ttl_sec from ag:clusters:active
    existing_clusters = redis_client.hgetall(ACTIVE_CLUSTERS_KEY) or {}
    stale_cutoff_ms = now_ms - (ttl_sec * 1000)
    stale_ids: list[str] = []
    for raw_cid, raw_json in existing_clusters.items():
        cid = raw_cid.decode("utf-8") if isinstance(raw_cid, bytes) else str(raw_cid)
        if cid in active_cluster_ids:
            continue
        payload_str = raw_json.decode("utf-8") if isinstance(raw_json, bytes) else str(raw_json)
        try:
            parsed = json.loads(payload_str)
            if int(parsed.get("updated_at", 0)) < stale_cutoff_ms:
                stale_ids.append(cid)
        except (ValueError, TypeError):
            stale_ids.append(cid)
    if stale_ids:
        redis_client.hdel(ACTIVE_CLUSTERS_KEY, *stale_ids)

    # 2. High-certainty non-swarm Tier 2 sessions (> ambiguous_high) -> Redis Hot Cache
    for sess in report.session_scores:
        if sess.agent_verified or sess.has_final_verdict:
            continue
        if sess.classification == "scraper_swarm":
            continue
        if sess.graph_score > policy.ambiguous_high:
            rule_action = rule_action_for_score(sess.graph_score, policy)
            sess_key = f"ag:risk:session:{sess.session_id}"
            sess_mapping = _build_hot_cache_mapping(
                score=sess.graph_score,
                classification=sess.classification,
                reason=sess.primary_reason,
                cluster_id="",
                rule_action=rule_action,
                updated_at=now_ms,
            )
            hot_cache_updates.setdefault(sess_key, sess_mapping)
            if sess.ip and (sess.hit_trap or sess.graph_score >= policy.block_threshold):
                hot_cache_updates.setdefault(f"ag:risk:ip:{sess.ip}", sess_mapping)

    hot_cache_written = _write_hot_cache_if_not_human_override(
        redis_client,
        hot_cache_updates,
        ttl_sec=ttl_sec,
    )

    # 3. Ambiguous middle-band sessions [ambiguous_low, ambiguous_high] -> Tier 3 ag:adjudicate
    ambiguous_sessions = filter_ambiguous_sessions(report.session_scores, policy)
    adjudications_queued = 0
    cooldown_skipped = 0

    for sess in ambiguous_sessions:
        cooldown_key = f"ag:adj:cooldown:{sess.session_id}"
        acquired = redis_client.set(cooldown_key, "1", ex=cooldown_sec, nx=True)
        if not acquired:
            cooldown_skipped += 1
            continue

        redis_client.xadd(
            STREAM_ADJUDICATE_KEY,
            {
                "session_id": sess.session_id,
                "site_id": sess.site_id,
                "ip": sess.ip,
                "ja4": sess.ja4,
                "device_fp": sess.device_fp,
                "risk_score": f"{sess.graph_score:.4f}",
                "trigger_reason": sess.primary_reason,
                "ts_ms": str(now_ms),
            },
            maxlen=ADJUDICATE_MAXLEN,
            approximate=True,
        )
        adjudications_queued += 1

    return RedisSyncStats(
        clusters_written=len(report.clusters),
        hot_cache_keys_updated=hot_cache_written,
        adjudications_queued=adjudications_queued,
        cooldown_skipped=cooldown_skipped,
    )


class GraphWorker:
    """Main Tier 2 service loop consuming ag:events, updating Memgraph, and running scoring jobs."""

    def __init__(
        self,
        redis_url: str | None = None,
        memgraph_host: str | None = None,
        memgraph_port: int | None = None,
        scoring_interval_sec: float | None = None,
        prune_interval_sec: float = 60.0,
        consumer_name: str | None = None,
        redis_client: Any | None = None,
        graph_client: GraphClient | None = None,
    ) -> None:
        self.redis_url = redis_url or os.getenv("REDIS_URL", "redis://redis:6379/0")
        self.memgraph_host = memgraph_host or os.getenv("MEMGRAPH_HOST", "memgraph")
        self.memgraph_port = (
            memgraph_port
            if memgraph_port is not None
            else int(os.getenv("MEMGRAPH_PORT", "7687"))
        )
        self.memgraph_user = os.getenv("MEMGRAPH_USER", "")
        self.memgraph_password = os.getenv("MEMGRAPH_PASSWORD", "")
        self.scoring_interval_sec = (
            scoring_interval_sec
            if scoring_interval_sec is not None
            else float(os.getenv("SCORING_INTERVAL_SEC", "3"))
        )
        self.prune_interval_sec = prune_interval_sec
        self.consumer_name = consumer_name or os.getenv("CONSUMER_NAME", "worker_1")

        self.redis_client = redis_client
        self.graph_client = graph_client
        self._stop_event = threading.Event()

    def stop(self) -> None:
        self._stop_event.set()

    def connect_with_retry(
        self,
        max_attempts: int = 30,
        initial_delay_sec: float = 0.5,
        max_delay_sec: float = 15.0,
    ) -> None:
        """Connect to Redis and Memgraph with exponential backoff while containers boot."""
        delay = initial_delay_sec
        for attempt in range(1, max_attempts + 1):
            try:
                if self.redis_client is None:
                    self.redis_client = redis.Redis.from_url(
                        self.redis_url,
                        decode_responses=True,
                        socket_connect_timeout=5.0,
                        socket_timeout=5.0,
                    )
                self.redis_client.ping()

                if self.graph_client is None:
                    self.graph_client = GraphClient(
                        host=self.memgraph_host,
                        port=self.memgraph_port,
                        user=self.memgraph_user,
                        password=self.memgraph_password,
                    )
                if not self.graph_client.ping():
                    raise RuntimeError("Memgraph Bolt ping returned false")

                self.graph_client.initialize_schema()
                self.graph_client.seed_verdicts()
                seed_default_policy(self.redis_client)
                ensure_consumer_group(self.redis_client, STREAM_EVENTS_KEY, CONSUMER_GROUP)

                logger.info(
                    "Connected to Redis (%s) and Memgraph (%s:%d); schema & policy ready.",
                    self.redis_url,
                    self.memgraph_host,
                    self.memgraph_port,
                )
                return
            except Exception as exc:
                if attempt >= max_attempts or self._stop_event.is_set():
                    raise
                logger.warning(
                    "Startup connection attempt %d/%d failed (%s); retrying in %.1fs...",
                    attempt,
                    max_attempts,
                    exc,
                    delay,
                )
                self._stop_event.wait(delay)
                delay = min(max_delay_sec, delay * 2.0)

    def process_stream_entries(
        self,
        entries: Sequence[tuple[str, dict[Any, Any]]],
    ) -> int:
        """Normalize a batch of Redis Stream entries, ingest into Memgraph, and XACK."""
        if not entries:
            return 0
        assert self.graph_client is not None
        assert self.redis_client is not None

        msg_ids: list[str] = []
        normalized: list[NormalizedEvent] = []

        for raw_id, fields in entries:
            msg_id = raw_id.decode("utf-8") if isinstance(raw_id, bytes) else str(raw_id)
            msg_ids.append(msg_id)
            ev = normalize_stream_event(fields, stream_msg_id=msg_id)
            if ev is not None:
                normalized.append(ev)

        ingested = 0
        if normalized:
            ingested = self.graph_client.ingest_events(normalized)

        if msg_ids:
            self.redis_client.xack(STREAM_EVENTS_KEY, CONSUMER_GROUP, *msg_ids)

        return ingested

    def _drain_pending_backlog(self) -> int:
        """Recover any unacknowledged messages assigned to this consumer on restart."""
        assert self.redis_client is not None
        total_recovered = 0
        while not self._stop_event.is_set():
            resp = self.redis_client.xreadgroup(
                groupname=CONSUMER_GROUP,
                consumername=self.consumer_name,
                streams={STREAM_EVENTS_KEY: "0"},
                count=100,
            )
            entries = self._extract_entries(resp)
            if not entries:
                break
            total_recovered += self.process_stream_entries(entries)
        if total_recovered > 0:
            logger.info("Recovered %d pending stream events on startup", total_recovered)
        return total_recovered

    @staticmethod
    def _extract_entries(xread_response: Any) -> list[tuple[str, dict[Any, Any]]]:
        if not xread_response:
            return []
        out: list[tuple[str, dict[Any, Any]]] = []
        for _stream_name, messages in xread_response:
            if messages:
                out.extend(messages)
        return out

    def load_policy(self) -> PolicyConfig:
        assert self.redis_client is not None
        raw = self.redis_client.hgetall(POLICY_HASH_KEY)
        return parse_policy_config(raw)

    def run_scoring_tick(self, now_ms: int | None = None) -> RedisSyncStats:
        """Execute one Tier 2 Memgraph cluster/session scoring pass and sync to Redis."""
        assert self.graph_client is not None
        assert self.redis_client is not None

        policy = self.load_policy()
        report = self.graph_client.run_cluster_scoring(
            now_ms=now_ms,
            ambiguous_high=policy.ambiguous_high,
        )
        stats = sync_scoring_to_redis(
            redis_client=self.redis_client,
            report=report,
            policy=policy,
        )
        if stats.clusters_written or stats.adjudications_queued:
            logger.info(
                "Scoring tick complete: clusters=%d hot_cache_keys=%d tier3_queued=%d cooldown_skipped=%d",
                stats.clusters_written,
                stats.hot_cache_keys_updated,
                stats.adjudications_queued,
                stats.cooldown_skipped,
            )
        return stats

    def run_forever(self) -> None:
        """Connect to dependencies and run the stream ingestion + periodic scoring loop."""
        self.connect_with_retry()
        assert self.redis_client is not None
        assert self.graph_client is not None

        self._drain_pending_backlog()

        last_scoring_mono = 0.0
        last_prune_mono = time.monotonic()

        logger.info(
            "GraphWorker started (group=%s consumer=%s scoring_interval=%.1fs)",
            CONSUMER_GROUP,
            self.consumer_name,
            self.scoring_interval_sec,
        )

        while not self._stop_event.is_set():
            try:
                resp = self.redis_client.xreadgroup(
                    groupname=CONSUMER_GROUP,
                    consumername=self.consumer_name,
                    streams={STREAM_EVENTS_KEY: ">"},
                    count=100,
                    block=500,
                )
                entries = self._extract_entries(resp)
                if entries:
                    self.process_stream_entries(entries)
            except ResponseError as exc:
                if "NOGROUP" in str(exc):
                    ensure_consumer_group(self.redis_client, STREAM_EVENTS_KEY, CONSUMER_GROUP)
                else:
                    logger.exception("Redis stream read error: %s", exc)
                    self._stop_event.wait(1.0)
            except RedisError as exc:
                logger.warning("Transient Redis connection error (%s); backing off 1s", exc)
                self._stop_event.wait(1.0)
            except Exception as exc:
                logger.exception("Unexpected error ingesting stream batch: %s", exc)
                self._stop_event.wait(1.0)

            now_mono = time.monotonic()
            if now_mono - last_scoring_mono >= self.scoring_interval_sec:
                try:
                    self.run_scoring_tick()
                except Exception as exc:
                    logger.exception("Error during cluster scoring tick: %s", exc)
                last_scoring_mono = now_mono

            if now_mono - last_prune_mono >= self.prune_interval_sec:
                try:
                    self.graph_client.prune_old_sessions()
                except Exception as exc:
                    logger.exception("Error during Memgraph session pruning: %s", exc)
                last_prune_mono = now_mono

        self.shutdown()

    def shutdown(self) -> None:
        logger.info("Shutting down GraphWorker...")
        if self.graph_client is not None:
            try:
                self.graph_client.close()
            except Exception:
                pass
        if self.redis_client is not None:
            try:
                self.redis_client.close()
            except Exception:
                pass


def main() -> None:
    logging.basicConfig(
        level=os.getenv("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )
    worker = GraphWorker()

    def _handle_signal(signum: int, _frame: Any) -> None:
        logger.info("Received signal %d; stopping worker loop...", signum)
        worker.stop()

    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)
    worker.run_forever()


if __name__ == "__main__":
    main()
