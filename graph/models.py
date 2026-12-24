"""Entity normalization, ASN classification heuristics, and Cypher parameter batching."""

from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
import json
import time
from typing import Any, Mapping, Sequence

VALID_CLASSIFICATIONS: tuple[str, ...] = (
    "human",
    "verified_agent",
    "unverified_agent",
    "scraper_swarm",
)

VALID_ACTIONS: tuple[str, ...] = (
    "ALLOW",
    "SERVE_LITE",
    "THROTTLE",
    "CHALLENGE",
    "BLOCK",
)

DEFAULT_POLICY: dict[str, str] = {
    "shadow_mode": "false",
    "ambiguous_low": "0.40",
    "ambiguous_high": "0.75",
    "throttle_threshold": "0.62",
    "block_threshold": "0.88",
    "tarpit_ms": "350",
    "action_matrix": json.dumps(
        {
            "human": "ALLOW",
            "verified_agent": "ALLOW",
            "unverified_agent": "THROTTLE",
            "scraper_swarm": "BLOCK",
        }
    ),
}

# Known cloud, VPS, datacenter, and hosting provider ASN numbers.
KNOWN_HOSTING_ASNS: dict[int, str] = {
    16509: "Amazon.com, Inc. (AWS)",
    14618: "Amazon.com, Inc. (AWS)",
    7224: "Amazon.com, Inc. (AWS)",
    8987: "Amazon.com, Inc. (AWS)",
    38895: "Amazon.com, Inc. (AWS)",
    24940: "Hetzner Online GmbH",
    213230: "Hetzner Online GmbH",
    14061: "DigitalOcean, LLC",
    393406: "DigitalOcean, LLC",
    200130: "DigitalOcean, LLC",
    15169: "Google LLC (GCP)",
    396982: "Google LLC (GCP)",
    19527: "Google LLC (GCP)",
    36040: "Google LLC (GCP)",
    8075: "Microsoft Corporation (Azure)",
    8068: "Microsoft Corporation (Azure)",
    8069: "Microsoft Corporation (Azure)",
    16276: "OVH SAS",
    35540: "OVH SAS",
    63949: "Akamai Connected Cloud (Linode)",
    20473: "The Constant Company (Vultr / Choopa)",
    13335: "Cloudflare, Inc.",
    209242: "Cloudflare, Inc.",
    31898: "Oracle Corporation (OCI)",
    12876: "Scaleway S.A.S.",
    51167: "Contabo GmbH",
    40021: "Contabo Inc.",
    60781: "LeaseWeb Netherlands B.V.",
    28753: "LeaseWeb Deutschland GmbH",
    16265: "LeaseWeb Network B.V.",
    9009: "M247 Europe SRL",
    212238: "Datacamp Limited",
    60068: "Datacamp Limited (CDN77)",
    45102: "Alibaba (US) Technology Co., Ltd.",
    37963: "Alibaba Cloud",
    132203: "Tencent Building, Kejizhongyi Avenue",
    45090: "Tencent Cloud Computing",
    54825: "Packet Host, Inc. (Equinix Metal)",
    47583: "AS-HOSTINGER",
    8100: "QuadraNet Enterprises LLC",
}

HOSTING_ORG_KEYWORDS: tuple[str, ...] = (
    "amazon",
    "aws",
    "hetzner",
    "digitalocean",
    "google cloud",
    "gcp",
    "azure",
    "microsoft",
    "ovh",
    "linode",
    "vultr",
    "choopa",
    "oracle cloud",
    "scaleway",
    "contabo",
    "leaseweb",
    "m247",
    "datacamp",
    "alibaba",
    "tencent",
    "equinix",
    "hostinger",
    "quadranet",
    "hosting",
    "datacenter",
    "data center",
    "cloud",
    "vps",
    "colocation",
    "dedicated",
    "server",
    "simulated",
    "private asn",
)

SIMULATED_ASN_TOKENS: tuple[str, ...] = (
    "SIM",
    "PRIVATE",
    "HOSTING",
    "CLOUD",
    "DATACENTER",
    "DC",
    "SWARM",
    "BOT",
)

BROWSER_UA_TOKENS: tuple[str, ...] = ("chrome/", "safari/", "firefox/", "edg/", "opr/")
DECLARED_BOT_UA_TOKENS: tuple[str, ...] = (
    "bot",
    "crawler",
    "spider",
    "curl/",
    "python-requests",
    "python-httpx",
    "httpx/",
    "aiohttp",
    "go-http-client",
    "perplexity",
    "claude",
    "shopcopilot",
    "scrapy",
    "wget/",
)

_EMPTY_SENTINELS: frozenset[str] = frozenset({"", "-", "none", "null", "undefined", "n/a"})


@dataclass(frozen=True)
class ASNInfo:
    """Normalized Autonomous System representation."""

    number: str
    org: str
    is_hosting: bool


@dataclass(frozen=True)
class PolicyConfig:
    """Parsed governance and ambiguous-band thresholds from ag:config:policy."""

    shadow_mode: bool = False
    ambiguous_low: float = 0.40
    ambiguous_high: float = 0.75
    throttle_threshold: float = 0.62
    block_threshold: float = 0.88
    tarpit_ms: int = 350


@dataclass(frozen=True)
class NormalizedEvent:
    """Validated, type-normalized event consumed from Redis Stream ag:events."""

    event_id: str
    ts_ms: int
    event_type: str
    site_id: str
    session_id: str
    ip: str
    asn: str
    asn_org: str
    asn_is_hosting: bool
    ja4: str
    device_fp: str
    webgl_renderer: str
    agent_id: str
    agent_operator: str
    agent_name: str
    agent_purpose: str
    agent_max_rps: int
    agent_verified: bool
    method: str
    path: str
    is_trap: bool
    status: int
    edge_latency_us: int
    risk_score: float
    confidence: float
    classification: str
    action: str
    intended_action: str
    shadow_mode: bool
    ua: str
    is_browser_ua: bool
    pointer_entropy: float
    has_pointer_entropy: bool
    scroll_entropy: float
    webdriver: bool
    software_gl: bool
    reasons: list[str] = field(default_factory=list)

    @property
    def reasoning(self) -> str:
        if self.reasons:
            return ", ".join(self.reasons[:8])
        return f"edge_{self.classification}"

    def to_cypher_dict(self) -> dict[str, Any]:
        """Convert to a flat primitive dictionary for parameterized Cypher UNWIND."""
        return {
            "event_id": self.event_id,
            "ts_ms": self.ts_ms,
            "event_type": self.event_type,
            "site_id": self.site_id,
            "session_id": self.session_id,
            "ip": self.ip,
            "asn": self.asn,
            "asn_org": self.asn_org,
            "asn_is_hosting": self.asn_is_hosting,
            "ja4": self.ja4,
            "device_fp": self.device_fp,
            "webgl_renderer": self.webgl_renderer,
            "agent_id": self.agent_id,
            "agent_operator": self.agent_operator,
            "agent_name": self.agent_name,
            "agent_purpose": self.agent_purpose,
            "agent_max_rps": self.agent_max_rps,
            "agent_verified": self.agent_verified,
            "method": self.method,
            "path": self.path,
            "is_trap": self.is_trap,
            "status": self.status,
            "edge_latency_us": self.edge_latency_us,
            "risk_score": self.risk_score,
            "confidence": self.confidence,
            "classification": self.classification,
            "action": self.action,
            "intended_action": self.intended_action,
            "shadow_mode": self.shadow_mode,
            "ua": self.ua,
            "is_browser_ua": self.is_browser_ua,
            "pointer_entropy": self.pointer_entropy,
            "has_pointer_entropy": self.has_pointer_entropy,
            "scroll_entropy": self.scroll_entropy,
            "webdriver": self.webdriver,
            "software_gl": self.software_gl,
            "reasoning": self.reasoning,
        }


def _decode_str(val: Any) -> str:
    if val is None:
        return ""
    if isinstance(val, bytes):
        return val.decode("utf-8", errors="replace").strip()
    return str(val).strip()


def _clean_optional_id(val: Any, max_len: int = 128) -> str:
    s = _decode_str(val)
    if s.lower() in _EMPTY_SENTINELS:
        return ""
    return s[:max_len]


def _parse_bool(val: Any, default: bool = False) -> bool:
    if isinstance(val, bool):
        return val
    if isinstance(val, (int, float)):
        return val != 0
    s = _decode_str(val).lower()
    if s in ("1", "true", "yes", "on"):
        return True
    if s in ("0", "false", "no", "off", ""):
        return False
    return default


def _parse_int(val: Any, default: int = 0) -> int:
    s = _decode_str(val)
    if not s:
        return default
    try:
        return int(float(s))
    except (ValueError, OverflowError):
        return default


def _parse_float(val: Any, default: float = 0.0) -> float:
    s = _decode_str(val)
    if not s:
        return default
    try:
        out = float(s)
        if out != out:  # NaN guard
            return default
        return out
    except (ValueError, OverflowError):
        return default


def _clamp(val: float, low: float = 0.0, high: float = 1.0) -> float:
    return max(low, min(high, val))


def is_private_or_simulated_asn_number(asn_num: int) -> bool:
    """Return True for documentation (RFC 5398) and private (RFC 6996) ASN ranges."""
    if 64496 <= asn_num <= 65535:
        return True
    if 4200000000 <= asn_num <= 4294967295:
        return True
    return False


def classify_asn(
    raw_asn: str | int | None,
    raw_org: str | None = None,
    ip: str | None = None,
) -> ASNInfo:
    """Normalize an ASN identifier and classify whether it belongs to hosting/cloud/simulated infra.

    Maps private/simulated ASNs (RFC 5398 / RFC 6996 / simulated labels) and major cloud
    ASNs (AWS AS16509, Hetzner AS24940, DigitalOcean AS14061, GCP AS15169, Azure AS8075,
    OVH AS16276, Linode AS63949, Vultr AS20473, etc.) to `is_hosting=True`.
    """
    org_clean = _decode_str(raw_org)
    org_lower = org_clean.lower()
    org_matches_hosting = any(kw in org_lower for kw in HOSTING_ORG_KEYWORDS)

    asn_str = _decode_str(raw_asn).upper()
    if asn_str.lower() in _EMPTY_SENTINELS or asn_str in ("0", "AS0"):
        return ASNInfo(
            number="AS0",
            org=org_clean or "Unknown",
            is_hosting=org_matches_hosting,
        )

    numeric_part = asn_str[2:].strip() if asn_str.startswith("AS") else asn_str
    if numeric_part.isdigit():
        asn_num = int(numeric_part)
        if asn_num <= 0:
            return ASNInfo(
                number="AS0",
                org=org_clean or "Unknown",
                is_hosting=org_matches_hosting,
            )
        canonical = f"AS{asn_num}"
        if asn_num in KNOWN_HOSTING_ASNS:
            return ASNInfo(
                number=canonical,
                org=org_clean or KNOWN_HOSTING_ASNS[asn_num],
                is_hosting=True,
            )
        if is_private_or_simulated_asn_number(asn_num):
            return ASNInfo(
                number=canonical,
                org=org_clean or "Private / Simulated ASN",
                is_hosting=True,
            )
        return ASNInfo(
            number=canonical,
            org=org_clean or f"AS{asn_num}",
            is_hosting=org_matches_hosting,
        )

    # Non-numeric / symbolic simulated ASN identifier (e.g. "AS_SIM_DC1" or "SIM-CLOUD")
    canonical_sym = asn_str if asn_str.startswith("AS") else f"AS_{asn_str}"
    is_sim = org_matches_hosting or any(tok in canonical_sym for tok in SIMULATED_ASN_TOKENS)
    return ASNInfo(
        number=canonical_sym[:64],
        org=org_clean or ("Simulated Hosting ASN" if is_sim else canonical_sym[:64]),
        is_hosting=is_sim,
    )


def looks_like_browser_ua(ua: str) -> bool:
    """Return True if User-Agent claims to be an interactive desktop/mobile browser."""
    if not ua:
        return False
    lowered = ua.lower()
    if "mozilla/5.0" not in lowered:
        return False
    if any(bot_tok in lowered for bot_tok in DECLARED_BOT_UA_TOKENS):
        return False
    return any(tok in lowered for tok in BROWSER_UA_TOKENS)


def is_trap_endpoint(path: str, reasons: Sequence[str] = ()) -> bool:
    """Detect whether a request hit the invisible crawler honeypot trap (/_ag/trap)."""
    base_path = path.split("?", 1)[0].rstrip("/")
    if base_path == "/_ag/trap" or base_path.startswith("/_ag/trap/"):
        return True
    for reason in reasons:
        r_low = reason.lower()
        if "trap" in r_low or "honeypot" in r_low:
            return True
    return False


def derive_edge_confidence(risk_score: float, agent_verified: bool) -> float:
    """Derive a calibrated [0.50, 0.99] confidence when not explicitly attached to an edge event."""
    if agent_verified:
        return 0.99
    score = _clamp(risk_score, 0.0, 1.0)
    # Distance from 0.5 maximum uncertainty scaled into [0.52, 0.98]
    return round(_clamp(0.52 + abs(score - 0.5) * 0.92, 0.50, 0.98), 4)


def parse_reasons_json(raw: Any) -> list[str]:
    """Safely parse reasons_json string or list into a clean list of reason strings."""
    if isinstance(raw, list):
        return [_decode_str(item) for item in raw if _decode_str(item)]
    s = _decode_str(raw)
    if not s:
        return []
    try:
        parsed = json.loads(s)
        if isinstance(parsed, list):
            return [_decode_str(item) for item in parsed if _decode_str(item)]
    except json.JSONDecodeError:
        pass
    return [part.strip() for part in s.split(",") if part.strip()]


def parse_policy_config(raw_policy: Mapping[Any, Any] | None) -> PolicyConfig:
    """Parse Redis ag:config:policy hash with safe bounds and defaults."""
    if not raw_policy:
        return PolicyConfig()
    decoded = {_decode_str(k): _decode_str(v) for k, v in raw_policy.items()}
    low = _clamp(_parse_float(decoded.get("ambiguous_low"), 0.40), 0.0, 1.0)
    high = _clamp(_parse_float(decoded.get("ambiguous_high"), 0.75), 0.0, 1.0)
    if low > high:
        low, high = 0.40, 0.75
    throttle = _clamp(_parse_float(decoded.get("throttle_threshold"), 0.62), 0.0, 1.0)
    block = _clamp(_parse_float(decoded.get("block_threshold"), 0.88), 0.0, 1.0)
    if throttle > block:
        throttle = min(throttle, block)
    tarpit_ms = max(0, _parse_int(decoded.get("tarpit_ms"), 350))
    shadow_mode = _parse_bool(decoded.get("shadow_mode"), False)
    return PolicyConfig(
        shadow_mode=shadow_mode,
        ambiguous_low=low,
        ambiguous_high=high,
        throttle_threshold=throttle,
        block_threshold=block,
        tarpit_ms=tarpit_ms,
    )


def normalize_stream_event(
    raw_fields: Mapping[Any, Any],
    stream_msg_id: str = "",
    now_ms: int | None = None,
) -> NormalizedEvent | None:
    """Normalize a raw Redis Stream entry from ag:events into a NormalizedEvent.

    Returns None if the entry has neither a session_id nor an ip to anchor a session.
    """
    decoded: dict[str, Any] = {_decode_str(k): v for k, v in raw_fields.items()}

    ip = _clean_optional_id(decoded.get("ip"), max_len=64)
    session_id = _clean_optional_id(decoded.get("session_id"), max_len=128)
    if not session_id:
        if not ip:
            return None
        digest = hashlib.sha256(ip.encode("utf-8")).hexdigest()[:12]
        session_id = f"ses_ip_{digest}"

    current_ms = now_ms if now_ms is not None else int(time.time() * 1000)
    ts_ms = _parse_int(decoded.get("ts_ms"), current_ms)
    if ts_ms <= 0:
        ts_ms = current_ms

    event_type = _decode_str(decoded.get("event_type")).lower()
    if event_type not in ("http", "telemetry"):
        event_type = "http"

    site_id = _clean_optional_id(decoded.get("site_id"), max_len=128) or "demo.agendetect.com"
    event_id = _clean_optional_id(decoded.get("event_id"), max_len=128)
    if not event_id:
        seed = stream_msg_id or f"{session_id}:{ts_ms}:{decoded.get('path', '')}"
        event_id = f"evt_{hashlib.sha1(seed.encode('utf-8')).hexdigest()[:16]}"

    asn_info = classify_asn(
        raw_asn=_decode_str(decoded.get("asn")),
        raw_org=_decode_str(decoded.get("asn_org")),
        ip=ip,
    )

    ja4 = _clean_optional_id(decoded.get("ja4"), max_len=128)
    device_fp = _clean_optional_id(decoded.get("device_fp"), max_len=128)
    software_gl = _parse_bool(decoded.get("software_gl"), False)
    webgl_renderer = _decode_str(decoded.get("webgl_renderer"))[:160]
    if not webgl_renderer and device_fp:
        webgl_renderer = "Software WebGL" if software_gl else "Hardware WebGL"

    agent_id = _clean_optional_id(decoded.get("agent_id"), max_len=128)
    agent_operator = _decode_str(decoded.get("agent_operator"))[:128]
    agent_purpose = _decode_str(decoded.get("agent_purpose"))[:128]
    agent_verified = _parse_bool(decoded.get("agent_verified"), False)
    agent_max_rps = max(0, _parse_int(decoded.get("agent_max_rps"), 0))
    ua = _decode_str(decoded.get("ua"))[:512]
    agent_name = _decode_str(decoded.get("agent_name"))[:128]
    if agent_id and not agent_name:
        agent_name = ua[:128] if ua else agent_id

    default_method = "POST" if event_type == "telemetry" else "GET"
    method = (_decode_str(decoded.get("method")).upper() or default_method)[:16]

    raw_path = _decode_str(decoded.get("path"))
    if not raw_path:
        path = "/_ag/telemetry" if event_type == "telemetry" else "/"
    else:
        path = (raw_path if raw_path.startswith("/") else f"/{raw_path}")[:256]

    reasons = parse_reasons_json(decoded.get("reasons_json"))
    trap = is_trap_endpoint(path, reasons)

    default_status = 202 if event_type == "telemetry" else 200
    status = _parse_int(decoded.get("status"), default_status)
    edge_latency_us = max(0, _parse_int(decoded.get("edge_latency_us"), 0))

    default_risk = 0.05 if agent_verified else (0.95 if trap else 0.15)
    risk_score = round(_clamp(_parse_float(decoded.get("risk_score"), default_risk), 0.0, 1.0), 4)
    if trap and risk_score < 0.95:
        risk_score = 0.95

    raw_conf = _decode_str(decoded.get("confidence"))
    if raw_conf:
        confidence = round(_clamp(_parse_float(raw_conf, 0.8), 0.0, 1.0), 4)
    else:
        confidence = derive_edge_confidence(risk_score, agent_verified)

    classification = _decode_str(decoded.get("classification")).lower()
    if classification not in VALID_CLASSIFICATIONS:
        if agent_verified:
            classification = "verified_agent"
        elif risk_score >= 0.40:
            classification = "unverified_agent"
        else:
            classification = "human"

    action = _decode_str(decoded.get("action")).upper()
    if action not in VALID_ACTIONS:
        action = "ALLOW"
    intended_action = _decode_str(decoded.get("intended_action")).upper()
    if intended_action not in VALID_ACTIONS:
        intended_action = action

    shadow_mode = _parse_bool(decoded.get("shadow_mode"), False)

    raw_pe = _decode_str(decoded.get("pointer_entropy"))
    pointer_entropy = max(0.0, _parse_float(raw_pe, 0.0))
    has_pointer_entropy = event_type == "telemetry" or (bool(raw_pe) and pointer_entropy > 0.0)
    scroll_entropy = max(0.0, _parse_float(decoded.get("scroll_entropy"), 0.0))
    webdriver = _parse_bool(decoded.get("webdriver"), False)

    return NormalizedEvent(
        event_id=event_id,
        ts_ms=ts_ms,
        event_type=event_type,
        site_id=site_id,
        session_id=session_id,
        ip=ip,
        asn=asn_info.number,
        asn_org=asn_info.org,
        asn_is_hosting=asn_info.is_hosting,
        ja4=ja4,
        device_fp=device_fp,
        webgl_renderer=webgl_renderer,
        agent_id=agent_id,
        agent_operator=agent_operator,
        agent_name=agent_name,
        agent_purpose=agent_purpose,
        agent_max_rps=agent_max_rps,
        agent_verified=agent_verified,
        method=method,
        path=path,
        is_trap=trap,
        status=status,
        edge_latency_us=edge_latency_us,
        risk_score=risk_score,
        confidence=confidence,
        classification=classification,
        action=action,
        intended_action=intended_action,
        shadow_mode=shadow_mode,
        ua=ua,
        is_browser_ua=looks_like_browser_ua(ua),
        pointer_entropy=pointer_entropy,
        has_pointer_entropy=has_pointer_entropy,
        scroll_entropy=scroll_entropy,
        webdriver=webdriver,
        software_gl=software_gl,
        reasons=reasons,
    )


def build_cypher_batches(
    events: Sequence[NormalizedEvent],
) -> dict[str, list[dict[str, Any]]]:
    """Partition normalized events into parameterized batches for Memgraph UNWIND queries."""
    core = [ev.to_cypher_dict() for ev in events]
    return {
        "core": core,
        "ip": [d for d in core if d["ip"]],
        "ja4": [d for d in core if d["ja4"]],
        "device": [d for d in core if d["device_fp"]],
        "agent": [d for d in core if d["agent_id"]],
        "http_hits": [d for d in core if d["event_type"] == "http" and d["path"]],
    }
