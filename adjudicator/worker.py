"""Tier 3 Async LLM Adjudicator stream worker consuming ag:adjudicate."""

from __future__ import annotations

import json
import logging
import os
from pathlib import Path
import signal
import sys
import time
from typing import Any

from neo4j import Driver, GraphDatabase
import redis
from redis.exceptions import ResponseError

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from adjudicator.context_builder import ContextBuilder, SessionAdjudicationContext
from adjudicator.providers import AdjudicatorProvider, ProviderCallMeta
from adjudicator.schemas import AdjudicationVerdict, calibrate_risk_score

logger = logging.getLogger("adjudicator.worker")

STREAM_KEY = "ag:adjudicate"
GROUP_NAME = "ag_adj_cg"
DEFAULT_CONSUMER_NAME = "adj_1"
HOT_CACHE_TTL_SEC = 1800

WRITE_VERDICT_CYPHER = """
MERGE (s:Session {id: $sid})
ON CREATE SET s.first_seen = $ts, s.site_id = $site_id
SET s.classification = $cls,
    s.risk_score = $calibrated_score,
    s.last_seen = $ts
WITH s
OPTIONAL MATCH (s)-[old_r:ADJUDICATED_AS {source: 'llm'}]->(:Verdict)
DELETE old_r
WITH s
MERGE (v:Verdict {label: $cls})
CREATE (s)-[:ADJUDICATED_AS {
    confidence: $conf,
    source: 'llm',
    reasoning: $reasoning,
    rule_hint: $rule_hint,
    recommended_action: $recommended_action,
    model: $model,
    ts: $ts
}]->(v)
"""


class AdjudicatorWorker:
    """Consumes ambiguous middle-band sessions from Redis Stream ag:adjudicate."""

    def __init__(
        self,
        redis_client: redis.Redis | None = None,
        neo4j_driver: Driver | None = None,
        context_builder: ContextBuilder | None = None,
        provider: AdjudicatorProvider | None = None,
        consumer_name: str | None = None,
        dedup_cooldown_sec: float | None = None,
    ) -> None:
        self._redis_url = os.getenv("REDIS_URL", "redis://redis:6379/0")
        self._memgraph_host = os.getenv("MEMGRAPH_HOST", "memgraph")
        self._memgraph_port = int(os.getenv("MEMGRAPH_PORT", "7687"))

        self.redis = redis_client or redis.Redis.from_url(
            self._redis_url,
            decode_responses=True,
            socket_connect_timeout=5.0,
            socket_timeout=5.0,
        )
        self.driver = neo4j_driver
        self.consumer_name = consumer_name or os.getenv(
            "ADJUDICATOR_CONSUMER", DEFAULT_CONSUMER_NAME
        )
        self.dedup_cooldown_sec = float(
            dedup_cooldown_sec
            if dedup_cooldown_sec is not None
            else os.getenv("ADJUDICATE_COOLDOWN_SEC", "20.0")
        )
        self.context_builder = context_builder or ContextBuilder(
            neo4j_driver=self.driver,
            redis_client=self.redis,
            memgraph_host=self._memgraph_host,
            memgraph_port=self._memgraph_port,
            redis_url=self._redis_url,
        )
        self.provider = provider or AdjudicatorProvider()
        self._running = True
        self._recent_adjudicated: dict[str, float] = {}

    def _get_driver(self) -> Driver | None:
        if self.driver is not None:
            return self.driver
        try:
            user = os.getenv("MEMGRAPH_USER", "")
            password = os.getenv("MEMGRAPH_PASSWORD", "")
            auth = (user, password) if user or password else None
            self.driver = GraphDatabase.driver(
                f"bolt://{self._memgraph_host}:{self._memgraph_port}",
                auth=auth,
                connection_timeout=3.0,
            )
            return self.driver
        except Exception as exc:
            logger.warning("Memgraph connection unavailable for writeback: %s", exc)
            return None

    def ensure_consumer_group(self) -> None:
        try:
            self.redis.xgroup_create(
                name=STREAM_KEY,
                groupname=GROUP_NAME,
                id="0",
                mkstream=True,
            )
            logger.info(
                "Created Redis consumer group '%s' on stream '%s'",
                GROUP_NAME,
                STREAM_KEY,
            )
        except ResponseError as exc:
            if "BUSYGROUP" in str(exc):
                logger.debug("Consumer group '%s' already exists", GROUP_NAME)
            else:
                raise

    def stop(self) -> None:
        self._running = False

    def close(self) -> None:
        self.provider.close()
        self.context_builder.close()
        if self.driver is not None:
            try:
                self.driver.close()
            except Exception:
                pass
        try:
            self.redis.close()
        except Exception:
            pass

    def _should_skip_recent(self, session_id: str) -> bool:
        if self.dedup_cooldown_sec <= 0:
            return False
        now = time.monotonic()
        # Evict stale entries periodically
        if len(self._recent_adjudicated) > 2000:
            cutoff = now - self.dedup_cooldown_sec
            self._recent_adjudicated = {
                k: ts for k, ts in self._recent_adjudicated.items() if ts >= cutoff
            }
        prev = self._recent_adjudicated.get(session_id)
        if prev is not None and (now - prev) < self.dedup_cooldown_sec:
            return True
        return False

    def _write_verdict_to_memgraph(
        self,
        ctx: SessionAdjudicationContext,
        verdict: AdjudicationVerdict,
        meta: ProviderCallMeta,
        calibrated_score: float,
        ts_ms: int,
    ) -> bool:
        driver = self._get_driver()
        if driver is None:
            return False
        try:
            with driver.session() as session:
                session.run(
                    WRITE_VERDICT_CYPHER,
                    sid=ctx.session_id,
                    site_id=ctx.site_id,
                    cls=verdict.classification,
                    conf=float(verdict.confidence),
                    reasoning=verdict.reasoning,
                    rule_hint=verdict.rule_hint,
                    recommended_action=verdict.recommended_action,
                    model=meta.model,
                    calibrated_score=calibrated_score,
                    ts=ts_ms,
                ).consume()
            return True
        except Exception as exc:
            logger.warning(
                "Failed writing ADJUDICATED_AS edge to Memgraph for session=%s: %s",
                ctx.session_id,
                exc,
            )
            return False

    def _publish_verdict_to_redis(
        self,
        ctx: SessionAdjudicationContext,
        verdict: AdjudicationVerdict,
        meta: ProviderCallMeta,
        calibrated_score: float,
        ts_ms: int,
    ) -> dict[str, Any]:
        risk_key = f"ag:risk:session:{ctx.session_id}"
        risk_mapping = {
            "score": f"{calibrated_score:.4f}",
            "classification": verdict.classification,
            "source": "llm",
            "reason": verdict.reasoning[:280],
            "cluster_id": ctx.cluster_id or "",
            "rule_action": verdict.recommended_action,
            "rule_hint": verdict.rule_hint,
            "confidence": f"{verdict.confidence:.4f}",
            "updated_at": str(ts_ms),
        }

        verdict_record: dict[str, Any] = {
            "session_id": ctx.session_id,
            "site_id": ctx.site_id,
            "classification": verdict.classification,
            "confidence": round(float(verdict.confidence), 4),
            "recommended_action": verdict.recommended_action,
            "risk_score": calibrated_score,
            "reasoning": verdict.reasoning,
            "rule_hint": verdict.rule_hint,
            "source": "llm",
            "provider": meta.provider,
            "model": meta.model,
            "used_fallback": meta.used_fallback,
            "latency_ms": meta.latency_ms,
            "ts_ms": ts_ms,
            "ip": ctx.ip,
            "ja4": ctx.ja4_hash,
            "device_fp": ctx.device_fp,
            "sample_paths": ctx.sample_paths,
        }
        verdict_json = json.dumps(verdict_record, separators=(",", ":"))
        live_event_json = json.dumps(
            {"type": "verdict", "payload": verdict_record},
            separators=(",", ":"),
        )

        pipe = self.redis.pipeline(transaction=False)
        pipe.hset(risk_key, mapping=risk_mapping)
        pipe.expire(risk_key, HOT_CACHE_TTL_SEC)
        pipe.hincrby("ag:stats:totals", "tier3_adjudications", 1)
        pipe.lpush("ag:recent:verdicts", verdict_json)
        pipe.ltrim("ag:recent:verdicts", 0, 99)
        pipe.publish("ag:live", live_event_json)
        pipe.execute()

        return verdict_record

    def process_message(
        self, msg_id: str, fields: dict[str, Any]
    ) -> dict[str, Any] | None:
        """Adjudicate a single stream entry and persist results to Memgraph + Redis."""
        session_id = str(fields.get("session_id") or "").strip()
        if not session_id:
            self.redis.xack(STREAM_KEY, GROUP_NAME, msg_id)
            return None

        if self._should_skip_recent(session_id):
            logger.debug(
                "Skipping duplicate adjudication for session=%s within cooldown",
                session_id,
            )
            self.redis.xack(STREAM_KEY, GROUP_NAME, msg_id)
            return None

        ctx = self.context_builder.build_context(session_id, trigger_fields=fields)
        verdict, meta = self.provider.adjudicate(ctx)
        calibrated_score = calibrate_risk_score(verdict)
        now_ms = int(time.time() * 1000)

        self._write_verdict_to_memgraph(
            ctx=ctx,
            verdict=verdict,
            meta=meta,
            calibrated_score=calibrated_score,
            ts_ms=now_ms,
        )
        verdict_record = self._publish_verdict_to_redis(
            ctx=ctx,
            verdict=verdict,
            meta=meta,
            calibrated_score=calibrated_score,
            ts_ms=now_ms,
        )

        self._recent_adjudicated[session_id] = time.monotonic()
        self.redis.xack(STREAM_KEY, GROUP_NAME, msg_id)

        logger.info(
            "Adjudicated session=%s -> class=%s action=%s conf=%.2f score=%.3f model=%s (%dms)",
            session_id,
            verdict.classification,
            verdict.recommended_action,
            verdict.confidence,
            calibrated_score,
            meta.model,
            meta.latency_ms,
        )
        return verdict_record

    def _remote_gpu_online(self) -> bool:
        try:
            raw = self.redis.get("ag:worker:heartbeat")
            if not raw:
                return False
            hb = json.loads(raw)
            last_ms = int(hb.get("last_poll_ms") or 0)
            return last_ms > 0 and (int(time.time() * 1000) - last_ms) < 40000
        except Exception:
            return False

    def _consume_batch(self, stream_cursor: str = ">") -> int:
        if stream_cursor == ">" and self._remote_gpu_online():
            time.sleep(2.0)
            return 0
        response = self.redis.xreadgroup(
            groupname=GROUP_NAME,
            consumername=self.consumer_name,
            streams={STREAM_KEY: stream_cursor},
            count=5,
            block=1000 if stream_cursor == ">" else None,
        )
        if not response:
            return 0

        processed = 0
        for _stream_name, entries in response:
            for msg_id, fields in entries:
                if not fields:
                    self.redis.xack(STREAM_KEY, GROUP_NAME, msg_id)
                    continue
                try:
                    self.process_message(msg_id, fields)
                    processed += 1
                except Exception as exc:
                    logger.exception(
                        "Error processing adjudication msg_id=%s fields=%s: %s",
                        msg_id,
                        fields,
                        exc,
                    )
        return processed

    def run_forever(self) -> None:
        logger.info(
            "Starting AgenDetect Tier 3 Adjudicator Worker (consumer=%s, provider=%s)",
            self.consumer_name,
            self.provider.provider,
        )
        while self._running:
            try:
                self.ensure_consumer_group()
                break
            except Exception as exc:
                logger.warning("Waiting for Redis (%s)...", exc)
                time.sleep(2.0)

        # Drain any pending unacknowledged entries for this consumer once on startup
        if self._running:
            try:
                self._consume_batch(stream_cursor="0")
            except Exception as exc:
                logger.warning("Pending drain warning: %s", exc)

        while self._running:
            try:
                self._consume_batch(stream_cursor=">")
            except ResponseError as exc:
                if "NOGROUP" in str(exc):
                    self.ensure_consumer_group()
                else:
                    logger.error("Redis stream error: %s", exc)
                    time.sleep(1.0)
            except Exception as exc:
                logger.error("Worker loop error: %s", exc)
                time.sleep(1.5)

        logger.info("Tier 3 Adjudicator Worker stopped cleanly.")


def main() -> None:
    logging.basicConfig(
        level=os.getenv("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )
    worker = AdjudicatorWorker()

    def _handle_signal(signum: int, _frame: Any) -> None:
        logger.info("Received signal %d, shutting down...", signum)
        worker.stop()

    signal.signal(signal.SIGINT, _handle_signal)
    signal.signal(signal.SIGTERM, _handle_signal)

    try:
        worker.run_forever()
    finally:
        worker.close()


if __name__ == "__main__":
    main()
