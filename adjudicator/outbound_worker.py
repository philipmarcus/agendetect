"""Outbound-only RTX 3080 GPU Adjudicator Worker for AgenDetect.

Polls the cloud S3-backed worker queue over outbound HTTPS (ZERO inbound ports),
runs Tier 3 LLM adjudication locally against Ollama (gemma4:12b / llama3.1:8b)
with cloud/Bayesian fallback, and posts structured verdicts back to the cloud API.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
from pathlib import Path
import signal
import sys
import threading
import time
from typing import Any

import httpx

if __package__ in (None, ""):
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from adjudicator.context_builder import (
    SessionAdjudicationContext,
    TraversalHit,
    _infer_is_hosting,
    _normalize_ts_ms,
    _to_bool,
    _to_float,
    _to_int,
    compute_traversal_stats,
)
from adjudicator.providers import AdjudicatorProvider
from adjudicator.s3_queue_fallback import poll_s3_jobs, resolve_aws_creds, submit_s3_verdict
from adjudicator.schemas import AdjudicationVerdict

logger = logging.getLogger("adjudicator.outbound_worker")

DEFAULT_CLOUD_API_URL = "https://main.d2k6koyki9kq5u.amplifyapp.com"
DEFAULT_WORKER_SHARED_SECRET = "ag_rtx_worker_2026_9c4e1b"
DEFAULT_WORKER_ID = "rtx3080-home-192"
DEFAULT_WORKER_GPU_NAME = "NVIDIA GeForce RTX 3080 (10GB)"
DEFAULT_POLL_INTERVAL_SEC = 3.0
DEFAULT_AUTO_SIMULATE = "1"
DEFAULT_CLOUD_TIMEOUT_SEC = 10.0
DEFAULT_LLM_TIMEOUT_SEC = 25.0
DEFAULT_MAX_BACKOFF_SEC = 30.0


def _clean_env(name: str, default: str) -> str:
    raw = os.getenv(name)
    if raw is None:
        return default
    cleaned = raw.strip()
    if len(cleaned) >= 2 and cleaned[0] == cleaned[-1] and cleaned[0] in ('"', "'"):
        cleaned = cleaned[1:-1].strip()
    return cleaned if cleaned else default


def parse_cloud_api_urls(raw: str | list[str] | None) -> list[str]:
    """Parse single or comma-separated CLOUD_API_URL values into ordered base URLs."""
    items: list[str] = []
    if isinstance(raw, list):
        candidates = raw
    elif isinstance(raw, str) and raw.strip():
        candidates = raw.split(",")
    else:
        candidates = [DEFAULT_CLOUD_API_URL]

    for entry in candidates:
        cleaned = str(entry).strip().strip('"').strip("'").rstrip("/")
        if cleaned and cleaned not in items:
            items.append(cleaned)

    return items or [DEFAULT_CLOUD_API_URL]


def format_worker_model_name(provider: str, model: str) -> str:
    """Format reported model identifier as '<provider>/<model>', e.g. 'ollama/gemma4:12b'."""
    clean_model = (model or "unknown").strip()
    if "/" in clean_model:
        return clean_model
    clean_provider = (provider or "ollama").strip()
    return f"{clean_provider}/{clean_model}"


def compute_backoff_sec(
    poll_interval_sec: float,
    consecutive_failures: int,
    max_backoff_sec: float = DEFAULT_MAX_BACKOFF_SEC,
) -> float:
    """Compute bounded exponential backoff (seconds) after transient network failures."""
    base = max(0.5, float(poll_interval_sec))
    step = max(0, min(int(consecutive_failures) - 1, 5))
    return round(min(float(max_backoff_sec), base * (2**step)), 2)


def _normalize_shared_count(raw_ctx: dict[str, Any], explicit_other_key: str, shared_key: str) -> int:
    if explicit_other_key in raw_ctx and raw_ctx.get(explicit_other_key) is not None:
        return max(0, _to_int(raw_ctx.get(explicit_other_key), 0))
    if shared_key in raw_ctx and raw_ctx.get(shared_key) is not None:
        val = max(0, _to_int(raw_ctx.get(shared_key), 0))
        return 0 if val <= 1 else val
    return 0


def adapt_job_to_context(job: dict[str, Any]) -> SessionAdjudicationContext:
    """Adapt an incoming cloud queue job payload into a SessionAdjudicationContext.

    Handles missing or partial optional fields gracefully so Tier 3 LLM prompts and
    Bayesian heuristic fallback always receive a coherent, well-typed context.
    """
    safe_job = job if isinstance(job, dict) else {}
    raw_ctx = safe_job.get("context")
    ctx_dict: dict[str, Any] = raw_ctx if isinstance(raw_ctx, dict) else {}

    job_id = str(safe_job.get("job_id") or "job_unknown").strip()
    session_id = str(
        ctx_dict.get("session_id")
        or safe_job.get("session_id")
        or f"ses_{job_id}"
    ).strip()
    site_id = str(
        ctx_dict.get("site_id")
        or safe_job.get("site_id")
        or "demo.agendetect.com"
    ).strip()
    trigger_reason = str(
        ctx_dict.get("trigger_reason")
        or safe_job.get("trigger_reason")
        or "cloud_ambiguous_queue"
    ).strip()

    raw_score = (
        ctx_dict.get("edge_risk_score")
        if ctx_dict.get("edge_risk_score") is not None
        else (
            ctx_dict.get("risk_score")
            if ctx_dict.get("risk_score") is not None
            else safe_job.get("risk_score")
        )
    )
    risk_score = _to_float(raw_score, 0.55)
    if risk_score is None:
        risk_score = 0.55

    ip = str(ctx_dict.get("ip") or safe_job.get("ip") or "").strip()
    asn_number = str(
        ctx_dict.get("asn") or ctx_dict.get("asn_number") or ""
    ).strip()
    asn_org = str(ctx_dict.get("asn_org") or "").strip()
    asn_is_hosting = _to_bool(
        ctx_dict.get("is_hosting")
        if "is_hosting" in ctx_dict
        else ctx_dict.get("asn_is_hosting")
    )
    if asn_is_hosting is None and (asn_number or asn_org):
        asn_is_hosting = _infer_is_hosting(asn_number, asn_org)

    ja4_hash = str(
        ctx_dict.get("ja4") or ctx_dict.get("ja4_hash") or safe_job.get("ja4") or ""
    ).strip()
    ja4_shared_other_ips = _normalize_shared_count(
        ctx_dict, "ja4_shared_other_ips", "shared_ja4_ips"
    )
    ja4_shared_other_sessions = _normalize_shared_count(
        ctx_dict, "ja4_shared_other_sessions", "shared_ja4_sessions"
    )

    device_fp = str(
        ctx_dict.get("device_fp") or safe_job.get("device_fp") or ""
    ).strip()
    device_webgl_renderer = str(
        ctx_dict.get("webgl_renderer")
        or ctx_dict.get("device_webgl_renderer")
        or ""
    ).strip()
    device_software_gl = _to_bool(
        ctx_dict.get("software_gl")
        if "software_gl" in ctx_dict
        else ctx_dict.get("device_software_gl")
    )
    device_shared_other_ips = _normalize_shared_count(
        ctx_dict, "device_shared_other_ips", "shared_device_ips"
    )
    device_shared_other_sessions = _normalize_shared_count(
        ctx_dict, "device_shared_other_sessions", "shared_device_sessions"
    )

    ua = str(ctx_dict.get("ua") or ctx_dict.get("user_agent") or "").strip()
    pointer_entropy = _to_float(ctx_dict.get("pointer_entropy"))
    scroll_entropy = _to_float(ctx_dict.get("scroll_entropy"))
    webdriver = _to_bool(ctx_dict.get("webdriver"))

    # Agent self-identification fields (flat or nested)
    agent_claim = ctx_dict.get("agent_identity") or ctx_dict.get("self_id")
    claim_dict = agent_claim if isinstance(agent_claim, dict) else {}
    agent_id = str(
        ctx_dict.get("agent_id") or claim_dict.get("agent_id") or ""
    ).strip()
    agent_operator = str(
        ctx_dict.get("agent_operator") or claim_dict.get("operator") or ""
    ).strip()
    agent_name = str(
        ctx_dict.get("agent_name") or claim_dict.get("agent_name") or ""
    ).strip()
    agent_purpose = str(
        ctx_dict.get("agent_purpose") or claim_dict.get("purpose") or ""
    ).strip()
    raw_max_rps = (
        ctx_dict.get("agent_max_rps")
        if ctx_dict.get("agent_max_rps") is not None
        else claim_dict.get("max_rps")
    )
    parsed_max_rps = _to_int(raw_max_rps, 0)
    agent_max_rps = parsed_max_rps if parsed_max_rps > 0 else None
    agent_verified = bool(
        _to_bool(
            ctx_dict.get("agent_verified")
            if "agent_verified" in ctx_dict
            else claim_dict.get("verified"),
            False,
        )
    )

    # Edge reasons & neighbor verdicts
    edge_reasons: list[str] = []
    raw_reasons = ctx_dict.get("edge_reasons") or ctx_dict.get("reasons")
    if isinstance(raw_reasons, list):
        edge_reasons = [str(r) for r in raw_reasons if r is not None and str(r).strip()]
    elif isinstance(raw_reasons, str) and raw_reasons.strip():
        try:
            decoded = json.loads(raw_reasons)
            if isinstance(decoded, list):
                edge_reasons = [str(r) for r in decoded if r is not None]
        except json.JSONDecodeError:
            edge_reasons = [raw_reasons.strip()]

    raw_neighbors = ctx_dict.get("neighbor_verdicts")
    neighbor_verdicts = (
        [nv for nv in raw_neighbors if isinstance(nv, dict)]
        if isinstance(raw_neighbors, list)
        else []
    )

    # Traversal hit sequence
    raw_hits = (
        ctx_dict.get("hits")
        if isinstance(ctx_dict.get("hits"), list)
        else (
            ctx_dict.get("sequence")
            if isinstance(ctx_dict.get("sequence"), list)
            else []
        )
    )
    parsed_hits: list[TraversalHit] = []
    synthetic_ts_ms = 1_798_100_000_000
    for item in raw_hits:
        if not isinstance(item, dict):
            continue
        path = str(item.get("path") or "/").strip() or "/"
        method = str(item.get("method") or "GET").strip().upper() or "GET"
        status = _to_int(item.get("status"), 200)
        latency_us = _to_int(
            item.get("latency_us")
            if item.get("latency_us") is not None
            else item.get("latency"),
            0,
        )
        raw_ts = (
            item.get("ts_ms") if item.get("ts_ms") is not None else item.get("ts")
        )
        ts_ms = _normalize_ts_ms(raw_ts) if raw_ts is not None else 0
        if ts_ms <= 0:
            delta_ms = max(0, _to_int(item.get("delta_ms"), 0))
            synthetic_ts_ms += delta_ms
            ts_ms = synthetic_ts_ms
        else:
            synthetic_ts_ms = max(synthetic_ts_ms, ts_ms)

        is_trap = bool(_to_bool(item.get("is_trap"), False)) or path.startswith(
            "/_ag/trap"
        )
        parsed_hits.append(
            TraversalHit(
                path=path,
                method=method,
                status=status,
                ts_ms=ts_ms,
                latency_us=latency_us,
                is_trap=is_trap,
            )
        )

    traversal = compute_traversal_stats(parsed_hits)
    request_count = max(
        _to_int(ctx_dict.get("request_count"), 0),
        traversal.sampled_hits,
    )

    if "has_telemetry" in ctx_dict or "has_js_telemetry" in ctx_dict:
        has_telemetry = bool(
            _to_bool(
                ctx_dict.get("has_telemetry")
                if "has_telemetry" in ctx_dict
                else ctx_dict.get("has_js_telemetry"),
                False,
            )
        )
    else:
        has_telemetry = bool(
            pointer_entropy is not None
            or scroll_entropy is not None
            or webdriver is not None
        )

    return SessionAdjudicationContext(
        session_id=session_id,
        site_id=site_id,
        trigger_reason=trigger_reason,
        trigger_risk_score=risk_score,
        ua=ua,
        risk_score=risk_score,
        current_classification=str(
            ctx_dict.get("classification")
            or ctx_dict.get("current_classification")
            or "unverified_agent"
        ),
        pointer_entropy=pointer_entropy,
        scroll_entropy=scroll_entropy,
        webdriver=webdriver,
        request_count=request_count,
        has_telemetry=has_telemetry,
        ip=ip,
        ip_risk_score=_to_float(ctx_dict.get("ip_risk_score")),
        ip_other_sessions=max(0, _to_int(ctx_dict.get("ip_other_sessions"), 0)),
        asn_number=asn_number,
        asn_org=asn_org,
        asn_is_hosting=asn_is_hosting,
        ja4_hash=ja4_hash,
        ja4_risk_score=_to_float(ctx_dict.get("ja4_risk_score")),
        ja4_shared_other_ips=ja4_shared_other_ips,
        ja4_shared_other_sessions=ja4_shared_other_sessions,
        device_fp=device_fp,
        device_webgl_renderer=device_webgl_renderer,
        device_software_gl=device_software_gl,
        device_risk_score=_to_float(ctx_dict.get("device_risk_score")),
        device_shared_other_ips=device_shared_other_ips,
        device_shared_other_sessions=device_shared_other_sessions,
        agent_id=agent_id,
        agent_operator=agent_operator,
        agent_name=agent_name,
        agent_purpose=agent_purpose,
        agent_max_rps=agent_max_rps,
        agent_verified=agent_verified,
        cluster_id=str(ctx_dict.get("cluster_id") or "").strip(),
        neighbor_verdicts=neighbor_verdicts,
        edge_reasons=edge_reasons,
        traversal=traversal,
        data_sources=["cloud_worker_queue"],
    )


class OutboundGPUWorker:
    """Outbound-only Tier 3 GPU worker polling cloud /api/worker/jobs and posting /api/worker/verdicts."""

    def __init__(
        self,
        cloud_api_url: str | list[str] | None = None,
        worker_shared_secret: str | None = None,
        worker_id: str | None = None,
        worker_gpu_name: str | None = None,
        poll_interval_sec: float | None = None,
        auto_simulate: str | None = None,
        cloud_timeout_sec: float | None = None,
        max_backoff_sec: float = DEFAULT_MAX_BACKOFF_SEC,
        provider: AdjudicatorProvider | None = None,
        cloud_client: httpx.Client | None = None,
    ) -> None:
        raw_urls = (
            cloud_api_url
            if cloud_api_url is not None
            else _clean_env("CLOUD_API_URL", DEFAULT_CLOUD_API_URL)
        )
        self.cloud_api_urls = parse_cloud_api_urls(raw_urls)
        self.worker_shared_secret = (
            worker_shared_secret.strip()
            if worker_shared_secret is not None
            else _clean_env("WORKER_SHARED_SECRET", DEFAULT_WORKER_SHARED_SECRET)
        )
        self.worker_id = (
            worker_id.strip()
            if worker_id is not None
            else _clean_env("WORKER_ID", DEFAULT_WORKER_ID)
        )
        self.worker_gpu_name = (
            worker_gpu_name.strip()
            if worker_gpu_name is not None
            else _clean_env("WORKER_GPU_NAME", DEFAULT_WORKER_GPU_NAME)
        )
        self.poll_interval_sec = float(
            poll_interval_sec
            if poll_interval_sec is not None
            else _clean_env("POLL_INTERVAL_SEC", str(DEFAULT_POLL_INTERVAL_SEC))
        )
        self.auto_simulate = (
            str(auto_simulate).strip()
            if auto_simulate is not None
            else _clean_env("AUTO_SIMULATE", DEFAULT_AUTO_SIMULATE)
        )
        self.cloud_timeout_sec = float(
            cloud_timeout_sec
            if cloud_timeout_sec is not None
            else _clean_env("CLOUD_TIMEOUT_SEC", str(DEFAULT_CLOUD_TIMEOUT_SEC))
        )
        self.max_backoff_sec = float(max_backoff_sec)

        llm_timeout = float(
            _clean_env("LLM_TIMEOUT_SEC", str(DEFAULT_LLM_TIMEOUT_SEC))
        )
        self.provider = provider or AdjudicatorProvider(timeout_sec=llm_timeout)
        self._owns_provider = provider is None

        self._cloud_client = cloud_client or httpx.Client(
            timeout=self.cloud_timeout_sec,
            follow_redirects=True,
        )
        self._owns_cloud_client = cloud_client is None

        self._stop_event = threading.Event()
        self._consecutive_failures = 0
        self._last_ollama_refresh_ts = time.monotonic()
        self._logged_ollama_connected = False

        self._log_initial_provider_status()

    def _log_initial_provider_status(self) -> None:
        if self.provider.provider == "ollama":
            resolved = self.provider._resolved_ollama_model
            if resolved:
                self._logged_ollama_connected = True
                logger.info(
                    "[outbound-worker] Connected to Ollama model=%s url=%s gpu=%s",
                    resolved,
                    self.provider.ollama_base_url,
                    self.worker_gpu_name,
                )
            else:
                logger.warning(
                    "[outbound-worker] Ollama unreachable at %s (preferred=%s, fallback=%s); Bayesian fallback armed",
                    self.provider.ollama_base_url,
                    self.provider.ollama_preferred_model,
                    self.provider.ollama_fallback_model,
                )
        else:
            logger.info(
                "[outbound-worker] Initialized LLM provider=%s active_model=%s",
                self.provider.provider,
                self.active_model_label(),
            )

    def _maybe_refresh_ollama(self) -> None:
        if self.provider.provider != "ollama":
            return
        if self.provider._resolved_ollama_model is not None:
            if not self._logged_ollama_connected:
                self._logged_ollama_connected = True
                logger.info(
                    "[outbound-worker] Connected to Ollama model=%s url=%s gpu=%s",
                    self.provider._resolved_ollama_model,
                    self.provider.ollama_base_url,
                    self.worker_gpu_name,
                )
            return

        now = time.monotonic()
        if (now - self._last_ollama_refresh_ts) < 30.0:
            return
        self._last_ollama_refresh_ts = now
        chosen = self.provider.refresh_ollama_model()
        if chosen:
            self._logged_ollama_connected = True
            logger.info(
                "[outbound-worker] Connected to Ollama model=%s url=%s gpu=%s",
                chosen,
                self.provider.ollama_base_url,
                self.worker_gpu_name,
            )

    def active_model_label(self) -> str:
        """Return active '<provider>/<model>' string for X-Worker-Model telemetry."""
        prov = self.provider.provider
        if prov == "ollama":
            model = (
                self.provider._resolved_ollama_model
                or self.provider.ollama_preferred_model
            )
            return format_worker_model_name("ollama", model)
        if prov == "openai":
            return format_worker_model_name("openai", self.provider.openai_model)
        if prov == "anthropic":
            return format_worker_model_name(
                "anthropic", self.provider.anthropic_model
            )
        if prov == "gemini":
            return format_worker_model_name("gemini", self.provider.gemini_model)
        return format_worker_model_name(
            "bayesian_fallback", "bayesian-heuristic-v1"
        )

    def _build_poll_headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.worker_shared_secret}",
            "X-Worker-Id": self.worker_id,
            "X-Worker-GPU": self.worker_gpu_name,
            "X-Worker-Model": self.active_model_label(),
            "Accept": "application/json",
        }

    def _build_verdict_headers(self) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {self.worker_shared_secret}",
            "Content-Type": "application/json",
            "X-Worker-Id": self.worker_id,
        }

    def fetch_jobs(self) -> tuple[str, list[dict[str, Any]]]:
        """Poll configured CLOUD_API_URL endpoints in priority order."""
        last_exc: Exception | None = None
        headers = self._build_poll_headers()
        params = {"auto_simulate": self.auto_simulate}

        for idx, base_url in enumerate(self.cloud_api_urls):
            endpoint = f"{base_url}/api/worker/jobs"
            try:
                resp = self._cloud_client.get(
                    endpoint,
                    params=params,
                    headers=headers,
                    timeout=self.cloud_timeout_sec,
                )
                resp.raise_for_status()
                body = resp.json()
                if not isinstance(body, dict) or body.get("ok") is False:
                    raise RuntimeError(
                        f"Unexpected response body from {endpoint}: {str(body)[:180]}"
                    )
                raw_jobs = body.get("jobs")
                if not isinstance(raw_jobs, list):
                    raise RuntimeError(
                        f"Missing 'jobs' list in response from {endpoint}"
                    )
                jobs = [j for j in raw_jobs if isinstance(j, dict)]
                return base_url, jobs
            except Exception as exc:
                last_exc = exc
                if idx + 1 < len(self.cloud_api_urls):
                    logger.warning(
                        "[outbound-worker] Primary cloud endpoint %s failed (%s); failing over to %s",
                        base_url,
                        exc,
                        self.cloud_api_urls[idx + 1],
                    )

        if isinstance(last_exc, httpx.HTTPStatusError) and last_exc.response.status_code in (403, 404, 405) and resolve_aws_creds() is not None:
            jobs = poll_s3_jobs(
                self._cloud_client,
                self.worker_id,
                self.worker_gpu_name,
                self.active_model_label(),
                self.auto_simulate,
            )
            return "s3://direct", jobs

        assert last_exc is not None
        raise last_exc

    def adjudicate_job(
        self, job: dict[str, Any]
    ) -> tuple[AdjudicationVerdict, dict[str, Any]]:
        """Adjudicate a single cloud job and build the POST /api/worker/verdicts payload."""
        ctx = adapt_job_to_context(job)
        job_id = str(
            job.get("job_id") or f"job_{ctx.session_id}_{int(time.time() * 1000)}"
        ).strip()

        verdict, meta = self.provider.adjudicate(ctx)
        model_label = format_worker_model_name(meta.provider, meta.model)

        logger.info(
            "[outbound-worker] Adjudicated session=%s -> class=%s conf=%.2f in %dms (action=%s model=%s job=%s)",
            ctx.session_id,
            verdict.classification,
            verdict.confidence,
            meta.latency_ms,
            verdict.recommended_action,
            model_label,
            job_id,
        )

        payload: dict[str, Any] = {
            "job_id": job_id,
            "session_id": ctx.session_id,
            "worker_id": self.worker_id,
            "gpu_name": self.worker_gpu_name,
            "model": model_label,
            "latency_ms": meta.latency_ms,
            "verdict": verdict.model_dump(),
        }
        return verdict, payload

    def submit_verdict(
        self, preferred_base_url: str, verdict_payload: dict[str, Any]
    ) -> dict[str, Any]:
        """POST adjudicated verdict back to cloud API with transient retry & URL failover."""
        if preferred_base_url == "s3://direct":
            return submit_s3_verdict(self._cloud_client, verdict_payload)

        ordered_urls = [preferred_base_url] + [
            u for u in self.cloud_api_urls if u != preferred_base_url
        ]
        headers = self._build_verdict_headers()
        last_exc: Exception | None = None

        for base_url in ordered_urls:
            endpoint = f"{base_url}/api/worker/verdicts"
            for attempt in range(2):
                try:
                    resp = self._cloud_client.post(
                        endpoint,
                        headers=headers,
                        json=verdict_payload,
                        timeout=self.cloud_timeout_sec,
                    )
                    resp.raise_for_status()
                    try:
                        parsed = resp.json()
                        return parsed if isinstance(parsed, dict) else {"ok": True}
                    except ValueError:
                        return {"ok": True}
                except Exception as exc:
                    last_exc = exc
                    if attempt == 0 and not self._stop_event.is_set():
                        time.sleep(0.25)

        if isinstance(last_exc, httpx.HTTPStatusError) and last_exc.response.status_code in (403, 404, 405) and resolve_aws_creds() is not None:
            jobs = poll_s3_jobs(
                self._cloud_client,
                self.worker_id,
                self.worker_gpu_name,
                self.active_model_label(),
                self.auto_simulate,
            )
            return "s3://direct", jobs

        assert last_exc is not None
        raise last_exc

    def run_once(self) -> list[dict[str, Any]]:
        """Execute one full poll -> GPU adjudicate -> verdict POST cycle."""
        self._maybe_refresh_ollama()
        base_url, jobs = self.fetch_jobs()
        submitted: list[dict[str, Any]] = []

        for job in jobs:
            if self._stop_event.is_set():
                break
            _verdict, payload = self.adjudicate_job(job)
            self.submit_verdict(base_url, payload)
            submitted.append(payload)

        return submitted

    def stop(self) -> None:
        self._stop_event.set()

    def close(self) -> None:
        self.stop()
        if self._owns_cloud_client:
            try:
                self._cloud_client.close()
            except Exception:
                pass
        if self._owns_provider:
            self.provider.close()

    def run_forever(self) -> None:
        logger.info(
            "[outbound-worker] Starting outbound-only GPU worker id=%s gpu='%s' cloud_urls=%s poll=%.1fs auto_simulate=%s model=%s",
            self.worker_id,
            self.worker_gpu_name,
            ",".join(self.cloud_api_urls),
            self.poll_interval_sec,
            self.auto_simulate,
            self.active_model_label(),
        )
        while not self._stop_event.is_set():
            try:
                self.run_once()
                self._consecutive_failures = 0
                self._stop_event.wait(self.poll_interval_sec)
            except Exception as exc:
                self._consecutive_failures += 1
                backoff = compute_backoff_sec(
                    self.poll_interval_sec,
                    self._consecutive_failures,
                    self.max_backoff_sec,
                )
                logger.warning(
                    "[outbound-worker] Transient cloud/worker error (failures=%d, backoff=%.1fs): %s",
                    self._consecutive_failures,
                    backoff,
                    exc,
                )
                self._stop_event.wait(backoff)

        logger.info("[outbound-worker] Outbound GPU worker stopped cleanly.")


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="AgenDetect Outbound-Only RTX 3080 GPU Adjudicator Worker"
    )
    parser.add_argument(
        "--once",
        action="store_true",
        help="Run a single poll-adjudicate-submit cycle and exit (for verification).",
    )
    parser.add_argument(
        "--cloud-url",
        default=None,
        help="Override CLOUD_API_URL (single or comma-separated HTTPS URLs).",
    )
    parser.add_argument(
        "--poll-interval",
        type=float,
        default=None,
        help="Override POLL_INTERVAL_SEC between cloud queue polls.",
    )
    parser.add_argument(
        "--auto-simulate",
        default=None,
        help="Override AUTO_SIMULATE query flag ('1' or '0').",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    logging.basicConfig(
        level=os.getenv("LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
    )
    args = build_arg_parser().parse_args(argv)

    worker = OutboundGPUWorker(
        cloud_api_url=args.cloud_url,
        poll_interval_sec=args.poll_interval,
        auto_simulate=args.auto_simulate,
    )

    if threading.current_thread() is threading.main_thread():
        def _handle_signal(signum: int, _frame: Any) -> None:
            logger.info("[outbound-worker] Received signal %d, shutting down...", signum)
            worker.stop()

        signal.signal(signal.SIGINT, _handle_signal)
        signal.signal(signal.SIGTERM, _handle_signal)

    try:
        if args.once:
            submitted = worker.run_once()
            logger.info(
                "[outbound-worker] Completed --once verification cycle (verdicts_submitted=%d)",
                len(submitted),
            )
            return 0
        worker.run_forever()
        return 0
    except Exception as exc:
        logger.error("[outbound-worker] Fatal error in --once cycle: %s", exc)
        return 1
    finally:
        worker.close()


if __name__ == "__main__":
    raise SystemExit(main())
