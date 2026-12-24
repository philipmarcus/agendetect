"""Unit & contract tests for AgenDetect Tier 3 Async LLM Adjudicator."""

from __future__ import annotations

import json
from typing import Any

import httpx
from pydantic import ValidationError
import pytest

from adjudicator.context_builder import (
    ContextBuilder,
    SessionAdjudicationContext,
    TraversalHit,
    compute_traversal_stats,
)
from adjudicator.providers import (
    AdjudicatorProvider,
    BayesianHeuristicAdjudicator,
    select_ollama_model_from_tags,
)
from adjudicator.schemas import (
    AdjudicationVerdict,
    calibrate_risk_score,
    gemini_response_schema,
    openai_strict_json_schema,
)
from adjudicator.worker import GROUP_NAME, STREAM_KEY, AdjudicatorWorker


# ----------------------------------------------------------------------
# 1. Pydantic Schema & Risk Calibration Tests
# ----------------------------------------------------------------------
def test_adjudication_verdict_schema_valid_and_strict() -> None:
    verdict = AdjudicationVerdict(
        classification="unverified_agent",
        confidence=0.84,
        reasoning="6 hits across /catalog/* with robotic mean delta 340ms (std 28ms), pointer_entropy=0.18, SwiftShader WebGL.",
        rule_hint="serve_lite:session:ses_amb3a_01",
        recommended_action="SERVE_LITE",
    )
    assert verdict.classification == "unverified_agent"
    assert verdict.recommended_action == "SERVE_LITE"

    schema = AdjudicationVerdict.model_json_schema()
    assert schema.get("additionalProperties") is False
    assert set(schema["required"]) == {
        "classification",
        "confidence",
        "reasoning",
        "rule_hint",
        "recommended_action",
    }

    oai_schema = openai_strict_json_schema()
    assert oai_schema["additionalProperties"] is False
    assert set(oai_schema["required"]) == set(schema["required"])

    gem_schema = gemini_response_schema()
    assert gem_schema["type"] == "OBJECT"
    assert set(gem_schema["required"]) == set(schema["required"])


@pytest.mark.parametrize(
    "bad_payload",
    [
        {
            "classification": "cyborg",
            "confidence": 0.8,
            "reasoning": "Invalid classification literal test",
            "rule_hint": "allow:session:x",
            "recommended_action": "ALLOW",
        },
        {
            "classification": "human",
            "confidence": 1.25,
            "reasoning": "Confidence above 1.0 should fail",
            "rule_hint": "allow:session:x",
            "recommended_action": "ALLOW",
        },
        {
            "classification": "human",
            "confidence": -0.1,
            "reasoning": "Negative confidence should fail",
            "rule_hint": "allow:session:x",
            "recommended_action": "ALLOW",
        },
        {
            "classification": "human",
            "confidence": 0.9,
            "reasoning": "Invalid action literal test",
            "rule_hint": "allow:session:x",
            "recommended_action": "CAPTCHA",
        },
        {
            "classification": "human",
            "confidence": 0.9,
            "reasoning": "Extra field forbidden test",
            "rule_hint": "allow:session:x",
            "recommended_action": "ALLOW",
            "unexpected_field": 123,
        },
    ],
)
def test_adjudication_verdict_rejects_invalid_inputs(
    bad_payload: dict[str, Any],
) -> None:
    with pytest.raises(ValidationError):
        AdjudicationVerdict.model_validate(bad_payload)


def test_calibrate_risk_score_bands() -> None:
    human_v = AdjudicationVerdict(
        classification="human",
        confidence=0.92,
        reasoning="Residential Comcast ASN, pointer_entropy=3.4, variable think times.",
        rule_hint="allow:session:human_verified",
        recommended_action="ALLOW",
    )
    swarm_v = AdjudicationVerdict(
        classification="scraper_swarm",
        confidence=0.91,
        reasoning="JA4 shared across 14 Hetzner/DO/AWS IPs scraping /catalog?page=1..12.",
        rule_hint="block:ja4:ja4_h2_t13_swarm_alpha",
        recommended_action="BLOCK",
    )
    stealth_v = AdjudicationVerdict(
        classification="unverified_agent",
        confidence=0.80,
        reasoning="340ms semi-regular catalog traversal without JS telemetry.",
        rule_hint="serve_lite:session:ambiguous_reader",
        recommended_action="SERVE_LITE",
    )
    assert calibrate_risk_score(human_v) < 0.20
    assert calibrate_risk_score(swarm_v) >= 0.95
    assert calibrate_risk_score(stealth_v) > 0.75


# ----------------------------------------------------------------------
# 2. Traversal Timing & Context Builder Tests
# ----------------------------------------------------------------------
def test_compute_traversal_stats_timing_deltas() -> None:
    hits = [
        TraversalHit(path="/catalog/gpu-clusters", ts_ms=1000680),
        TraversalHit(path="/articles/agentic-web", ts_ms=1000000),
        TraversalHit(path="/catalog/edge-gateways", ts_ms=1000340),
        TraversalHit(path="/_ag/trap", ts_ms=1001020, is_trap=True),
    ]
    stats = compute_traversal_stats(hits)
    assert stats.sampled_hits == 4
    assert stats.trap_hits == 1
    assert stats.delta_mean_ms == 340.0
    assert stats.delta_std_ms == 0.0
    assert stats.delta_cv == 0.0
    assert [h.path for h in stats.ordered_hits] == [
        "/articles/agentic-web",
        "/catalog/edge-gateways",
        "/catalog/gpu-clusters",
        "/_ag/trap",
    ]


class _FakeRedisPipeline:
    def __init__(self, store: "_FakeRedis") -> None:
        self._store = store
        self._ops: list[tuple[str, tuple[Any, ...], dict[str, Any]]] = []

    def hgetall(self, key: str) -> "_FakeRedisPipeline":
        self._ops.append(("hgetall", (key,), {}))
        return self

    def echo(self, val: str) -> "_FakeRedisPipeline":
        self._ops.append(("echo", (val,), {}))
        return self

    def hset(self, key: str, mapping: dict[str, str]) -> "_FakeRedisPipeline":
        self._ops.append(("hset", (key,), {"mapping": mapping}))
        return self

    def expire(self, key: str, ttl: int) -> "_FakeRedisPipeline":
        self._ops.append(("expire", (key, ttl), {}))
        return self

    def hincrby(self, key: str, field: str, amount: int) -> "_FakeRedisPipeline":
        self._ops.append(("hincrby", (key, field, amount), {}))
        return self

    def lpush(self, key: str, val: str) -> "_FakeRedisPipeline":
        self._ops.append(("lpush", (key, val), {}))
        return self

    def ltrim(self, key: str, start: int, end: int) -> "_FakeRedisPipeline":
        self._ops.append(("ltrim", (key, start, end), {}))
        return self

    def publish(self, channel: str, msg: str) -> "_FakeRedisPipeline":
        self._ops.append(("publish", (channel, msg), {}))
        return self

    def execute(self) -> list[Any]:
        out: list[Any] = []
        for name, args, kwargs in self._ops:
            fn = getattr(self._store, name)
            out.append(fn(*args, **kwargs))
        self._ops.clear()
        return out


class _FakeRedis:
    def __init__(self) -> None:
        self.hashes: dict[str, dict[str, str]] = {}
        self.lists: dict[str, list[str]] = {}
        self.ttls: dict[str, int] = {}
        self.published: list[tuple[str, str]] = []
        self.acked: list[tuple[str, str, str]] = []

    def pipeline(self, transaction: bool = False) -> _FakeRedisPipeline:
        return _FakeRedisPipeline(self)

    def echo(self, val: str) -> str:
        return val

    def hgetall(self, key: str) -> dict[str, str]:
        return dict(self.hashes.get(key, {}))

    def hset(self, key: str, mapping: dict[str, str]) -> int:
        bucket = self.hashes.setdefault(key, {})
        bucket.update({k: str(v) for k, v in mapping.items()})
        return len(mapping)

    def expire(self, key: str, ttl: int) -> bool:
        self.ttls[key] = ttl
        return True

    def hincrby(self, key: str, field: str, amount: int) -> int:
        bucket = self.hashes.setdefault(key, {})
        new_val = int(bucket.get(field, "0")) + amount
        bucket[field] = str(new_val)
        return new_val

    def lpush(self, key: str, val: str) -> int:
        lst = self.lists.setdefault(key, [])
        lst.insert(0, val)
        return len(lst)

    def ltrim(self, key: str, start: int, end: int) -> bool:
        lst = self.lists.get(key, [])
        self.lists[key] = lst[start : end + 1]
        return True

    def lrange(self, key: str, start: int, end: int) -> list[str]:
        return list(self.lists.get(key, [])[start : end + 1])

    def xrevrange(
        self, key: str, max_id: str = "+", min_id: str = "-", count: int = 100
    ) -> list[Any]:
        return []

    def publish(self, channel: str, msg: str) -> int:
        self.published.append((channel, msg))
        return 1

    def xack(self, stream: str, group: str, msg_id: str) -> int:
        self.acked.append((stream, group, msg_id))
        return 1

    def close(self) -> None:
        pass


def test_context_builder_redis_fallback_when_memgraph_offline() -> None:
    fake_redis = _FakeRedis()
    sid = "ses_amb3a_fallback01"
    fake_redis.hset(
        f"ag:risk:session:{sid}",
        mapping={
            "score": "0.58",
            "classification": "unverified_agent",
            "reason": "missing_client_hints",
        },
    )
    base_ts = 1798183800000
    for i, path in enumerate(
        [
            "/articles/agentic-web",
            "/catalog/gpu-clusters",
            "/catalog/edge-gateways",
            "/pricing-feed",
        ]
    ):
        ev = {
            "session_id": sid,
            "event_type": "http",
            "ts_ms": base_ts + i * 350,
            "ip": "52.87.114.23",
            "asn": "AS14618",
            "asn_org": "Amazon.com, Inc.",
            "ja4": "ja4_h2_t13_amb_abc123",
            "device_fp": "dev_stealth_01",
            "method": "GET",
            "path": path,
            "status": 200,
            "ua": "Mozilla/5.0 Chrome/131.0.0.0",
            "pointer_entropy": 0.18,
            "webdriver": False,
            "software_gl": True,
        }
        fake_redis.lpush("ag:recent:events", json.dumps(ev))

    builder = ContextBuilder(
        neo4j_driver=None,
        redis_client=fake_redis,  # type: ignore[arg-type]
        memgraph_host="127.0.0.1",
        memgraph_port=1,  # Unreachable port -> graceful fallback
    )
    ctx = builder.build_context(
        sid,
        trigger_fields={
            "session_id": sid,
            "ip": "52.87.114.23",
            "ja4": "ja4_h2_t13_amb_abc123",
            "risk_score": "0.58",
        },
    )
    assert "redis_events_fallback" in ctx.data_sources
    assert ctx.traversal.sampled_hits == 4
    assert ctx.traversal.delta_mean_ms == 350.0
    assert ctx.pointer_entropy == 0.18
    assert ctx.device_software_gl is True
    assert ctx.asn_is_hosting is True


# ----------------------------------------------------------------------
# 3. Ollama Model Selection, Structured Chat & Bayesian Fallback Tests
# ----------------------------------------------------------------------
def test_ollama_tags_model_selection_priority() -> None:
    # 1. Prefers gemma4:12b when installed
    tags_1 = {
        "models": [
            {"name": "llama3.1:8b", "details": {"parameter_size": "8.0B"}},
            {"name": "gemma4:12b", "details": {"parameter_size": "12.2B"}},
        ]
    }
    assert select_ollama_model_from_tags(tags_1) == "gemma4:12b"

    # 2. Falls back to llama3.1:8b when gemma4:12b is absent
    tags_2 = {
        "models": [
            {"name": "qwen3:14b", "details": {"parameter_size": "14.8B"}},
            {"name": "llama3.1:8b", "details": {"parameter_size": "8.0B"}},
        ]
    }
    assert select_ollama_model_from_tags(tags_2) == "llama3.1:8b"

    # 3. Picks smallest fast chat model (<=26B), skipping embeddings & >26B models
    tags_3 = {
        "models": [
            {
                "name": "nomic-embed-text:latest",
                "details": {"parameter_size": "137M", "family": "nomic-bert"},
            },
            {"name": "llama3.3:70b", "details": {"parameter_size": "70.6B"}},
            {"name": "qwen3:14b", "details": {"parameter_size": "14.8B"}},
            {"name": "qwen2.5:7b", "details": {"parameter_size": "7.6B"}},
        ]
    }
    assert select_ollama_model_from_tags(tags_3) == "qwen2.5:7b"


def test_ollama_chat_request_enforces_think_false_and_json_schema() -> None:
    captured_chat_body: dict[str, Any] = {}

    def _handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/tags":
            return httpx.Response(
                200,
                json={
                    "models": [
                        {"name": "gemma4:12b", "details": {"parameter_size": "12B"}}
                    ]
                },
            )
        if request.url.path == "/api/chat":
            captured_chat_body.update(json.loads(request.content.decode("utf-8")))
            verdict_json = json.dumps(
                {
                    "classification": "unverified_agent",
                    "confidence": 0.87,
                    "reasoning": "5 catalog hits at 330ms mean delta (std 22ms) with pointer_entropy=0.18 and SwiftShader WebGL on AWS ASN.",
                    "rule_hint": "throttle:ja4:ja4_h2_t13_amb_01:rps=2",
                    "recommended_action": "THROTTLE",
                }
            )
            return httpx.Response(
                200,
                json={"model": "gemma4:12b", "message": {"role": "assistant", "content": verdict_json}},
            )
        return httpx.Response(404)

    client = httpx.Client(transport=httpx.MockTransport(_handler))
    provider = AdjudicatorProvider(
        provider="ollama",
        ollama_base_url="http://ollama.local:11434",
        http_client=client,
    )
    ctx = SessionAdjudicationContext(
        session_id="ses_test_ollama",
        ip="52.87.114.23",
        ja4_hash="ja4_h2_t13_amb_01",
        pointer_entropy=0.18,
    )
    verdict, meta = provider.adjudicate(ctx)

    assert meta.provider == "ollama"
    assert meta.model == "gemma4:12b"
    assert meta.used_fallback is False
    assert verdict.classification == "unverified_agent"
    assert verdict.recommended_action == "THROTTLE"

    # Verify critical Ollama fast structured-output flags
    assert captured_chat_body["stream"] is False
    assert captured_chat_body["think"] is False
    assert captured_chat_body["options"] == {"temperature": 0.1, "num_predict": 320}
    assert captured_chat_body["format"] == AdjudicationVerdict.model_json_schema()


def test_cloud_rest_adapters_openai_anthropic_gemini() -> None:
    sample_verdict = {
        "classification": "scraper_swarm",
        "confidence": 0.93,
        "reasoning": "JA4 fingerprint shared across 14 Hetzner/DigitalOcean/AWS IPs enumerating /catalog?page=1..12.",
        "rule_hint": "block:ja4:ja4_h2_t13_swarm_alpha",
        "recommended_action": "BLOCK",
    }

    def _cloud_handler(request: httpx.Request) -> httpx.Response:
        if "api.openai.com" in str(request.url):
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {"message": {"content": json.dumps(sample_verdict)}}
                    ]
                },
            )
        if "api.anthropic.com" in str(request.url):
            return httpx.Response(
                200,
                json={
                    "content": [
                        {"type": "tool_use", "name": "emit_adjudication_verdict", "input": sample_verdict}
                    ]
                },
            )
        if "generativelanguage.googleapis.com" in str(request.url):
            return httpx.Response(
                200,
                json={
                    "candidates": [
                        {"content": {"parts": [{"text": json.dumps(sample_verdict)}]}}
                    ]
                },
            )
        return httpx.Response(404)

    ctx = SessionAdjudicationContext(session_id="ses_cloud_01", ja4_hash="ja4_h2_t13_swarm_alpha")
    client = httpx.Client(transport=httpx.MockTransport(_cloud_handler))

    for prov_name, kwargs in [
        ("openai", {"openai_api_key": "sk-test"}),
        ("anthropic", {"anthropic_api_key": "sk-ant-test"}),
        ("gemini", {"gemini_api_key": "ai-za-test"}),
    ]:
        prov = AdjudicatorProvider(provider=prov_name, http_client=client, **kwargs)
        verdict, meta = prov.adjudicate(ctx)
        assert meta.provider == prov_name
        assert meta.used_fallback is False
        assert verdict.classification == "scraper_swarm"
        assert verdict.recommended_action == "BLOCK"


def test_provider_automatic_bayesian_fallback_when_llm_unreachable() -> None:
    def _failing_handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectTimeout("Simulated Ollama timeout")

    client = httpx.Client(transport=httpx.MockTransport(_failing_handler))
    provider = AdjudicatorProvider(
        provider="ollama",
        ollama_base_url="http://127.0.0.1:11434",
        http_client=client,
    )

    # Case A: Distributed Scraper Swarm context
    swarm_ctx = SessionAdjudicationContext(
        session_id="ses_swm_alpha_1",
        ip="5.161.80.11",
        asn_number="AS24940",
        asn_org="Hetzner Online GmbH",
        asn_is_hosting=True,
        ja4_hash="ja4_h2_t13_swarm_alpha",
        ja4_shared_other_ips=13,
        ja4_shared_other_sessions=13,
        device_fp="dev_swiftshader_99a1",
        device_software_gl=True,
        traversal=compute_traversal_stats(
            [
                TraversalHit(path="/catalog?page=1", ts_ms=1000),
                TraversalHit(path="/catalog?page=2", ts_ms=1320),
                TraversalHit(path="/catalog?page=3", ts_ms=1650),
                TraversalHit(path="/api/products.json", ts_ms=1980),
            ]
        ),
    )
    verdict, meta = provider.adjudicate(swarm_ctx)
    assert meta.used_fallback is True
    assert meta.provider == "bayesian_fallback"
    assert verdict.classification == "scraper_swarm"
    assert verdict.recommended_action == "BLOCK"
    assert "ja4_h2_t13_swarm_alpha" in verdict.rule_hint

    # Case B: Organic Human context
    human_ctx = SessionAdjudicationContext(
        session_id="ses_hum_01",
        ip="73.162.44.19",
        asn_number="AS7922",
        asn_org="Comcast Cable Communications, LLC",
        asn_is_hosting=False,
        pointer_entropy=3.42,
        webdriver=False,
        device_software_gl=False,
        has_telemetry=True,
        traversal=compute_traversal_stats(
            [
                TraversalHit(path="/", ts_ms=1000),
                TraversalHit(path="/articles/agentic-web", ts_ms=3400),
                TraversalHit(path="/pricing", ts_ms=8900),
            ]
        ),
    )
    h_verdict = BayesianHeuristicAdjudicator.adjudicate(human_ctx)
    assert h_verdict.classification == "human"
    assert h_verdict.recommended_action == "ALLOW"

    # Case C: Verified Self-Identifying Agent context
    agent_ctx = SessionAdjudicationContext(
        session_id="ses_ver_perp",
        agent_id="ag_perplexity_verified",
        agent_operator="Perplexity AI",
        agent_max_rps=15,
        agent_verified=True,
    )
    v_verdict = BayesianHeuristicAdjudicator.adjudicate(agent_ctx)
    assert v_verdict.classification == "verified_agent"
    assert v_verdict.recommended_action == "ALLOW"


# ----------------------------------------------------------------------
# 4. End-to-End Worker Processing Test (Memgraph + Redis Updates)
# ----------------------------------------------------------------------
class _FakeNeo4jResult:
    def consume(self) -> None:
        return None


class _FakeNeo4jSession:
    def __init__(self, queries: list[tuple[str, dict[str, Any]]]) -> None:
        self._queries = queries

    def __enter__(self) -> "_FakeNeo4jSession":
        return self

    def __exit__(self, *args: Any) -> None:
        return None

    def run(self, query: str, **params: Any) -> _FakeNeo4jResult:
        self._queries.append((query, params))
        return _FakeNeo4jResult()


class _FakeNeo4jDriver:
    def __init__(self) -> None:
        self.queries: list[tuple[str, dict[str, Any]]] = []

    def session(self) -> _FakeNeo4jSession:
        return _FakeNeo4jSession(self.queries)

    def close(self) -> None:
        return None


class _StubContextBuilder:
    def __init__(self, ctx: SessionAdjudicationContext) -> None:
        self._ctx = ctx

    def build_context(
        self, session_id: str, trigger_fields: dict[str, Any] | None = None
    ) -> SessionAdjudicationContext:
        return self._ctx

    def close(self) -> None:
        return None


def test_worker_writes_memgraph_edge_and_updates_redis() -> None:
    fake_redis = _FakeRedis()
    fake_driver = _FakeNeo4jDriver()
    sid = "ses_amb3a_worker99"
    ctx = SessionAdjudicationContext(
        session_id=sid,
        site_id="demo.agendetect.com",
        ip="52.87.114.23",
        asn_number="AS14618",
        asn_org="Amazon.com, Inc.",
        asn_is_hosting=True,
        ja4_hash="ja4_h2_t13_amb_99",
        pointer_entropy=0.17,
        device_software_gl=True,
        has_telemetry=True,
        traversal=compute_traversal_stats(
            [
                TraversalHit(path="/articles/agentic-web", ts_ms=1000),
                TraversalHit(path="/catalog/gpu-clusters", ts_ms=1340),
                TraversalHit(path="/catalog/inference-nodes", ts_ms=1690),
                TraversalHit(path="/pricing-feed", ts_ms=2020),
            ]
        ),
    )

    provider = AdjudicatorProvider(provider="heuristic")
    worker = AdjudicatorWorker(
        redis_client=fake_redis,  # type: ignore[arg-type]
        neo4j_driver=fake_driver,  # type: ignore[arg-type]
        context_builder=_StubContextBuilder(ctx),  # type: ignore[arg-type]
        provider=provider,
    )

    record = worker.process_message(
        "1798183800000-0",
        {"session_id": sid, "risk_score": "0.56"},
    )
    assert record is not None
    assert record["classification"] == "unverified_agent"
    assert record["source"] == "llm"

    # 1. Memgraph ADJUDICATED_AS writeback
    assert len(fake_driver.queries) == 1
    cypher, params = fake_driver.queries[0]
    assert "ADJUDICATED_AS" in cypher
    assert params["sid"] == sid
    assert params["cls"] == "unverified_agent"

    # 2. Redis hot cache ag:risk:session:<sid>
    risk_hash = fake_redis.hashes[f"ag:risk:session:{sid}"]
    assert risk_hash["source"] == "llm"
    assert risk_hash["classification"] == "unverified_agent"
    assert risk_hash["rule_action"] in ("SERVE_LITE", "THROTTLE", "CHALLENGE", "BLOCK")
    assert fake_redis.ttls[f"ag:risk:session:{sid}"] == 1800

    # 3. Stats counter, recent verdicts list, Pub/Sub ag:live, and XACK
    assert fake_redis.hashes["ag:stats:totals"]["tier3_adjudications"] == "1"
    assert len(fake_redis.lists["ag:recent:verdicts"]) == 1
    assert len(fake_redis.published) == 1
    channel, raw_live = fake_redis.published[0]
    assert channel == "ag:live"
    live_msg = json.loads(raw_live)
    assert live_msg["type"] == "verdict"
    assert live_msg["payload"]["session_id"] == sid
    assert fake_redis.acked == [(STREAM_KEY, GROUP_NAME, "1798183800000-0")]
