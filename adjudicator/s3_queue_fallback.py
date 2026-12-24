"""Zero-dependency AWS SigV4 S3 direct queue fallback for outbound_worker.py.

Allows 192.168.0.192's outbound RTX 3080 worker to exchange jobs & verdicts directly
with s3://disordr/agendetect-state/ over outbound HTTPS (port 443) even before a Git
repository is linked to AWS Amplify to activate dynamic Lambda SSR routes.
"""

from __future__ import annotations

import configparser
import datetime as dt
import hashlib
import hmac
import json
import os
from pathlib import Path
import random
import secrets
import time
from typing import Any

import httpx


def resolve_aws_creds() -> tuple[str, str, str, str, str] | None:
    """Return (access_key, secret_key, region, bucket, prefix) or None."""
    ak = (os.getenv("AG_AWS_ACCESS_KEY_ID") or os.getenv("AWS_ACCESS_KEY_ID") or "").strip()
    sk = (os.getenv("AG_AWS_SECRET_ACCESS_KEY") or os.getenv("AWS_SECRET_ACCESS_KEY") or "").strip()
    region = (os.getenv("AG_AWS_REGION") or os.getenv("AWS_REGION") or "us-east-1").strip()
    bucket = (os.getenv("AG_S3_BUCKET") or "disordr").strip()
    prefix = (os.getenv("AG_S3_PREFIX") or "agendetect-state").strip().strip("/")

    if not (ak and sk):
        cred_file = Path(os.getenv("AWS_SHARED_CREDENTIALS_FILE") or (Path.home() / ".aws" / "credentials"))
        if cred_file.is_file():
            cp = configparser.ConfigParser()
            cp.read(cred_file, encoding="utf-8")
            prof = os.getenv("AWS_PROFILE", "default")
            if cp.has_section(prof):
                ak = cp.get(prof, "aws_access_key_id", fallback="").strip()
                sk = cp.get(prof, "aws_secret_access_key", fallback="").strip()

    if not (ak and sk and bucket):
        return None
    return ak, sk, region, bucket, prefix


def _sign(key: bytes, msg: str) -> bytes:
    return hmac.new(key, msg.encode("utf-8"), hashlib.sha256).digest()


def _sigv4_headers(
    method: str,
    bucket: str,
    region: str,
    object_key: str,
    payload: bytes,
    ak: str,
    sk: str,
    content_type: str = "",
) -> tuple[str, dict[str, str]]:
    host = f"{bucket}.s3.{region}.amazonaws.com"
    uri = "/" + object_key.lstrip("/")
    now = dt.datetime.now(dt.timezone.utc)
    amz_date = now.strftime("%Y%m%dT%H%M%SZ")
    datestamp = now.strftime("%Y%m%d")
    payload_hash = hashlib.sha256(payload).hexdigest()

    hdrs: dict[str, str] = {
        "host": host,
        "x-amz-content-sha256": payload_hash,
        "x-amz-date": amz_date,
    }
    if content_type:
        hdrs["content-type"] = content_type

    signed_keys = sorted(hdrs.keys())
    canonical_headers = "".join(f"{k}:{hdrs[k]}\n" for k in signed_keys)
    signed_headers = ";".join(signed_keys)
    canonical_request = f"{method}\n{uri}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}"

    scope = f"{datestamp}/{region}/s3/aws4_request"
    string_to_sign = (
        f"AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n"
        f"{hashlib.sha256(canonical_request.encode('utf-8')).hexdigest()}"
    )
    k_date = _sign(("AWS4" + sk).encode("utf-8"), datestamp)
    k_region = _sign(k_date, region)
    k_service = _sign(k_region, "s3")
    k_signing = _sign(k_service, "aws4_request")
    signature = hmac.new(k_signing, string_to_sign.encode("utf-8"), hashlib.sha256).hexdigest()

    out_headers = {
        "x-amz-content-sha256": payload_hash,
        "x-amz-date": amz_date,
        "Authorization": f"AWS4-HMAC-SHA256 Credential={ak}/{scope}, SignedHeaders={signed_headers}, Signature={signature}",
    }
    if content_type:
        out_headers["Content-Type"] = content_type
    return f"https://{host}{uri}", out_headers


def s3_get_json(client: httpx.Client, key: str) -> dict[str, Any] | None:
    creds = resolve_aws_creds()
    if not creds:
        return None
    ak, sk, region, bucket, prefix = creds
    url, headers = _sigv4_headers("GET", bucket, region, f"{prefix}/{key}", b"", ak, sk)
    resp = client.get(url, headers=headers)
    if resp.status_code == 404:
        return None
    resp.raise_for_status()
    return resp.json()


def s3_put_json(client: httpx.Client, key: str, data: dict[str, Any]) -> None:
    creds = resolve_aws_creds()
    if not creds:
        raise RuntimeError("AWS credentials not available for S3 direct queue fallback")
    ak, sk, region, bucket, prefix = creds
    raw = json.dumps(data, separators=(",", ":")).encode("utf-8")
    url, headers = _sigv4_headers("PUT", bucket, region, f"{prefix}/{key}", raw, ak, sk, "application/json")
    resp = client.put(url, content=raw, headers=headers)
    resp.raise_for_status()


def poll_s3_jobs(
    client: httpx.Client,
    worker_id: str,
    gpu_name: str,
    model_label: str,
    auto_simulate: str,
) -> list[dict[str, Any]]:
    """Update heartbeat and lease/synthesize up to 2 jobs directly from S3 state.json."""
    now_ms = int(time.time() * 1000)
    s3_put_json(
        client,
        "worker-heartbeat.json",
        {
            "online": True,
            "worker_id": worker_id,
            "gpu_name": gpu_name,
            "ollama_model": model_label,
            "last_poll_ms": now_ms,
        },
    )
    state = s3_get_json(client, "state.json") or {}
    pending: list[dict[str, Any]] = state.get("pending_gpu_jobs") or []

    for j in pending:
        if j.get("status") == "leased" and int(j.get("lease_expires_ms") or 0) < now_ms:
            j["status"] = "pending"

    avail = [j for j in pending if j.get("status", "pending") == "pending"]
    last_sim = int(state.get("last_auto_sim_ms") or 0)
    if not avail and auto_simulate == "1" and (now_ms - last_sim) > 30000:
        sid = f"ses_rtx_{secrets.token_hex(5)}"
        jid = f"job_{sid}_{now_ms}"
        score = round(random.uniform(0.53, 0.69), 2)
        synth = {
            "job_id": jid,
            "session_id": sid,
            "site_id": "demo.agendetect.com",
            "risk_score": score,
            "status": "pending",
            "created_at": now_ms,
            "context": {
                "session_id": sid,
                "site_id": "demo.agendetect.com",
                "ip": f"45.76.{random.randint(10, 240)}.{random.randint(2, 250)}",
                "asn": "AS20473",
                "asn_org": "Vultr Holdings LLC",
                "is_hosting": True,
                "ja4": "ja4_h2_t13_9a4c1e2b",
                "shared_ja4_ips": 3,
                "shared_ja4_sessions": 4,
                "ua": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36",
                "edge_risk_score": score,
                "pointer_entropy": 0.14,
                "webdriver": False,
                "request_count": 5,
                "hits": [
                    {"path": "/catalog", "ts": now_ms - 1280, "status": 200, "method": "GET"},
                    {"path": "/catalog?page=1", "ts": now_ms - 960, "status": 200, "method": "GET"},
                    {"path": "/catalog?page=2", "ts": now_ms - 640, "status": 200, "method": "GET"},
                    {"path": "/pricing-feed", "ts": now_ms - 320, "status": 200, "method": "GET"},
                    {"path": "/articles/rfc-9421-self-identifying-agents", "ts": now_ms, "status": 200, "method": "GET"},
                ],
            },
        }
        pending.append(synth)
        avail = [synth]
        state["last_auto_sim_ms"] = now_ms

    leased = avail[:2]
    if leased:
        for j in leased:
            j["status"] = "leased"
            j["lease_expires_ms"] = now_ms + 45000
        state["pending_gpu_jobs"] = pending[-25:]
        s3_put_json(client, "state.json", state)
    return leased


def submit_s3_verdict(client: httpx.Client, payload: dict[str, Any]) -> dict[str, Any]:
    """Persist RTX 3080 verdict directly into s3://disordr/agendetect-state/state.json."""
    state = s3_get_json(client, "state.json") or {}
    now_ms = int(time.time() * 1000)
    job_id = payload.get("job_id")
    verdict = payload.get("verdict") or {}

    state["pending_gpu_jobs"] = [
        j for j in (state.get("pending_gpu_jobs") or []) if j.get("job_id") != job_id
    ]
    totals = state.setdefault("totals", {})
    totals["tier3_adjudications"] = int(totals.get("tier3_adjudications") or 0) + 1

    rec = {
        "session_id": payload.get("session_id"),
        "classification": verdict.get("classification"),
        "confidence": verdict.get("confidence"),
        "reasoning": verdict.get("reasoning"),
        "rule_hint": verdict.get("rule_hint"),
        "recommended_action": verdict.get("recommended_action"),
        "source": "llm",
        "model": payload.get("model"),
        "worker_id": payload.get("worker_id"),
        "gpu_name": payload.get("gpu_name"),
        "latency_ms": payload.get("latency_ms"),
        "ts_ms": now_ms,
    }
    recent = state.get("recent_verdicts") or []
    state["recent_verdicts"] = [rec] + recent[:99]
    s3_put_json(client, "state.json", state)
    return {"ok": True, "mode": "s3_direct", "session_id": rec["session_id"]}
