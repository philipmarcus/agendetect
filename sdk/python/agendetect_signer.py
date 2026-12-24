#!/usr/bin/env python3
"""
AgenDetect Official Python Reference Signer & Verifier (Python 3.8+)

Implements CONTRACTS.md Section 2 Self-Identification Protocol (RFC 9421 / Ed25519):
  1. `Agent-Identity`: Base64URL-encoded (no `=`) UTF-8 JSON object:
     { agent_id, operator, agent_name, purpose, max_rps, ts, nonce }
  2. `Agent-Signature`: Base64URL-encoded (no `=`) 64-byte Ed25519 signature over:
     f"{UPPERCASE_HTTP_METHOD}\\n{REQUEST_PATH_WITH_QUERY}\\n{RAW_AGENT_IDENTITY_HEADER}"

Uses `cryptography` C-extension fast-path when available, with a built-in zero-dependency
RFC 8032 pure-Python Ed25519 implementation (`hashlib.sha512`) so it works out of the box
in any standard Python 3.8+ runtime.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import secrets
import sys
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union
from urllib.parse import urlsplit

try:
    from cryptography.hazmat.primitives.asymmetric.ed25519 import (  # type: ignore
        Ed25519PrivateKey,
        Ed25519PublicKey,
    )
    from cryptography.hazmat.primitives.serialization import (  # type: ignore
        Encoding,
        PublicFormat,
    )

    _HAS_CRYPTOGRAPHY = True
except Exception:
    _HAS_CRYPTOGRAPHY = False


# ============================================================================
# Pure-Python RFC 8032 Ed25519 Reference Implementation (Zero Dependencies)
# ============================================================================
_P = 2**255 - 19
_L = 2**252 + 27742317777372353535851937790883648493
_D = (-121665 * pow(121666, _P - 2, _P)) % _P
_I = pow(2, (_P - 1) // 4, _P)


def _xrecover(y: int) -> int:
    xx = (y * y - 1) * pow(_D * y * y + 1, _P - 2, _P) % _P
    x = pow(xx, (_P + 3) // 8, _P)
    if (x * x - xx) % _P != 0:
        x = (x * _I) % _P
    if x % 2 != 0:
        x = _P - x
    return x


_BY = 4 * pow(5, _P - 2, _P) % _P
_BX = _xrecover(_BY)
_B = (_BX % _P, _BY % _P, 1, (_BX * _BY) % _P)


def _point_add(P: Tuple[int, int, int, int], Q: Tuple[int, int, int, int]) -> Tuple[int, int, int, int]:
    x1, y1, z1, t1 = P
    x2, y2, z2, t2 = Q
    a = ((y1 - x1) * (y2 - x2)) % _P
    b = ((y1 + x1) * (y2 + x2)) % _P
    c = (t1 * 2 * _D * t2) % _P
    d = (z1 * 2 * z2) % _P
    e = (b - a) % _P
    f = (d - c) % _P
    g = (d + c) % _P
    h = (b + a) % _P
    return ((e * f) % _P, (g * h) % _P, (f * g) % _P, (e * h) % _P)


def _point_mul(s: int, P: Tuple[int, int, int, int]) -> Tuple[int, int, int, int]:
    Q = (0, 1, 1, 0)
    cur = P
    while s > 0:
        if s & 1:
            Q = _point_add(Q, cur)
        cur = _point_add(cur, cur)
        s >>= 1
    return Q


def _point_equal(P: Tuple[int, int, int, int], Q: Tuple[int, int, int, int]) -> bool:
    x1, y1, z1, _ = P
    x2, y2, z2, _ = Q
    if (x1 * z2 - x2 * z1) % _P != 0:
        return False
    if (y1 * z2 - y2 * z1) % _P != 0:
        return False
    return True


def _point_compress(P: Tuple[int, int, int, int]) -> bytes:
    x, y, z, _ = P
    zi = pow(z, _P - 2, _P)
    x = (x * zi) % _P
    y = (y * zi) % _P
    out = bytearray(y.to_bytes(32, "little"))
    out[31] |= (x & 1) << 7
    return bytes(out)


def _point_decompress(data: bytes) -> Optional[Tuple[int, int, int, int]]:
    if len(data) != 32:
        return None
    y = int.from_bytes(data, "little")
    sign = (y >> 255) & 1
    y &= (1 << 255) - 1
    if y >= _P:
        return None
    xx = (y * y - 1) * pow(_D * y * y + 1, _P - 2, _P) % _P
    x = pow(xx, (_P + 3) // 8, _P)
    if (x * x - xx) % _P != 0:
        x = (x * _I) % _P
    if (x * x - xx) % _P != 0:
        return None
    if x == 0 and sign == 1:
        return None
    if (x & 1) != sign:
        x = _P - x
    return (x, y, 1, (x * y) % _P)


def _ed25519_pubkey_from_seed_pure(seed: bytes) -> bytes:
    h = hashlib.sha512(seed).digest()
    a = int.from_bytes(h[:32], "little")
    a &= (1 << 254) - 8
    a |= 1 << 254
    return _point_compress(_point_mul(a, _B))


def _ed25519_sign_pure(seed: bytes, msg: bytes) -> bytes:
    h = hashlib.sha512(seed).digest()
    a = int.from_bytes(h[:32], "little")
    a &= (1 << 254) - 8
    a |= 1 << 254
    prefix = h[32:]
    pub = _point_compress(_point_mul(a, _B))
    r = int.from_bytes(hashlib.sha512(prefix + msg).digest(), "little") % _L
    R = _point_compress(_point_mul(r, _B))
    k = int.from_bytes(hashlib.sha512(R + pub + msg).digest(), "little") % _L
    S = ((r + k * a) % _L).to_bytes(32, "little")
    return R + S


def _ed25519_verify_pure(pub: bytes, msg: bytes, sig: bytes) -> bool:
    if len(pub) != 32 or len(sig) != 64:
        return False
    A = _point_decompress(pub)
    R = _point_decompress(sig[:32])
    if A is None or R is None:
        return False
    s = int.from_bytes(sig[32:], "little")
    if s >= _L:
        return False
    k = int.from_bytes(hashlib.sha512(sig[:32] + pub + msg).digest(), "little") % _L
    sB = _point_mul(s, _B)
    R_plus_kA = _point_add(R, _point_mul(k, A))
    return _point_equal(sB, R_plus_kA)


# ============================================================================
# Base64URL & Canonical Helpers
# ============================================================================
def to_base64url(data: Union[bytes, str]) -> str:
    raw = data.encode("utf-8") if isinstance(data, str) else data
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def from_base64url(b64url: str) -> bytes:
    if not isinstance(b64url, str) or not b64url:
        raise ValueError("Invalid base64url string")
    pad = "=" * ((4 - len(b64url) % 4) % 4)
    return base64.urlsafe_b64decode(b64url + pad)


def normalize_path_with_query(path_or_url: Optional[str]) -> str:
    if not path_or_url:
        return "/"
    raw = path_or_url.strip()
    if raw.lower().startswith(("http://", "https://")):
        parts = urlsplit(raw)
        p = parts.path or "/"
        return f"{p}?{parts.query}" if parts.query else p
    return raw if raw.startswith("/") else f"/{raw}"


def build_canonical_signing_input(method: str, path_with_query: str, raw_agent_identity: str) -> str:
    upper_method = (method or "GET").strip().upper()
    norm_path = normalize_path_with_query(path_with_query)
    return f"{upper_method}\n{norm_path}\n{raw_agent_identity}"


def _parse_key_bytes(
    raw: Optional[Union[bytes, str]] = None,
    *,
    hex_val: Optional[str] = None,
    b64url_val: Optional[str] = None,
    label: str = "key",
) -> bytes:
    if isinstance(raw, bytes):
        if len(raw) != 32:
            raise ValueError(f"Ed25519 {label} must be 32 bytes, got {len(raw)}")
        return raw
    if isinstance(raw, str):
        t = raw.strip()
        if len(t) == 64 and all(c in "0123456789abcdefABCDEF" for c in t):
            return bytes.fromhex(t)
        b = from_base64url(t)
        if len(b) != 32:
            raise ValueError(f"Ed25519 {label} must decode to 32 bytes, got {len(b)}")
        return b
    if hex_val:
        b = bytes.fromhex(hex_val.strip())
        if len(b) != 32:
            raise ValueError(f"{label}_hex must decode to 32 bytes, got {len(b)}")
        return b
    if b64url_val:
        b = from_base64url(b64url_val.strip())
        if len(b) != 32:
            raise ValueError(f"{label}_b64url must decode to 32 bytes, got {len(b)}")
        return b
    raise ValueError(f"Missing Ed25519 {label}")


def derive_public_key_from_seed(
    seed: Optional[Union[bytes, str]] = None,
    *,
    private_seed_hex: Optional[str] = None,
    private_seed_b64url: Optional[str] = None,
) -> Dict[str, str]:
    seed_bytes = _parse_key_bytes(
        seed, hex_val=private_seed_hex, b64url_val=private_seed_b64url, label="private_seed"
    )
    if _HAS_CRYPTOGRAPHY:
        priv = Ed25519PrivateKey.from_private_bytes(seed_bytes)
        pub_bytes = priv.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)
    else:
        pub_bytes = _ed25519_pubkey_from_seed_pure(seed_bytes)
    return {
        "public_key_hex": pub_bytes.hex(),
        "public_key_b64url": to_base64url(pub_bytes),
    }


def generate_agent_keypair() -> Dict[str, str]:
    seed = secrets.token_bytes(32)
    pub = derive_public_key_from_seed(seed)
    return {
        "alg": "Ed25519",
        "public_key_hex": pub["public_key_hex"],
        "public_key_b64url": pub["public_key_b64url"],
        "private_seed_hex": seed.hex(),
        "private_seed_b64url": to_base64url(seed),
    }


def sign_agent_request(
    *,
    agent_id: str,
    operator: str = "Unknown Operator",
    agent_name: Optional[str] = None,
    purpose: str = "rag_grounding",
    max_rps: int = 10,
    method: str = "GET",
    path: Optional[str] = None,
    url: Optional[str] = None,
    private_seed: Optional[Union[bytes, str]] = None,
    private_seed_hex: Optional[str] = None,
    private_seed_b64url: Optional[str] = None,
    ts: Optional[int] = None,
    nonce: Optional[str] = None,
) -> Dict[str, Any]:
    if not agent_id:
        raise ValueError("sign_agent_request requires agent_id")

    seed_bytes = _parse_key_bytes(
        private_seed, hex_val=private_seed_hex, b64url_val=private_seed_b64url, label="private_seed"
    )
    now_ts = int(time.time()) if ts is None else int(ts)
    nonce_val = nonce or secrets.token_hex(4)

    identity_payload = {
        "agent_id": agent_id,
        "operator": operator,
        "agent_name": agent_name or agent_id,
        "purpose": purpose,
        "max_rps": int(max_rps),
        "ts": now_ts,
        "nonce": str(nonce_val),
    }

    # Compact UTF-8 JSON matching JSON.stringify (no spaces after separators)
    identity_json = json.dumps(identity_payload, separators=(",", ":"), ensure_ascii=False)
    raw_agent_identity = to_base64url(identity_json)

    target_path = normalize_path_with_query(url or path or "/")
    canonical_input = build_canonical_signing_input(method, target_path, raw_agent_identity)
    msg_bytes = canonical_input.encode("utf-8")

    if _HAS_CRYPTOGRAPHY:
        sig_bytes = Ed25519PrivateKey.from_private_bytes(seed_bytes).sign(msg_bytes)
    else:
        sig_bytes = _ed25519_sign_pure(seed_bytes, msg_bytes)

    raw_agent_signature = to_base64url(sig_bytes)
    signature_input = (
        f'ag1=("@method" "@request-target" "agent-identity");alg="ed25519";'
        f'keyid="{agent_id}";created={now_ts};nonce="{nonce_val}"'
    )

    return {
        "headers": {
            "Agent-Identity": raw_agent_identity,
            "Agent-Signature": raw_agent_signature,
            "Signature-Input": signature_input,
        },
        "identity": identity_payload,
        "canonicalInput": canonical_input,
    }


def _resolve_key_from_registry(registry: Any, agent_id: str) -> Optional[Dict[str, Any]]:
    if not registry:
        return None
    if isinstance(registry, list):
        for item in registry:
            if isinstance(item, dict) and item.get("agent_id") == agent_id:
                return item
        return None
    if isinstance(registry, dict):
        if isinstance(registry.get("keys"), list):
            for item in registry["keys"]:
                if isinstance(item, dict) and item.get("agent_id") == agent_id:
                    return item
        if agent_id in registry and isinstance(registry[agent_id], dict):
            return registry[agent_id]
    return None


def verify_agent_request(
    *,
    headers: Dict[str, Any],
    method: str = "GET",
    path: Optional[str] = None,
    url: Optional[str] = None,
    public_key: Optional[Union[bytes, str]] = None,
    public_key_hex: Optional[str] = None,
    public_key_b64url: Optional[str] = None,
    key_registry: Any = None,
    now_unix: Optional[int] = None,
    max_skew_sec: int = 300,
) -> Dict[str, Any]:
    lower_headers = {str(k).lower(): v for k, v in (headers or {}).items()}
    raw_identity = lower_headers.get("agent-identity")
    raw_signature = lower_headers.get("agent-signature")

    if not raw_identity or not raw_signature:
        return {"valid": False, "identity": None, "error": "missing_agent_headers"}

    if "=" in raw_identity or "=" in raw_signature:
        return {"valid": False, "identity": None, "error": "invalid_base64url_padding"}

    try:
        identity = json.loads(from_base64url(raw_identity).decode("utf-8"))
    except Exception:
        return {"valid": False, "identity": None, "error": "malformed_agent_identity"}

    if not isinstance(identity, dict) or not isinstance(identity.get("agent_id"), str) or not isinstance(
        identity.get("ts"), (int, float)
    ):
        return {"valid": False, "identity": identity, "error": "missing_required_identity_fields"}

    now_ts = int(time.time()) if now_unix is None else int(now_unix)
    if abs(now_ts - int(identity["ts"])) > max_skew_sec:
        return {"valid": False, "identity": identity, "error": "timestamp_outside_replay_window"}

    try:
        sig_bytes = from_base64url(raw_signature)
    except Exception:
        return {"valid": False, "identity": identity, "error": "malformed_agent_signature"}

    if len(sig_bytes) != 64:
        return {"valid": False, "identity": identity, "error": "invalid_signature_length"}

    resolved_hex = public_key_hex
    resolved_b64 = public_key_b64url
    if not (public_key or resolved_hex or resolved_b64):
        entry = _resolve_key_from_registry(key_registry, identity["agent_id"])
        if not entry:
            return {"valid": False, "identity": identity, "error": "unknown_agent_id"}
        resolved_hex = entry.get("public_key_hex")
        resolved_b64 = entry.get("public_key_b64url")

    try:
        pub_bytes = _parse_key_bytes(
            public_key, hex_val=resolved_hex, b64url_val=resolved_b64, label="public_key"
        )
    except Exception:
        return {"valid": False, "identity": identity, "error": "invalid_public_key"}

    target_path = normalize_path_with_query(url or path or "/")
    canonical_input = build_canonical_signing_input(method, target_path, raw_identity)
    msg_bytes = canonical_input.encode("utf-8")

    if _HAS_CRYPTOGRAPHY:
        try:
            Ed25519PublicKey.from_public_bytes(pub_bytes).verify(sig_bytes, msg_bytes)
            ok = True
        except Exception:
            ok = False
    else:
        ok = _ed25519_verify_pure(pub_bytes, msg_bytes, sig_bytes)

    if not ok:
        return {"valid": False, "identity": identity, "error": "signature_verification_failed"}

    return {"valid": True, "identity": identity, "error": None}


def _main() -> None:
    parser = argparse.ArgumentParser(description="AgenDetect Python Ed25519 Agent Signer & Verifier")
    parser.add_argument("--sign-json", help="JSON object of sign_agent_request kwargs")
    parser.add_argument("--verify-json", help="JSON object of verify_agent_request kwargs")
    parser.add_argument("--fixtures", help="Path to agent-keys.demo-fixtures.json")
    args = parser.parse_args()

    if args.sign_json:
        payload = json.loads(args.sign_json)
        res = sign_agent_request(
            agent_id=payload.get("agent_id") or payload.get("agentId"),
            operator=payload.get("operator", "Unknown Operator"),
            agent_name=payload.get("agent_name") or payload.get("agentName"),
            purpose=payload.get("purpose", "rag_grounding"),
            max_rps=payload.get("max_rps") or payload.get("maxRps") or 10,
            method=payload.get("method", "GET"),
            path=payload.get("path"),
            url=payload.get("url"),
            private_seed_hex=payload.get("private_seed_hex") or payload.get("privateSeedHex"),
            private_seed_b64url=payload.get("private_seed_b64url") or payload.get("privateSeedB64Url"),
            ts=payload.get("ts"),
            nonce=payload.get("nonce"),
        )
        print(json.dumps(res))
        return

    if args.verify_json:
        payload = json.loads(args.verify_json)
        res = verify_agent_request(
            headers=payload.get("headers") or {},
            method=payload.get("method", "GET"),
            path=payload.get("path"),
            url=payload.get("url"),
            public_key_hex=payload.get("public_key_hex") or payload.get("publicKeyHex"),
            public_key_b64url=payload.get("public_key_b64url") or payload.get("publicKeyB64Url"),
            key_registry=payload.get("key_registry") or payload.get("keyRegistry"),
            now_unix=payload.get("now_unix") or payload.get("nowUnix"),
            max_skew_sec=payload.get("max_skew_sec", 300),
        )
        print(json.dumps(res))
        sys.exit(0 if res["valid"] else 1)

    default_fixtures = Path(__file__).resolve().parents[2] / "shared" / "agent-keys.demo-fixtures.json"
    fixtures_path = Path(args.fixtures) if args.fixtures else default_fixtures
    if fixtures_path.exists():
        fixtures = json.loads(fixtures_path.read_text(encoding="utf-8"))
    else:
        fixtures = {
            "keys": [
                {
                    "agent_id": "ag_python_demo",
                    "operator": "AgenDetect Python SDK",
                    "agent_name": "PyAgent/1.0",
                    "purpose": "rag_grounding",
                    "max_rps": 10,
                    **generate_agent_keypair(),
                }
            ]
        }

    sample_path = "/catalog/h200-nvlink-rack?page=1"
    print("=== AgenDetect Python Ed25519 Agent Self-Identification Demo ===\n")
    for agent in fixtures["keys"]:
        signed = sign_agent_request(
            agent_id=agent["agent_id"],
            operator=agent["operator"],
            agent_name=agent["agent_name"],
            purpose=agent["purpose"],
            max_rps=agent["max_rps"],
            method="GET",
            path=sample_path,
            private_seed_hex=agent["private_seed_hex"],
        )
        verified = verify_agent_request(
            headers=signed["headers"],
            method="GET",
            path=sample_path,
            key_registry=fixtures,
        )
        print(f"Agent: {agent['agent_name']} ({agent['agent_id']}) — Verified: {verified['valid']}")
        print(
            f'curl -sS "https://demo.agendetect.com{sample_path}" \\\n'
            f"  -H 'Agent-Identity: {signed['headers']['Agent-Identity']}' \\\n"
            f"  -H 'Agent-Signature: {signed['headers']['Agent-Signature']}'\n"
        )


if __name__ == "__main__":
    _main()
