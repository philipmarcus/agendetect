"""Tests for event normalization, ASN hosting heuristics, schema indexes, and Cypher batching."""

from __future__ import annotations

import json

import pytest

from graph.graph_client import DEFAULT_SCHEMA_PATH, parse_schema_statements
from graph.models import (
    build_cypher_batches,
    classify_asn,
    looks_like_browser_ua,
    normalize_stream_event,
    parse_policy_config,
)


class TestSchemaCypher:
    def test_schema_defines_exact_eight_memgraph_indexes(self) -> None:
        raw = DEFAULT_SCHEMA_PATH.read_text(encoding="utf-8")
        stmts = parse_schema_statements(raw)
        expected = [
            "CREATE INDEX ON :Session(id)",
            "CREATE INDEX ON :IP(addr)",
            "CREATE INDEX ON :ASN(number)",
            "CREATE INDEX ON :JA4Fingerprint(hash)",
            "CREATE INDEX ON :DeviceFingerprint(hash)",
            "CREATE INDEX ON :AgentIdentity(id)",
            "CREATE INDEX ON :Endpoint(path)",
            "CREATE INDEX ON :Verdict(label)",
        ]
        assert stmts == expected


class TestASNHeuristic:
    @pytest.mark.parametrize(
        ("raw_asn", "raw_org"),
        [
            ("AS16509", "Amazon.com, Inc."),
            ("16509", ""),
            ("as24940", "Hetzner Online GmbH"),
            ("AS14061", "DigitalOcean, LLC"),
            ("AS15169", "Google LLC"),
            ("AS8075", "Microsoft Azure"),
            ("AS64512", ""),  # RFC 6996 private ASN
            ("65200", "Simulated Swarm Pool"),  # RFC 6996 private ASN without AS prefix
            ("AS64500", ""),  # RFC 5398 documentation ASN
            ("AS_SIM_DC1", ""),  # Symbolic simulated ASN
            ("AS99999", "Acme Cloud VPS Hosting Ltd"),  # Org keyword match
        ],
    )
    def test_cloud_and_private_simulated_asns_classified_as_hosting(
        self, raw_asn: str, raw_org: str
    ) -> None:
        info = classify_asn(raw_asn, raw_org)
        assert info.is_hosting is True
        assert info.number.startswith("AS")

    @pytest.mark.parametrize(
        ("raw_asn", "raw_org", "expected_num"),
        [
            ("AS7922", "Comcast Cable Communications, LLC", "AS7922"),
            ("7018", "AT&T Services, Inc.", "AS7018"),
            ("AS3320", "Deutsche Telekom AG", "AS3320"),
            ("", "", "AS0"),
        ],
    )
    def test_residential_and_unknown_asns_not_flagged_hosting(
        self, raw_asn: str, raw_org: str, expected_num: str
    ) -> None:
        info = classify_asn(raw_asn, raw_org)
        assert info.is_hosting is False
        assert info.number == expected_num


class TestEventNormalizationAndBatching:
    def test_normalize_bytes_encoded_http_event(self) -> None:
        raw = {
            b"event_id": b"evt_1001",
            b"ts_ms": b"1798183800123",
            b"event_type": b"http",
            b"site_id": b"demo.agendetect.com",
            b"session_id": b"ses_abc123",
            b"ip": b"203.0.113.42",
            b"asn": b"16509",
            b"asn_org": b"Amazon AWS",
            b"ja4": b"ja4_h2_t13_9a4c1e2b",
            b"device_fp": b"",
            b"agent_id": b"none",
            b"agent_verified": b"0",
            b"method": b"get",
            b"path": b"/catalog/gpu-clusters?page=1",
            b"status": b"200",
            b"edge_latency_us": b"640",
            b"risk_score": b"0.48",
            b"classification": b"unverified_agent",
            b"action": b"ALLOW",
            b"intended_action": b"THROTTLE",
            b"shadow_mode": b"true",
            b"ua": b"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/126.0.0.0 Safari/537.36",
            b"pointer_entropy": b"",
            b"scroll_entropy": b"0",
            b"webdriver": b"false",
            b"software_gl": b"0",
            b"reasons_json": json.dumps(["missing_beacon", "datacenter_asn"]).encode("utf-8"),
        }

        ev = normalize_stream_event(raw)
        assert ev is not None
        assert ev.event_id == "evt_1001"
        assert ev.ts_ms == 1798183800123
        assert ev.asn == "AS16509"
        assert ev.asn_is_hosting is True
        assert ev.ja4 == "ja4_h2_t13_9a4c1e2b"
        assert ev.device_fp == ""
        assert ev.agent_id == ""
        assert ev.method == "GET"
        assert ev.is_browser_ua is True
        assert ev.has_pointer_entropy is False
        assert ev.shadow_mode is True
        assert ev.reasons == ["missing_beacon", "datacenter_asn"]

    def test_trap_endpoint_enforces_high_risk_and_trap_flag(self) -> None:
        ev = normalize_stream_event(
            {
                "session_id": "ses_trap_99",
                "ip": "198.51.100.77",
                "event_type": "http",
                "path": "/_ag/trap?src=hidden",
                "risk_score": "0.30",
            }
        )
        assert ev is not None
        assert ev.is_trap is True
        assert ev.risk_score >= 0.95
        assert ev.classification == "unverified_agent"

    def test_malformed_entry_without_session_or_ip_returns_none(self) -> None:
        assert normalize_stream_event({"path": "/pricing", "event_type": "http"}) is None

    def test_browser_ua_distinguishes_spoofed_chrome_from_declared_agents(self) -> None:
        assert looks_like_browser_ua(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0 Safari/537.36"
        )
        assert not looks_like_browser_ua("PerplexityBot-Verified/2.0 (+https://perplexity.ai/bot)")
        assert not looks_like_browser_ua("python-httpx/0.27.0")

    def test_cypher_parameter_batching_partitions_optional_entities_cleanly(self) -> None:
        http_human = normalize_stream_event(
            {
                "session_id": "ses_h1",
                "ip": "192.0.2.10",
                "asn": "AS7922",
                "ja4": "ja4_chrome_1",
                "event_type": "http",
                "path": "/articles/agentic-web",
                "risk_score": "0.10",
                "classification": "human",
            }
        )
        telemetry_human = normalize_stream_event(
            {
                "session_id": "ses_h1",
                "ip": "192.0.2.10",
                "device_fp": "dev_m3_apple_01",
                "event_type": "telemetry",
                "path": "/_ag/telemetry",
                "pointer_entropy": "3.45",
                "scroll_entropy": "1.82",
                "risk_score": "0.08",
                "classification": "human",
            }
        )
        verified_agent = normalize_stream_event(
            {
                "session_id": "ses_ag1",
                "ip": "198.51.100.5",
                "asn": "AS16509",
                "ja4": "ja4_agent_tls",
                "agent_id": "ag_perplexity_verified",
                "agent_operator": "Perplexity AI",
                "agent_purpose": "rag_grounding",
                "agent_verified": "1",
                "event_type": "http",
                "path": "/catalog/gpu-clusters",
                "risk_score": "0.04",
                "classification": "verified_agent",
            }
        )

        assert http_human and telemetry_human and verified_agent
        batches = build_cypher_batches([http_human, telemetry_human, verified_agent])

        assert len(batches["core"]) == 3
        assert len(batches["ip"]) == 3
        assert [d["session_id"] for d in batches["ja4"]] == ["ses_h1", "ses_ag1"]
        assert [d["device_fp"] for d in batches["device"]] == ["dev_m3_apple_01"]
        assert [d["agent_id"] for d in batches["agent"]] == ["ag_perplexity_verified"]
        # Telemetry beacon must NOT create an HTTP (:Session)-[:HIT]->(:Endpoint) traversal edge
        assert [d["path"] for d in batches["http_hits"]] == [
            "/articles/agentic-web",
            "/catalog/gpu-clusters",
        ]
        assert batches["core"][1]["has_pointer_entropy"] is True

    def test_parse_policy_config_handles_inverted_or_invalid_values(self) -> None:
        cfg = parse_policy_config({"ambiguous_low": "0.90", "ambiguous_high": "0.20"})
        assert cfg.ambiguous_low == 0.40
        assert cfg.ambiguous_high == 0.75
