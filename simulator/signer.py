"""Ed25519 Agent Self-Identification signer & verifier (shared/CONTRACTS.md Section 2)."""

from __future__ import annotations

import base64
from dataclasses import dataclass
import json
import os
from pathlib import Path
import secrets
import time
from typing import Any
from urllib.parse import urlsplit

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)


def b64url_encode(data: bytes) -> str:
    """Base64URL-encode bytes without '=' padding."""
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def b64url_decode(encoded: str) -> bytes:
    """Decode unpadded or padded Base64URL string into bytes."""
    s = encoded.strip()
    padding = "=" * (-len(s) % 4)
    return base64.urlsafe_b64decode(s + padding)


def normalize_path_with_query(url_or_path: str) -> str:
    """Extract '/path' or '/path?query' cleanly from either a full URL or relative path."""
    if not url_or_path:
        return "/"
    parsed = urlsplit(url_or_path)
    path = parsed.path or "/"
    if not path.startswith("/"):
        path = "/" + path
    if parsed.query:
        return f"{path}?{parsed.query}"
    return path


def build_signing_input(
    method: str,
    path_with_query: str,
    raw_agent_identity_header: str,
) -> bytes:
    """Construct canonical UTF-8 signing input per CONTRACTS.md Section 2:
    {UPPERCASE_HTTP_METHOD}\\n{REQUEST_PATH_WITH_QUERY}\\n{RAW_AGENT_IDENTITY_HEADER}
    """
    norm_method = method.strip().upper()
    norm_path = normalize_path_with_query(path_with_query)
    canonical = f"{norm_method}\n{norm_path}\n{raw_agent_identity_header}"
    return canonical.encode("utf-8")


@dataclass(frozen=True)
class AgentKeyFixture:
    agent_id: str
    operator: str
    agent_name: str
    purpose: str
    max_rps: int
    contact: str
    alg: str
    public_key_hex: str
    public_key_b64url: str
    private_seed_hex: str
    private_seed_b64url: str = ""

    def private_key(self) -> Ed25519PrivateKey:
        return Ed25519PrivateKey.from_private_bytes(
            bytes.fromhex(self.private_seed_hex)
        )

    def public_key(self) -> Ed25519PublicKey:
        return Ed25519PublicKey.from_public_bytes(
            bytes.fromhex(self.public_key_hex)
        )


def resolve_fixtures_path(explicit_path: str | os.PathLike[str] | None = None) -> Path:
    """Locate shared/agent-keys.demo-fixtures.json across Docker and local layouts."""
    candidates: list[Path] = []
    if explicit_path:
        candidates.append(Path(explicit_path))
    env_path = os.getenv("AGENT_FIXTURES_PATH", "").strip()
    if env_path:
        candidates.append(Path(env_path))

    repo_relative = (
        Path(__file__).resolve().parent.parent
        / "shared"
        / "agent-keys.demo-fixtures.json"
    )
    candidates.extend(
        [
            repo_relative,
            Path("/app/shared/agent-keys.demo-fixtures.json"),
            Path("shared/agent-keys.demo-fixtures.json"),
        ]
    )

    for candidate in candidates:
        if candidate.is_file():
            return candidate

    raise FileNotFoundError(
        f"Unable to locate agent-keys.demo-fixtures.json (checked {[str(c) for c in candidates]})"
    )


def load_agent_fixtures(
    fixtures_path: str | os.PathLike[str] | None = None,
) -> dict[str, AgentKeyFixture]:
    """Load all demo Ed25519 agent key fixtures keyed by agent_id."""
    resolved = resolve_fixtures_path(fixtures_path)
    raw = json.loads(resolved.read_text(encoding="utf-8"))
    fixtures: dict[str, AgentKeyFixture] = {}
    for entry in raw.get("keys", []):
        fixture = AgentKeyFixture(
            agent_id=str(entry["agent_id"]),
            operator=str(entry["operator"]),
            agent_name=str(entry["agent_name"]),
            purpose=str(entry["purpose"]),
            max_rps=int(entry["max_rps"]),
            contact=str(entry.get("contact", "")),
            alg=str(entry.get("alg", "Ed25519")),
            public_key_hex=str(entry["public_key_hex"]),
            public_key_b64url=str(entry["public_key_b64url"]),
            private_seed_hex=str(entry["private_seed_hex"]),
            private_seed_b64url=str(entry.get("private_seed_b64url", "")),
        )
        fixtures[fixture.agent_id] = fixture
    return fixtures


class AgentSigner:
    """Signs outbound Verified Agent HTTP requests using Ed25519 per CONTRACTS.md Section 2."""

    def __init__(
        self,
        fixtures_path: str | os.PathLike[str] | None = None,
    ) -> None:
        self.fixtures: dict[str, AgentKeyFixture] = load_agent_fixtures(fixtures_path)
        self._private_keys: dict[str, Ed25519PrivateKey] = {
            aid: fix.private_key() for aid, fix in self.fixtures.items()
        }

    def sign_request(
        self,
        agent_id: str,
        method: str,
        path_with_query: str,
        ts: int | None = None,
        nonce: str | None = None,
    ) -> dict[str, str]:
        """Generate `Agent-Identity` and `Agent-Signature` HTTP headers."""
        if agent_id not in self.fixtures:
            raise KeyError(f"Unknown agent_id '{agent_id}'")

        fixture = self.fixtures[agent_id]
        priv_key = self._private_keys[agent_id]

        ts_val = int(time.time()) if ts is None else int(ts)
        nonce_val = nonce if nonce is not None else secrets.token_hex(6)

        identity_obj = {
            "agent_id": fixture.agent_id,
            "operator": fixture.operator,
            "agent_name": fixture.agent_name,
            "purpose": fixture.purpose,
            "max_rps": fixture.max_rps,
            "ts": ts_val,
            "nonce": nonce_val,
        }
        identity_json_bytes = json.dumps(
            identity_obj, separators=(",", ":")
        ).encode("utf-8")
        agent_identity_hdr = b64url_encode(identity_json_bytes)

        signing_bytes = build_signing_input(
            method=method,
            path_with_query=path_with_query,
            raw_agent_identity_header=agent_identity_hdr,
        )
        signature_bytes = priv_key.sign(signing_bytes)
        agent_signature_hdr = b64url_encode(signature_bytes)

        return {
            "Agent-Identity": agent_identity_hdr,
            "Agent-Signature": agent_signature_hdr,
        }

    def verify_request(
        self,
        method: str,
        path_with_query: str,
        agent_identity_header: str,
        agent_signature_header: str,
        now_unix: int | None = None,
        replay_window_sec: int = 300,
    ) -> dict[str, Any]:
        """Cryptographically verify Agent-Identity + Agent-Signature headers and replay window."""
        decoded_identity = json.loads(
            b64url_decode(agent_identity_header).decode("utf-8")
        )
        agent_id = str(decoded_identity.get("agent_id") or "")
        if agent_id not in self.fixtures:
            raise ValueError(f"Unregistered agent_id '{agent_id}'")

        ts_val = int(decoded_identity["ts"])
        now_val = int(time.time()) if now_unix is None else int(now_unix)
        if abs(now_val - ts_val) > replay_window_sec:
            raise ValueError(
                f"Agent-Identity timestamp outside {replay_window_sec}s replay window"
            )

        sig_bytes = b64url_decode(agent_signature_header)
        if len(sig_bytes) != 64:
            raise ValueError(f"Expected 64-byte Ed25519 signature, got {len(sig_bytes)}")

        pub_key = self.fixtures[agent_id].public_key()
        signing_bytes = build_signing_input(
            method=method,
            path_with_query=path_with_query,
            raw_agent_identity_header=agent_identity_header,
        )
        try:
            pub_key.verify(sig_bytes, signing_bytes)
        except InvalidSignature as exc:
            raise ValueError("Invalid Ed25519 Agent-Signature") from exc

        return decoded_identity
