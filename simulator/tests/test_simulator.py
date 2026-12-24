"""Unit & cryptographic verification tests for AgenDetect 4-Profile Simulator."""

from __future__ import annotations

import json
from pathlib import Path
import time

from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey,
    Ed25519PublicKey,
)
import pytest

from simulator.profiles import (
    SWARM_ALPHA_NODES,
    SWARM_BETA_NODES,
    TrafficProfileGenerator,
)
from simulator.run import main as simulator_cli_main
from simulator.signer import (
    AgentSigner,
    b64url_decode,
    b64url_encode,
    build_signing_input,
    load_agent_fixtures,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
DEMO_FIXTURES_PATH = REPO_ROOT / "shared" / "agent-keys.demo-fixtures.json"
PUBLIC_KEYS_PATH = REPO_ROOT / "shared" / "agent-keys.public.json"


# ----------------------------------------------------------------------
# 1. Ed25519 Signing & Verification Against All 3 Shared Demo Fixture Keys
# ----------------------------------------------------------------------
def test_all_three_demo_fixture_keys_match_public_registry_and_verify() -> None:
    fixtures = load_agent_fixtures(DEMO_FIXTURES_PATH)
    expected_ids = {
        "ag_perplexity_verified",
        "ag_anthropic_research",
        "ag_shopcopilot",
    }
    assert set(fixtures.keys()) == expected_ids

    public_registry = {
        entry["agent_id"]: entry
        for entry in json.loads(PUBLIC_KEYS_PATH.read_text(encoding="utf-8"))["keys"]
    }
    assert set(public_registry.keys()) == expected_ids

    signer = AgentSigner(fixtures_path=DEMO_FIXTURES_PATH)
    sample_paths = [
        "/articles/agentic-web",
        "/catalog/gpu-clusters?page=1",
        "/pricing-feed",
    ]

    for agent_id, fixture in fixtures.items():
        # Verify private seed derives the exact public key in both demo-fixtures and public.json
        priv = Ed25519PrivateKey.from_private_bytes(
            bytes.fromhex(fixture.private_seed_hex)
        )
        derived_pub_bytes = priv.public_key().public_bytes_raw()
        assert derived_pub_bytes.hex() == fixture.public_key_hex
        assert b64url_encode(derived_pub_bytes) == fixture.public_key_b64url
        assert derived_pub_bytes.hex() == public_registry[agent_id]["public_key_hex"]
        assert (
            b64url_encode(derived_pub_bytes)
            == public_registry[agent_id]["public_key_b64url"]
        )

        # Test signing and independent Ed25519PublicKey verification across paths with query strings
        for path in sample_paths:
            now_ts = int(time.time())
            hdrs = signer.sign_request(
                agent_id=agent_id,
                method="get",
                path_with_query=path,
                ts=now_ts,
                nonce="a1b2c3d4",
            )
            raw_identity = hdrs["Agent-Identity"]
            raw_sig = hdrs["Agent-Signature"]

            # Must be unpadded Base64URL per CONTRACTS.md Section 2
            assert "=" not in raw_identity
            assert "=" not in raw_sig

            # Verify directly with cryptography Ed25519PublicKey from public.json
            pub_key = Ed25519PublicKey.from_public_bytes(
                bytes.fromhex(public_registry[agent_id]["public_key_hex"])
            )
            canonical_input = f"GET\n{path}\n{raw_identity}".encode("utf-8")
            assert canonical_input == build_signing_input("GET", path, raw_identity)
            pub_key.verify(b64url_decode(raw_sig), canonical_input)

            # Also verify via AgentSigner.verify_request including replay window
            claims = signer.verify_request(
                method="GET",
                path_with_query=path,
                agent_identity_header=raw_identity,
                agent_signature_header=raw_sig,
                now_unix=now_ts + 15,
            )
            assert claims["agent_id"] == agent_id
            assert claims["operator"] == fixture.operator
            assert claims["max_rps"] == fixture.max_rps


def test_ed25519_verification_rejects_tampering_and_replay() -> None:
    signer = AgentSigner(fixtures_path=DEMO_FIXTURES_PATH)
    now_ts = int(time.time())
    hdrs = signer.sign_request(
        agent_id="ag_perplexity_verified",
        method="GET",
        path_with_query="/catalog/gpu-clusters?page=1",
        ts=now_ts,
    )

    # Tampered query string
    with pytest.raises(ValueError, match="Invalid Ed25519"):
        signer.verify_request(
            method="GET",
            path_with_query="/catalog/gpu-clusters?page=2",
            agent_identity_header=hdrs["Agent-Identity"],
            agent_signature_header=hdrs["Agent-Signature"],
            now_unix=now_ts,
        )

    # Tampered HTTP method
    with pytest.raises(ValueError, match="Invalid Ed25519"):
        signer.verify_request(
            method="POST",
            path_with_query="/catalog/gpu-clusters?page=1",
            agent_identity_header=hdrs["Agent-Identity"],
            agent_signature_header=hdrs["Agent-Signature"],
            now_unix=now_ts,
        )

    # Outside 300-second replay window
    with pytest.raises(ValueError, match="replay window"):
        signer.verify_request(
            method="GET",
            path_with_query="/catalog/gpu-clusters?page=1",
            agent_identity_header=hdrs["Agent-Identity"],
            agent_signature_header=hdrs["Agent-Signature"],
            now_unix=now_ts + 305,
        )


# ----------------------------------------------------------------------
# 2. 4-Profile Traffic Generator Behavior & Contracts
# ----------------------------------------------------------------------
def test_four_profiles_headers_telemetry_and_swarm_clusters() -> None:
    gen = TrafficProfileGenerator(
        simulator_secret="test_sim_secret",
        fixtures_path=str(DEMO_FIXTURES_PATH),
        rng_seed=42,
    )

    # Profile 1: Human Browser
    for _ in range(6):
        h_spec = gen.build_human_request()
        assert h_spec.headers["X-Simulator-Secret"] == "test_sim_secret"
        assert h_spec.headers["X-Simulated-ASN"] in {"AS7922", "AS7018", "AS3320"}
        assert "Sec-Fetch-Mode" in h_spec.headers
        assert h_spec.telemetry_payload is not None
        sig = h_spec.telemetry_payload["signals"]
        assert 2.4 <= sig["pointer_entropy"] <= 4.2
        assert 1.5 <= sig["scroll_entropy"] <= 2.9
        assert sig["webdriver"] is False
        assert sig["software_gl"] is False

    # Profile 2: Verified Self-Identified Agents
    seen_agents: set[str] = set()
    for _ in range(3):
        v_spec = gen.build_verified_agent_request()
        assert v_spec.agent_id is not None
        seen_agents.add(v_spec.agent_id)
        claims = gen.signer.verify_request(
            method=v_spec.method,
            path_with_query=v_spec.path,
            agent_identity_header=v_spec.headers["Agent-Identity"],
            agent_signature_header=v_spec.headers["Agent-Signature"],
        )
        assert claims["agent_id"] == v_spec.agent_id
    assert seen_agents == {
        "ag_perplexity_verified",
        "ag_anthropic_research",
        "ag_shopcopilot",
    }

    # Profile 3A: Ambiguous Middle-Band Stealth Agents (4-8 steps at 280-450ms cadence)
    saw_omitted_beacon = False
    saw_low_entropy_beacon = False
    for _ in range(12):
        seq = gen.build_stealth_3a_sequence()
        assert 4 <= len(seq) <= 8
        sids = {s.session_id for s in seq}
        assert len(sids) == 1
        assert seq[0].delay_before_ms == 0
        for step in seq[1:]:
            assert 280 <= step.delay_before_ms <= 450
        if seq[0].telemetry_payload is None:
            saw_omitted_beacon = True
        else:
            saw_low_entropy_beacon = True
            t_sig = seq[0].telemetry_payload["signals"]
            assert 0.10 <= t_sig["pointer_entropy"] <= 0.25
            assert t_sig["software_gl"] is True
            assert t_sig["webdriver"] is False
    assert saw_omitted_beacon and saw_low_entropy_beacon

    # Profile 3B: Aggressive Stealth Bot + Honeypot Trap
    bot_specs = gen.build_stealth_3b_requests(force_trap=True)
    assert any(s.path == "/_ag/trap" for s in bot_specs)

    # Profile 4: Distributed Scraper Swarm (10-18 rotating datacenter IPs sharing JA4 + DeviceFP)
    assert 10 <= len(SWARM_ALPHA_NODES) <= 18
    assert 10 <= len(SWARM_BETA_NODES) <= 18
    alpha_ips: set[str] = set()
    alpha_asns: set[str] = set()
    for _ in range(14):
        sw_spec = gen.build_scraper_swarm_request(cluster="alpha")
        alpha_ips.add(sw_spec.headers["X-Simulated-IP"])
        alpha_asns.add(sw_spec.headers["X-Simulated-ASN"])
        assert sw_spec.headers["X-Simulated-JA4"] == "ja4_h2_t13_swarm_alpha"
        assert sw_spec.headers["X-Simulated-Device"] == "dev_swiftshader_99a1"
    assert len(alpha_ips) == 14
    assert alpha_asns == {"AS24940", "AS14061", "AS16509"}


def test_simulator_cli_once_and_burst_dry_run(capsys: pytest.CaptureFixture[str]) -> None:
    rc_once = simulator_cli_main(["--once", "--dry-run", "--no-delays", "--seed", "7"])
    assert rc_once == 0
    once_out = json.loads(capsys.readouterr().out)
    assert once_out["errors"] == 0
    assert once_out["http_sent"] >= 20
    assert set(once_out["by_profile"].keys()) == {
        "human",
        "verified_agent",
        "unverified_stealth_3a",
        "unverified_stealth_3b",
        "scraper_swarm",
    }

    rc_burst = simulator_cli_main(
        ["--burst", "30", "--dry-run", "--no-delays", "--seed", "7"]
    )
    assert rc_burst == 0
    burst_out = json.loads(capsys.readouterr().out)
    assert burst_out["errors"] == 0
    assert burst_out["http_sent"] == 30
