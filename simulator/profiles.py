"""4-Profile synthetic traffic generator personas and request builders for AgenDetect."""

from __future__ import annotations

from dataclasses import dataclass, field
import os
import random
import secrets
import time
from typing import Any, Literal

from simulator.signer import AgentSigner

ProfileCategory = Literal[
    "human",
    "verified_agent",
    "unverified_stealth_3a",
    "unverified_stealth_3b",
    "scraper_swarm",
]

PROFILE_WEIGHTS: list[tuple[ProfileCategory, float]] = [
    ("human", 0.58),
    ("verified_agent", 0.22),
    ("unverified_stealth_3a", 0.05),
    ("unverified_stealth_3b", 0.04),
    ("scraper_swarm", 0.11),
]

HUMAN_PATHS: list[str] = [
    "/",
    "/articles/agentic-web",
    "/articles/detecting-headless-swarms",
    "/articles/rfc-9421-self-identifying-agents",
    "/catalog",
    "/catalog/gpu-clusters",
    "/catalog/optical-interconnect-switch",
    "/catalog/rtx-edge-inference-pod",
    "/pricing-feed",
    "/articles",
]

VERIFIED_AGENT_PATHS: dict[str, list[str]] = {
    "ag_perplexity_verified": [
        "/articles/agentic-web",
        "/articles/detecting-headless-swarms",
        "/articles/rfc-9421-self-identifying-agents",
        "/catalog/gpu-clusters",
        "/catalog/rtx-edge-inference-pod",
        "/pricing-feed",
    ],
    "ag_anthropic_research": [
        "/articles/rfc-9421-self-identifying-agents",
        "/articles/agentic-web",
        "/articles/detecting-headless-swarms",
        "/catalog/optical-interconnect-switch",
        "/catalog/gpu-clusters",
        "/pricing-feed",
    ],
    "ag_shopcopilot": [
        "/catalog",
        "/catalog/gpu-clusters",
        "/catalog/optical-interconnect-switch",
        "/catalog/rtx-edge-inference-pod",
        "/catalog?page=1",
        "/catalog?page=2",
        "/pricing-feed",
    ],
}

STEALTH_3A_SEQUENCES: list[list[str]] = [
    [
        "/articles/agentic-web",
        "/articles/detecting-headless-swarms",
        "/articles/rfc-9421-self-identifying-agents",
        "/catalog/gpu-clusters",
        "/pricing-feed",
    ],
    [
        "/catalog",
        "/catalog/gpu-clusters",
        "/catalog/optical-interconnect-switch",
        "/catalog/rtx-edge-inference-pod",
        "/pricing-feed",
        "/articles/agentic-web",
    ],
    [
        "/articles/rfc-9421-self-identifying-agents",
        "/catalog?page=1",
        "/catalog?page=2",
        "/catalog/gpu-clusters",
    ],
    [
        "/catalog/gpu-clusters",
        "/catalog/optical-interconnect-switch",
        "/catalog/rtx-edge-inference-pod",
        "/catalog?page=1",
        "/catalog?page=2",
        "/catalog?page=3",
        "/pricing-feed",
        "/articles/detecting-headless-swarms",
    ],
]

SWARM_SCRAPE_PATHS: list[str] = [
    *[f"/catalog?page={p}" for p in range(1, 13)],
    "/api/products.json",
]


@dataclass(frozen=True)
class NetworkNode:
    ip: str
    asn: str
    asn_org: str


# Profile 1: Residential ISP nodes (Comcast AS7922, AT&T AS7018, Deutsche Telekom AS3320)
HUMAN_RESIDENTIAL_NODES: list[NetworkNode] = [
    NetworkNode("73.162.44.19", "AS7922", "Comcast Cable Communications, LLC"),
    NetworkNode("98.210.118.42", "AS7922", "Comcast Cable Communications, LLC"),
    NetworkNode("73.41.209.87", "AS7922", "Comcast Cable Communications, LLC"),
    NetworkNode("99.114.82.105", "AS7018", "AT&T Services, Inc."),
    NetworkNode("108.201.35.64", "AS7018", "AT&T Services, Inc."),
    NetworkNode("107.131.14.219", "AS7018", "AT&T Services, Inc."),
    NetworkNode("84.152.61.133", "AS3320", "Deutsche Telekom AG"),
    NetworkNode("91.45.120.78", "AS3320", "Deutsche Telekom AG"),
    NetworkNode("80.134.19.241", "AS3320", "Deutsche Telekom AG"),
]

# Profile 2: Verified Agent origin IPs
VERIFIED_AGENT_NODES: dict[str, NetworkNode] = {
    "ag_perplexity_verified": NetworkNode("44.228.141.10", "AS16509", "Amazon.com, Inc."),
    "ag_anthropic_research": NetworkNode("34.102.88.21", "AS15169", "Google LLC"),
    "ag_shopcopilot": NetworkNode("104.18.41.55", "AS13335", "Cloudflare, Inc."),
}

# Profile 3A: Mixed cloud / ISP proxy IPs for ambiguous middle-band stealth agents
STEALTH_3A_NODES: list[NetworkNode] = [
    NetworkNode("52.87.114.23", "AS14618", "Amazon.com, Inc."),
    NetworkNode("20.121.64.91", "AS8075", "Microsoft Corporation"),
    NetworkNode("45.76.18.144", "AS20473", "The Constant Company, LLC"),
    NetworkNode("73.189.12.77", "AS7922", "Comcast Cable Communications, LLC"),
    NetworkNode("99.140.53.19", "AS7018", "AT&T Services, Inc."),
    NetworkNode("84.161.90.12", "AS3320", "Deutsche Telekom AG"),
]

# Profile 3B: Aggressive stealth bot datacenter IPs
STEALTH_3B_NODES: list[NetworkNode] = [
    NetworkNode("159.223.104.51", "AS14061", "DigitalOcean, LLC"),
    NetworkNode("95.217.44.198", "AS24940", "Hetzner Online GmbH"),
    NetworkNode("3.91.210.67", "AS14618", "Amazon.com, Inc."),
    NetworkNode("149.28.52.109", "AS20473", "The Constant Company, LLC"),
]

# Profile 4: Rotating-IP Scraper Swarm Clusters (14 IPs in Alpha, 12 IPs in Beta across Hetzner/DO/AWS)
SWARM_ALPHA_NODES: list[NetworkNode] = [
    NetworkNode("5.161.80.11", "AS24940", "Hetzner Online GmbH"),
    NetworkNode("5.161.80.42", "AS24940", "Hetzner Online GmbH"),
    NetworkNode("65.109.14.88", "AS24940", "Hetzner Online GmbH"),
    NetworkNode("65.109.22.103", "AS24940", "Hetzner Online GmbH"),
    NetworkNode("135.181.91.17", "AS24940", "Hetzner Online GmbH"),
    NetworkNode("143.198.60.21", "AS14061", "DigitalOcean, LLC"),
    NetworkNode("143.198.74.59", "AS14061", "DigitalOcean, LLC"),
    NetworkNode("164.90.148.92", "AS14061", "DigitalOcean, LLC"),
    NetworkNode("164.92.201.34", "AS14061", "DigitalOcean, LLC"),
    NetworkNode("137.184.19.120", "AS14061", "DigitalOcean, LLC"),
    NetworkNode("18.195.44.15", "AS16509", "Amazon.com, Inc."),
    NetworkNode("18.197.102.73", "AS16509", "Amazon.com, Inc."),
    NetworkNode("3.120.88.194", "AS16509", "Amazon.com, Inc."),
    NetworkNode("54.93.211.46", "AS16509", "Amazon.com, Inc."),
]

SWARM_BETA_NODES: list[NetworkNode] = [
    NetworkNode("65.108.41.19", "AS24940", "Hetzner Online GmbH"),
    NetworkNode("65.108.77.142", "AS24940", "Hetzner Online GmbH"),
    NetworkNode("49.12.105.63", "AS24940", "Hetzner Online GmbH"),
    NetworkNode("116.203.19.208", "AS24940", "Hetzner Online GmbH"),
    NetworkNode("167.99.131.24", "AS14061", "DigitalOcean, LLC"),
    NetworkNode("167.99.210.85", "AS14061", "DigitalOcean, LLC"),
    NetworkNode("157.230.48.112", "AS14061", "DigitalOcean, LLC"),
    NetworkNode("68.183.71.190", "AS14061", "DigitalOcean, LLC"),
    NetworkNode("3.124.51.29", "AS16509", "Amazon.com, Inc."),
    NetworkNode("3.125.198.71", "AS16509", "Amazon.com, Inc."),
    NetworkNode("52.59.140.16", "AS16509", "Amazon.com, Inc."),
    NetworkNode("35.158.92.203", "AS16509", "Amazon.com, Inc."),
]


@dataclass(frozen=True)
class BrowserTemplate:
    family: str
    ua: str
    ja4: str
    webgl_renderer: str
    accept_language: str
    sec_ch_ua: str | None = None
    sec_ch_ua_platform: str | None = None


HUMAN_BROWSER_TEMPLATES: list[BrowserTemplate] = [
    BrowserTemplate(
        family="chrome_macos",
        ua="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        ja4="ja4_h2_t13d1516h2_8daaf6152771_e5627efa2ab1",
        webgl_renderer="ANGLE (Apple, Apple M3, OpenGL 4.1)",
        accept_language="en-US,en;q=0.9",
        sec_ch_ua='"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
        sec_ch_ua_platform='"macOS"',
    ),
    BrowserTemplate(
        family="chrome_windows",
        ua="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        ja4="ja4_h2_t13d1516h2_8daaf6152771_b186095e22b6",
        webgl_renderer="ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0)",
        accept_language="en-US,en;q=0.9",
        sec_ch_ua='"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
        sec_ch_ua_platform='"Windows"',
    ),
    BrowserTemplate(
        family="safari_macos",
        ua="Mozilla/5.0 (Macintosh; Intel Mac OS X 14_7_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
        ja4="ja4_h2_t13d2014h2_a09f3c656075_14788d8d241b",
        webgl_renderer="Apple GPU",
        accept_language="en-US,en;q=0.9",
    ),
    BrowserTemplate(
        family="firefox_linux",
        ua="Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
        ja4="ja4_h2_t13d1715h2_5b57614c22b0_3d5424432f57",
        webgl_renderer="Mesa Intel(R) Arc(TM) A770 Graphics (DG2)",
        accept_language="de-DE,de;q=0.9,en-US;q=0.8,en;q=0.7",
    ),
]


@dataclass
class SimulatedRequestSpec:
    """Single HTTP request + optional post-navigation JS telemetry beacon."""

    profile: ProfileCategory
    session_id: str
    method: str
    path: str
    headers: dict[str, str]
    delay_before_ms: int = 0
    telemetry_payload: dict[str, Any] | None = None
    telemetry_delay_ms: int = 75
    agent_id: str | None = None
    notes: str = ""


@dataclass
class HumanSessionState:
    session_id: str
    node: NetworkNode
    browser: BrowserTemplate
    device_fp: str
    hits_sent: int = 0
    max_hits: int = 7
    last_active_ts: float = 0.0
    min_think_sec: float = 1.6


class TrafficProfileGenerator:
    """Stateful 4-profile traffic generator producing HTTP + telemetry specs."""

    def __init__(
        self,
        simulator_secret: str | None = None,
        site_id: str | None = None,
        fixtures_path: str | None = None,
        rng_seed: int | None = None,
    ) -> None:
        self.simulator_secret = (
            simulator_secret
            or os.getenv("SIMULATOR_SECRET", "ag_sim_internal_9f4e2d1a")
        )
        self.site_id = site_id or os.getenv("DEFAULT_SITE_ID", "demo.agendetect.com")
        self.signer = AgentSigner(fixtures_path=fixtures_path)
        self.rng = random.Random(rng_seed)

        self._human_pool: list[HumanSessionState] = [
            self._new_human_session(i) for i in range(8)
        ]
        self._agent_ids: list[str] = list(self.signer.fixtures.keys())
        self._agent_cursor: int = 0
        self._agent_path_cursors: dict[str, int] = {aid: 0 for aid in self._agent_ids}
        self._agent_sessions: dict[str, str] = {
            aid: f"ses_ver_{aid.replace('ag_', '')[:10]}_{secrets.token_hex(3)}"
            for aid in self._agent_ids
        }
        self._agent_last_ts: dict[str, float] = {aid: 0.0 for aid in self._agent_ids}

        self._swarm_alpha_idx: int = 0
        self._swarm_beta_idx: int = 0
        self._swarm_page_idx: int = 0

    def _new_human_session(self, slot_idx: int) -> HumanSessionState:
        node = HUMAN_RESIDENTIAL_NODES[slot_idx % len(HUMAN_RESIDENTIAL_NODES)]
        browser = HUMAN_BROWSER_TEMPLATES[slot_idx % len(HUMAN_BROWSER_TEMPLATES)]
        sid = f"ses_hum_{secrets.token_hex(6)}"
        dev_fp = f"dev_hw_{secrets.token_hex(5)}"
        return HumanSessionState(
            session_id=sid,
            node=node,
            browser=browser,
            device_fp=dev_fp,
            hits_sent=0,
            max_hits=self.rng.randint(5, 10),
            last_active_ts=0.0,
            min_think_sec=round(self.rng.uniform(1.4, 4.2), 2),
        )

    def _sim_base_headers(
        self,
        *,
        ip: str,
        asn: str,
        asn_org: str,
        ja4: str,
        device_fp: str,
        session_id: str,
    ) -> dict[str, str]:
        hdrs = {
            "X-Simulator-Secret": self.simulator_secret,
            "X-Simulated-IP": ip,
            "X-Simulated-ASN": asn,
            "X-Simulated-ASN-Org": asn_org,
            "X-Simulated-JA4": ja4,
            "Cookie": f"_ag_sid={session_id}",
        }
        if device_fp:
            hdrs["X-Simulated-Device"] = device_fp
        return hdrs

    def choose_profile(self) -> ProfileCategory:
        categories = [p[0] for p in PROFILE_WEIGHTS]
        weights = [p[1] for p in PROFILE_WEIGHTS]
        return self.rng.choices(categories, weights=weights, k=1)[0]

    def build_step(self, profile: ProfileCategory | None = None) -> list[SimulatedRequestSpec]:
        """Build the next request(s) for a chosen profile."""
        chosen = profile or self.choose_profile()
        if chosen == "human":
            return [self.build_human_request()]
        if chosen == "verified_agent":
            return [self.build_verified_agent_request()]
        if chosen == "unverified_stealth_3a":
            return self.build_stealth_3a_sequence()
        if chosen == "unverified_stealth_3b":
            return self.build_stealth_3b_requests()
        return [self.build_scraper_swarm_request()]

    # ------------------------------------------------------------------
    # Profile 1: Human Browsers (~40%)
    # ------------------------------------------------------------------
    def build_human_request(self) -> SimulatedRequestSpec:
        now = time.monotonic()
        eligible = [
            s for s in self._human_pool if (now - s.last_active_ts) >= s.min_think_sec
        ]
        state = (
            self.rng.choice(eligible)
            if eligible
            else min(self._human_pool, key=lambda s: s.last_active_ts)
        )

        if state.hits_sent >= state.max_hits:
            slot = self._human_pool.index(state)
            state = self._new_human_session(slot + self.rng.randint(0, 8))
            self._human_pool[slot] = state

        is_first_hit = state.hits_sent == 0
        path = "/" if is_first_hit else self.rng.choice(HUMAN_PATHS)
        state.hits_sent += 1
        state.last_active_ts = now
        state.min_think_sec = round(self.rng.uniform(1.4, 4.8), 2)

        headers = self._sim_base_headers(
            ip=state.node.ip,
            asn=state.node.asn,
            asn_org=state.node.asn_org,
            ja4=f"{state.browser.ja4}_{state.device_fp[-4:]}",
            device_fp=state.device_fp,
            session_id=state.session_id,
        )
        headers.update(
            {
                "User-Agent": state.browser.ua,
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
                "Accept-Language": state.browser.accept_language,
                "Accept-Encoding": "gzip, deflate, br",
                "Upgrade-Insecure-Requests": "1",
                "Sec-Fetch-Site": "none" if is_first_hit else "same-origin",
                "Sec-Fetch-Mode": "navigate",
                "Sec-Fetch-User": "?1",
                "Sec-Fetch-Dest": "document",
            }
        )
        if state.browser.sec_ch_ua:
            headers["Sec-CH-UA"] = state.browser.sec_ch_ua
            headers["Sec-CH-UA-Mobile"] = "?0"
            headers["Sec-CH-UA-Platform"] = state.browser.sec_ch_ua_platform or '"macOS"'

        pointer_entropy = round(self.rng.uniform(2.4, 4.2), 2)
        scroll_entropy = round(self.rng.uniform(1.5, 2.9), 2)
        telemetry = {
            "site_id": self.site_id,
            "session_id": state.session_id,
            "device_fp": state.device_fp,
            "ts": int(time.time() * 1000),
            "path": path,
            "signals": {
                "pointer_entropy": pointer_entropy,
                "pointer_events": self.rng.randint(18, 64),
                "scroll_entropy": scroll_entropy,
                "scroll_events": self.rng.randint(6, 22),
                "keypress_cadence": self.rng.choice([False, True]),
                "webdriver": False,
                "cdp_artifacts": False,
                "headless_ua": False,
                "webgl_renderer": state.browser.webgl_renderer,
                "software_gl": False,
                "languages_count": self.rng.choice([2, 3]),
                "plugins_count": 5,
                "hw_concurrency": self.rng.choice([8, 10, 12, 16]),
                "screen_match": True,
                "dom_hydration_ms": self.rng.randint(42, 108),
            },
            "self_id": None,
        }

        return SimulatedRequestSpec(
            profile="human",
            session_id=state.session_id,
            method="GET",
            path=path,
            headers=headers,
            delay_before_ms=0,
            telemetry_payload=telemetry,
            telemetry_delay_ms=self.rng.randint(60, 160),
            notes=f"human:{state.browser.family}:{state.node.asn}",
        )

    # ------------------------------------------------------------------
    # Profile 2: Verified Self-Identified Agents (~22%)
    # ------------------------------------------------------------------
    def build_verified_agent_request(
        self, agent_id: str | None = None
    ) -> SimulatedRequestSpec:
        if agent_id is None:
            agent_id = self._agent_ids[self._agent_cursor % len(self._agent_ids)]
            self._agent_cursor += 1

        fixture = self.signer.fixtures[agent_id]
        node = VERIFIED_AGENT_NODES.get(
            agent_id,
            NetworkNode("44.228.141.10", "AS16509", "Amazon.com, Inc."),
        )
        paths = VERIFIED_AGENT_PATHS.get(agent_id, ["/articles/agentic-web", "/pricing-feed"])
        p_idx = self._agent_path_cursors.get(agent_id, 0)
        path = paths[p_idx % len(paths)]
        self._agent_path_cursors[agent_id] = p_idx + 1

        # Enforce polite pacing strictly within declared max_rps
        now = time.monotonic()
        min_gap_sec = max(0.15, 1.25 / max(1, fixture.max_rps))
        elapsed = now - self._agent_last_ts.get(agent_id, 0.0)
        polite_delay_ms = (
            int((min_gap_sec - elapsed) * 1000) if elapsed < min_gap_sec else 0
        )
        self._agent_last_ts[agent_id] = now + (polite_delay_ms / 1000.0)

        session_id = self._agent_sessions[agent_id]
        ja4 = f"ja4_h2_t13_agent_{agent_id.replace('ag_', '')[:12]}"
        headers = self._sim_base_headers(
            ip=node.ip,
            asn=node.asn,
            asn_org=node.asn_org,
            ja4=ja4,
            device_fp="",
            session_id=session_id,
        )
        signed_headers = self.signer.sign_request(
            agent_id=agent_id,
            method="GET",
            path_with_query=path,
        )
        headers.update(
            {
                "User-Agent": f"{fixture.agent_name} (+{fixture.contact})",
                "Accept": "text/markdown,text/html;q=0.9,application/json;q=0.8,*/*;q=0.5",
                "Accept-Encoding": "gzip, br",
                **signed_headers,
            }
        )

        return SimulatedRequestSpec(
            profile="verified_agent",
            session_id=session_id,
            method="GET",
            path=path,
            headers=headers,
            delay_before_ms=polite_delay_ms,
            telemetry_payload=None,
            agent_id=agent_id,
            notes=f"verified:{agent_id}:{fixture.purpose}",
        )

    # ------------------------------------------------------------------
    # Profile 3A: Ambiguous Middle-Band Stealth Agents (~13%)
    # Designed to score 0.45-0.70 at Tier 1/2 to exercise Tier 3 LLM!
    # ------------------------------------------------------------------
    def build_stealth_3a_sequence(
        self, length: int | None = None
    ) -> list[SimulatedRequestSpec]:
        node = self.rng.choice(STEALTH_3A_NODES)
        session_id = f"ses_amb3a_{secrets.token_hex(6)}"
        ja4 = f"ja4_h2_t13_amb_{secrets.token_hex(3)}"
        send_low_entropy_beacon = self.rng.random() < 0.55
        device_fp = f"dev_stealth_{secrets.token_hex(4)}" if send_low_entropy_beacon else ""

        use_safari_ua = self.rng.random() < 0.4
        if use_safari_ua:
            ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_6_1) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15"
            extra_headers = {
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language": "en-US",
                "Sec-Fetch-Site": "none",
                "Sec-Fetch-Mode": "navigate",
                "Sec-Fetch-Dest": "document",
            }
        else:
            ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
            # Plausible desktop Chrome headers with subtle client-hint / Sec-Fetch-User omission
            extra_headers = {
                "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
                "Accept-Language": "en-US,en;q=0.8",
                "Sec-CH-UA": '"Google Chrome";v="131", "Chromium";v="131"',
                "Sec-CH-UA-Mobile": "?0",
                "Sec-Fetch-Site": "same-origin",
                "Sec-Fetch-Mode": "navigate",
                "Sec-Fetch-Dest": "document",
            }

        template_seq = list(self.rng.choice(STEALTH_3A_SEQUENCES))
        desired_len = length if length is not None else self.rng.randint(4, 8)
        desired_len = max(4, min(8, desired_len))
        while len(template_seq) < desired_len:
            template_seq.append(self.rng.choice(HUMAN_PATHS[1:]))
        seq_paths = template_seq[:desired_len]

        specs: list[SimulatedRequestSpec] = []
        for idx, path in enumerate(seq_paths):
            headers = self._sim_base_headers(
                ip=node.ip,
                asn=node.asn,
                asn_org=node.asn_org,
                ja4=ja4,
                device_fp=device_fp,
                session_id=session_id,
            )
            headers["User-Agent"] = ua
            headers.update(extra_headers)

            # Semi-regular 280-450ms automated traversal intervals
            delay_ms = 0 if idx == 0 else self.rng.randint(280, 450)

            telemetry: dict[str, Any] | None = None
            if send_low_entropy_beacon and idx == 0:
                telemetry = {
                    "site_id": self.site_id,
                    "session_id": session_id,
                    "device_fp": device_fp,
                    "ts": int(time.time() * 1000),
                    "path": path,
                    "signals": {
                        "pointer_entropy": round(self.rng.uniform(0.14, 0.22), 2),
                        "pointer_events": self.rng.randint(0, 2),
                        "scroll_entropy": round(self.rng.uniform(0.05, 0.14), 2),
                        "scroll_events": 1,
                        "keypress_cadence": False,
                        "webdriver": False,
                        "cdp_artifacts": False,
                        "headless_ua": False,
                        "webgl_renderer": "Google SwiftShader",
                        "software_gl": True,
                        "languages_count": 1,
                        "plugins_count": 0,
                        "hw_concurrency": 4,
                        "screen_match": True,
                        "dom_hydration_ms": 19,
                    },
                    "self_id": None,
                }

            specs.append(
                SimulatedRequestSpec(
                    profile="unverified_stealth_3a",
                    session_id=session_id,
                    method="GET",
                    path=path,
                    headers=headers,
                    delay_before_ms=delay_ms,
                    telemetry_payload=telemetry,
                    telemetry_delay_ms=45,
                    notes=f"stealth_3a:step_{idx + 1}_of_{desired_len}:{node.asn}",
                )
            )

        return specs

    # ------------------------------------------------------------------
    # Profile 3B: Aggressive Stealth Bot (~7%)
    # ------------------------------------------------------------------
    def build_stealth_3b_requests(
        self, force_trap: bool = False
    ) -> list[SimulatedRequestSpec]:
        node = self.rng.choice(STEALTH_3B_NODES)
        session_id = f"ses_bot3b_{secrets.token_hex(5)}"
        is_headless_playwright = self.rng.random() < 0.55

        if is_headless_playwright:
            ua = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.6778.85 Safari/537.36"
            ja4 = "ja4_h2_t13_headless_chromium_01"
            device_fp = "dev_headless_pw_77c2"
            path = self.rng.choice(
                ["/catalog/gpu-clusters", "/pricing-feed", "/api/products.json"]
            )
            telemetry: dict[str, Any] | None = {
                "site_id": self.site_id,
                "session_id": session_id,
                "device_fp": device_fp,
                "ts": int(time.time() * 1000),
                "path": path,
                "signals": {
                    "pointer_entropy": 0.0,
                    "pointer_events": 0,
                    "scroll_entropy": 0.0,
                    "scroll_events": 0,
                    "keypress_cadence": False,
                    "webdriver": True,
                    "cdp_artifacts": True,
                    "headless_ua": True,
                    "webgl_renderer": "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))",
                    "software_gl": True,
                    "languages_count": 1,
                    "plugins_count": 0,
                    "hw_concurrency": 2,
                    "screen_match": False,
                    "dom_hydration_ms": 14,
                },
                "self_id": None,
            }
        else:
            ua = self.rng.choice(["python-httpx/0.27.2", "curl/8.7.1"])
            ja4 = "ja4_h1_t13_python_openssl_3f9a"
            device_fp = ""
            path = self.rng.choice(
                ["/api/products.json", "/pricing-feed", "/catalog?page=1"]
            )
            telemetry = None

        headers = self._sim_base_headers(
            ip=node.ip,
            asn=node.asn,
            asn_org=node.asn_org,
            ja4=ja4,
            device_fp=device_fp,
            session_id=session_id,
        )
        headers["User-Agent"] = ua
        headers["Accept"] = "*/*"

        specs = [
            SimulatedRequestSpec(
                profile="unverified_stealth_3b",
                session_id=session_id,
                method="GET",
                path=path,
                headers=headers,
                delay_before_ms=0,
                telemetry_payload=telemetry,
                telemetry_delay_ms=25,
                notes=f"stealth_3b:{'playwright' if is_headless_playwright else 'raw_cli'}",
            )
        ]

        # Occasionally hit /_ag/trap invisible crawler honeypot
        if force_trap or self.rng.random() < 0.28:
            trap_headers = dict(headers)
            specs.append(
                SimulatedRequestSpec(
                    profile="unverified_stealth_3b",
                    session_id=session_id,
                    method="GET",
                    path="/_ag/trap",
                    headers=trap_headers,
                    delay_before_ms=110,
                    telemetry_payload=None,
                    notes="stealth_3b:honeypot_trap",
                )
            )

        return specs

    # ------------------------------------------------------------------
    # Profile 4: Distributed Scraper Swarms (~18%)
    # 10-18 rotating datacenter IPs (Hetzner/DO/AWS) sharing identical JA4 & DeviceFP
    # ------------------------------------------------------------------
    def build_scraper_swarm_request(
        self, cluster: Literal["alpha", "beta"] | None = None
    ) -> SimulatedRequestSpec:
        chosen_cluster = cluster or (
            "alpha" if self.rng.random() < 0.58 else "beta"
        )
        if chosen_cluster == "alpha":
            node = SWARM_ALPHA_NODES[self._swarm_alpha_idx % len(SWARM_ALPHA_NODES)]
            self._swarm_alpha_idx += 1
            ja4 = "ja4_h2_t13_swarm_alpha"
            device_fp = "dev_swiftshader_99a1"
        else:
            node = SWARM_BETA_NODES[self._swarm_beta_idx % len(SWARM_BETA_NODES)]
            self._swarm_beta_idx += 1
            ja4 = "ja4_h1_t12_swarm_beta"
            device_fp = "dev_swiftshader_99a1"

        path = SWARM_SCRAPE_PATHS[self._swarm_page_idx % len(SWARM_SCRAPE_PATHS)]
        self._swarm_page_idx += 1

        # Rotating per-IP worker session sharing identical TLS JA4 + DeviceFingerprint
        ip_slug = node.ip.replace(".", "_")
        session_id = f"ses_swm_{chosen_cluster}_{ip_slug}"

        headers = self._sim_base_headers(
            ip=node.ip,
            asn=node.asn,
            asn_org=node.asn_org,
            ja4=ja4,
            device_fp=device_fp,
            session_id=session_id,
        )
        headers.update(
            {
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
                "Accept": "text/html,application/json;q=0.9,*/*;q=0.8",
                "Accept-Language": "en-US,en;q=0.5",
                "Accept-Encoding": "gzip, deflate",
            }
        )

        # Periodically emit the shared SwiftShader device beacon so Tier 2 links (:Session)-[:USED_DEVICE]->(:DeviceFingerprint)
        emit_beacon = (self._swarm_page_idx % 3) == 1
        telemetry = (
            {
                "site_id": self.site_id,
                "session_id": session_id,
                "device_fp": device_fp,
                "ts": int(time.time() * 1000),
                "path": path,
                "signals": {
                    "pointer_entropy": 0.04,
                    "pointer_events": 1,
                    "scroll_entropy": 0.0,
                    "scroll_events": 0,
                    "keypress_cadence": False,
                    "webdriver": False,
                    "cdp_artifacts": True,
                    "headless_ua": False,
                    "webgl_renderer": "Google SwiftShader",
                    "software_gl": True,
                    "languages_count": 1,
                    "plugins_count": 0,
                    "hw_concurrency": 2,
                    "screen_match": False,
                    "dom_hydration_ms": 16,
                },
                "self_id": None,
            }
            if emit_beacon
            else None
        )

        return SimulatedRequestSpec(
            profile="scraper_swarm",
            session_id=session_id,
            method="GET",
            path=path,
            headers=headers,
            delay_before_ms=0,
            telemetry_payload=telemetry,
            telemetry_delay_ms=20,
            notes=f"swarm_{chosen_cluster}:{node.ip}:{node.asn}",
        )

    def build_deterministic_once_suite(self) -> list[SimulatedRequestSpec]:
        """Build a complete deterministic batch exercising all 4 profiles & swarm fan-out."""
        suite: list[SimulatedRequestSpec] = []
        # 1. Human browsers across Comcast, AT&T, Deutsche Telekom
        for _ in range(3):
            suite.append(self.build_human_request())
        # 2. All 3 Verified Self-Identified Agents
        for aid in self._agent_ids:
            spec = self.build_verified_agent_request(agent_id=aid)
            spec.delay_before_ms = 0
            suite.append(spec)
        # 3A. Ambiguous middle-band 5-step stealth sequence (280-450ms cadence)
        suite.extend(self.build_stealth_3a_sequence(length=5))
        # 3B. Aggressive stealth bot + honeypot trap hit
        suite.extend(self.build_stealth_3b_requests(force_trap=True))
        # 4. Distributed scraper swarm across 10 rotating datacenter IPs sharing JA4 + DeviceFP
        for _ in range(10):
            suite.append(self.build_scraper_swarm_request(cluster="alpha"))
        return suite
