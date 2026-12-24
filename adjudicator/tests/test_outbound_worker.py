"""Unit tests for AgenDetect Outbound-Only RTX 3080 GPU Worker."""

from __future__ import annotations

import json
import logging
from typing import Any

import httpx
import pytest

from adjudicator.outbound_worker import (
    DEFAULT_CLOUD_API_URL,
    DEFAULT_WORKER_GPU_NAME,
    DEFAULT_WORKER_ID,
    DEFAULT_WORKER_SHARED_SECRET,
    OutboundGPUWorker,
    adapt_job_to_context,
    compute_backoff_sec,
    format_worker_model_name,
    main,
    parse_cloud_api_urls,
)
from adjudicator.providers import AdjudicatorProvider
from adjudicator.schemas import AdjudicationVerdict


def test_parse_cloud_api_urls_single_and_comma_separated() -> None:
    assert parse_cloud_api_urls(None) == [DEFAULT_CLOUD_API_URL]
    assert parse_cloud_api_urls("") == [DEFAULT_CLOUD_API_URL]
    assert parse_cloud_api_urls("https://agendetect.com/") == [
        "https://agendetect.com"
    ]
    assert parse_cloud_api_urls(
        " https://main.d2k6koyki9kq5u.amplifyapp.com/ , https://agendetect.com/ , https://main.d2k6koyki9kq5u.amplifyapp.com "
    ) == [
        "https://main.d2k6koyki9kq5u.amplifyapp.com",
        "https://agendetect.com",
    ]


def test_format_worker_model_name_and_backoff() -> None:
    assert format_worker_model_name("ollama", "gemma4:12b") == "ollama/gemma4:12b"
    assert (
        format_worker_model_name("ollama", "ollama/llama3.1:8b")
        == "ollama/llama3.1:8b"
    )
    assert compute_backoff_sec(3.0, 1, max_backoff_sec=30.0) == 3.0
    assert compute_backoff_sec(3.0, 2, max_backoff_sec=30.0) == 6.0
    assert compute_backoff_sec(3.0, 3, max_backoff_sec=30.0) == 12.0
    assert compute_backoff_sec(3.0, 6, max_backoff_sec=30.0) == 30.0


def test_adapt_job_to_context_full_contract_and_missing_optional_fields() -> None:
    contract_job: dict[str, Any] = {
        "job_id": "job_991a",
        "session_id": "ses_amb_42",
        "site_id": "demo.agendetect.com",
        "risk_score": 0.61,
        "context": {
            "session_id": "ses_amb_42",
            "site_id": "demo.agendetect.com",
            "ip": "45.76.192.14",
            "asn": "AS20473",
            "asn_org": "The Constant Company, LLC",
            "is_hosting": True,
            "ja4": "ja4_h2_t13_9a4c1e2b",
            "shared_ja4_ips": 3,
            "shared_ja4_sessions": 4,
            "device_fp": "dev_8812c",
            "software_gl": False,
            "ua": "Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0.0.0",
            "edge_risk_score": 0.61,
            "pointer_entropy": 0.16,
            "webdriver": False,
            "request_count": 6,
            "hits": [
                {
                    "path": "/catalog",
                    "ts": 1798100000000,
                    "status": 200,
                    "method": "GET",
                    "delta_ms": 0,
                },
                {
                    "path": "/catalog?page=1",
                    "ts": 1798100000310,
                    "status": 200,
                    "method": "GET",
                    "delta_ms": 310,
                },
            ],
        },
    }

    ctx = adapt_job_to_context(contract_job)
    assert ctx.session_id == "ses_amb_42"
    assert ctx.site_id == "demo.agendetect.com"
    assert ctx.ip == "45.76.192.14"
    assert ctx.asn_number == "AS20473"
    assert ctx.asn_is_hosting is True
    assert ctx.ja4_hash == "ja4_h2_t13_9a4c1e2b"
    assert ctx.ja4_shared_other_ips == 3
    assert ctx.ja4_shared_other_sessions == 4
    assert ctx.pointer_entropy == 0.16
    assert ctx.webdriver is False
    assert ctx.has_telemetry is True
    assert ctx.request_count == 6
    assert ctx.traversal.sampled_hits == 2
    assert ctx.traversal.delta_mean_ms == 310.0

    # Minimal / sparse job with delta_ms-only hits and missing optional fields
    sparse_job: dict[str, Any] = {
        "job_id": "job_sparse_01",
        "context": {
            "asn": "AS24940",
            "shared_ja4_ips": 1,
            "hits": [
                {"path": "/articles/a", "delta_ms": 0},
                {"path": "/catalog?page=2", "delta_ms": 280},
                {"path": "/_ag/trap", "delta_ms": 280},
            ],
        },
    }
    sparse_ctx = adapt_job_to_context(sparse_job)
    assert sparse_ctx.session_id == "ses_job_sparse_01"
    assert sparse_ctx.asn_is_hosting is True  # Inferred from AS24940 (Hetzner)
    assert sparse_ctx.ja4_shared_other_ips == 0  # Single IP -> 0 other IPs
    assert sparse_ctx.traversal.sampled_hits == 3
    assert sparse_ctx.traversal.trap_hits == 1
    assert sparse_ctx.traversal.delta_mean_ms == 280.0
    prompt_dict = sparse_ctx.to_prompt_dict()
    assert prompt_dict["session"]["session_id"] == "ses_job_sparse_01"


def test_outbound_worker_once_cycle_mocked_cloud_and_ollama(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO)
    captured_poll_headers: dict[str, str] = {}
    captured_poll_params: dict[str, str] = {}
    captured_ollama_body: dict[str, Any] = {}
    captured_verdict_posts: list[dict[str, Any]] = []
    captured_verdict_headers: dict[str, str] = {}

    def _ollama_handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/tags":
            return httpx.Response(
                200,
                json={
                    "models": [
                        {
                            "name": "gemma4:12b",
                            "details": {"parameter_size": "12.2B"},
                        },
                        {
                            "name": "llama3.1:8b",
                            "details": {"parameter_size": "8.0B"},
                        },
                    ]
                },
            )
        if request.url.path == "/api/chat":
            captured_ollama_body.update(json.loads(request.content.decode("utf-8")))
            llm_verdict = {
                "classification": "unverified_agent",
                "confidence": 0.89,
                "reasoning": "Robotic 310ms catalog pagination on Vultr/Constant hosting ASN AS20473 with low pointer_entropy=0.16.",
                "rule_hint": "throttle:ja4:ja4_h2_t13_9a4c1e2b:rps=2",
                "recommended_action": "THROTTLE",
            }
            return httpx.Response(
                200,
                json={
                    "model": "gemma4:12b",
                    "message": {
                        "role": "assistant",
                        "content": json.dumps(llm_verdict),
                    },
                },
            )
        return httpx.Response(404)

    def _cloud_handler(request: httpx.Request) -> httpx.Response:
        if request.method == "GET" and request.url.path == "/api/worker/jobs":
            captured_poll_headers.update(dict(request.headers))
            captured_poll_params.update(dict(request.url.params))
            return httpx.Response(
                200,
                json={
                    "ok": True,
                    "jobs": [
                        {
                            "job_id": "job_rtx_001",
                            "session_id": "ses_rtx_001",
                            "site_id": "demo.agendetect.com",
                            "risk_score": 0.61,
                            "context": {
                                "session_id": "ses_rtx_001",
                                "site_id": "demo.agendetect.com",
                                "ip": "45.76.192.14",
                                "asn": "AS20473",
                                "asn_org": "The Constant Company, LLC",
                                "is_hosting": True,
                                "ja4": "ja4_h2_t13_9a4c1e2b",
                                "shared_ja4_ips": 3,
                                "shared_ja4_sessions": 4,
                                "device_fp": "dev_9912",
                                "software_gl": False,
                                "ua": "Mozilla/5.0 Chrome/131.0.0.0",
                                "edge_risk_score": 0.61,
                                "pointer_entropy": 0.16,
                                "webdriver": False,
                                "request_count": 6,
                                "hits": [
                                    {
                                        "path": "/catalog",
                                        "ts": 1798100000000,
                                        "status": 200,
                                        "method": "GET",
                                        "delta_ms": 0,
                                    },
                                    {
                                        "path": "/catalog?page=1",
                                        "ts": 1798100000310,
                                        "status": 200,
                                        "method": "GET",
                                        "delta_ms": 310,
                                    },
                                ],
                            },
                        }
                    ],
                },
            )
        if request.method == "POST" and request.url.path == "/api/worker/verdicts":
            captured_verdict_headers.update(dict(request.headers))
            captured_verdict_posts.append(
                json.loads(request.content.decode("utf-8"))
            )
            return httpx.Response(200, json={"ok": True, "stored": True})
        return httpx.Response(404)

    ollama_client = httpx.Client(transport=httpx.MockTransport(_ollama_handler))
    cloud_client = httpx.Client(transport=httpx.MockTransport(_cloud_handler))

    provider = AdjudicatorProvider(
        provider="ollama",
        ollama_base_url="http://host.docker.internal:11434",
        ollama_model="gemma4:12b",
        ollama_fallback_model="llama3.1:8b",
        http_client=ollama_client,
    )
    worker = OutboundGPUWorker(
        cloud_api_url=DEFAULT_CLOUD_API_URL,
        worker_shared_secret=DEFAULT_WORKER_SHARED_SECRET,
        worker_id=DEFAULT_WORKER_ID,
        worker_gpu_name=DEFAULT_WORKER_GPU_NAME,
        auto_simulate="1",
        provider=provider,
        cloud_client=cloud_client,
    )

    try:
        submitted = worker.run_once()
    finally:
        worker.close()
        ollama_client.close()
        cloud_client.close()

    # 1. Verify GET /api/worker/jobs contract headers & query params
    assert captured_poll_params.get("auto_simulate") == "1"
    assert (
        captured_poll_headers.get("authorization")
        == f"Bearer {DEFAULT_WORKER_SHARED_SECRET}"
    )
    assert captured_poll_headers.get("x-worker-id") == DEFAULT_WORKER_ID
    assert captured_poll_headers.get("x-worker-gpu") == DEFAULT_WORKER_GPU_NAME
    assert captured_poll_headers.get("x-worker-model") == "ollama/gemma4:12b"

    # 2. Verify Ollama structured output invocation
    assert captured_ollama_body["model"] == "gemma4:12b"
    assert captured_ollama_body["think"] is False
    assert captured_ollama_body["format"] == AdjudicationVerdict.model_json_schema()

    # 3. Verify POST /api/worker/verdicts contract body & headers
    assert len(submitted) == 1
    assert len(captured_verdict_posts) == 1
    assert (
        captured_verdict_headers.get("authorization")
        == f"Bearer {DEFAULT_WORKER_SHARED_SECRET}"
    )
    assert "application/json" in captured_verdict_headers.get("content-type", "")

    posted = captured_verdict_posts[0]
    assert posted["job_id"] == "job_rtx_001"
    assert posted["session_id"] == "ses_rtx_001"
    assert posted["worker_id"] == DEFAULT_WORKER_ID
    assert posted["gpu_name"] == DEFAULT_WORKER_GPU_NAME
    assert posted["model"] == "ollama/gemma4:12b"
    assert isinstance(posted["latency_ms"], int) and posted["latency_ms"] >= 1
    validated_verdict = AdjudicationVerdict.model_validate(posted["verdict"])
    assert validated_verdict.classification == "unverified_agent"
    assert validated_verdict.recommended_action == "THROTTLE"

    # 4. Verify structured status log lines
    log_text = "\n".join(rec.getMessage() for rec in caplog.records)
    assert "[outbound-worker] Connected to Ollama model=gemma4:12b" in log_text
    assert (
        "[outbound-worker] Adjudicated session=ses_rtx_001 -> class=unverified_agent conf=0.89 in "
        in log_text
    )


def test_outbound_worker_cloud_url_failover_and_cli_once_entrypoint(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    posted_urls: list[str] = []

    def _multi_handler(request: httpx.Request) -> httpx.Response:
        host = request.url.host or ""
        if host == "stale-origin.agendetect.test":
            raise httpx.ConnectTimeout("Simulated stale DNS timeout")
        if host == "main.d2k6koyki9kq5u.amplifyapp.com":
            if request.url.path == "/api/worker/jobs":
                return httpx.Response(
                    200,
                    json={
                        "ok": True,
                        "jobs": [
                            {
                                "job_id": "job_swarm_02",
                                "session_id": "ses_swarm_02",
                                "risk_score": 0.71,
                                "context": {
                                    "session_id": "ses_swarm_02",
                                    "ip": "5.161.90.12",
                                    "asn": "AS24940",
                                    "asn_org": "Hetzner Online GmbH",
                                    "is_hosting": True,
                                    "ja4": "ja4_h2_t13_swarm_99",
                                    "shared_ja4_ips": 12,
                                    "software_gl": True,
                                    "hits": [
                                        {"path": "/catalog?page=1", "delta_ms": 0},
                                        {"path": "/catalog?page=2", "delta_ms": 290},
                                        {"path": "/catalog?page=3", "delta_ms": 300},
                                    ],
                                },
                            }
                        ],
                    },
                )
            if request.url.path == "/api/worker/verdicts":
                posted_urls.append(str(request.url))
                body = json.loads(request.content.decode("utf-8"))
                assert body["verdict"]["classification"] == "scraper_swarm"
                assert body["model"] == "bayesian_fallback/bayesian-heuristic-v1"
                return httpx.Response(200, json={"ok": True})
        # Simulate unreachable local Ollama so Bayesian fallback runs
        raise httpx.ConnectError("Simulated Ollama offline")

    transport = httpx.MockTransport(_multi_handler)
    real_client_cls = httpx.Client

    def _patched_client(*args: Any, **kwargs: Any) -> httpx.Client:
        kwargs["transport"] = transport
        return real_client_cls(*args, **kwargs)

    monkeypatch.setattr(httpx, "Client", _patched_client)
    monkeypatch.setenv("LLM_PROVIDER", "ollama")

    rc = main(
        [
            "--once",
            "--cloud-url",
            "https://stale-origin.agendetect.test,https://main.d2k6koyki9kq5u.amplifyapp.com",
            "--auto-simulate",
            "1",
        ]
    )
    assert rc == 0
    assert posted_urls == [
        "https://main.d2k6koyki9kq5u.amplifyapp.com/api/worker/verdicts"
    ]
