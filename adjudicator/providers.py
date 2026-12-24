"""Multi-provider Tier 3 LLM adapters (Ollama, OpenAI, Anthropic, Gemini) + Bayesian fallback."""

from __future__ import annotations

from dataclasses import dataclass
import json
import logging
import math
import os
import re
import time
from typing import Any

import httpx

from adjudicator.context_builder import SessionAdjudicationContext
from adjudicator.schemas import (
    AdjudicationVerdict,
    GovernanceAction,
    TrafficClassification,
    gemini_response_schema,
    openai_strict_json_schema,
)

logger = logging.getLogger("adjudicator.providers")

SYSTEM_PROMPT = """You are AgenDetect Tier 3 Async Traffic Adjudicator.
Given a session's HTTP traversal sequence, inter-request timing statistics, JS telemetry entropy, and 2-hop Memgraph Knowledge Graph neighborhood, classify the session into strictly one of:
- "human": Real human browser (organic pointer_entropy > 1.2, irregular think times, coherent browser UA + residential/ISP ASN, webdriver=false, software_gl=false, low cross-IP JA4 fan-out). Recommended action: "ALLOW".
- "verified_agent": Cryptographically verified self-identifying agent (agent_identity_claim.verified == true). Recommended action: "ALLOW" if within max_rps, else "THROTTLE".
- "unverified_agent": Automated or stealth agent spoofing a browser UA or omitting Agent-Identity (e.g. semi-regular 150-600ms inter-request cadence with low CV, missing JS telemetry across >=3 page hits, low pointer_entropy < 0.45, software_gl=true, webdriver=true, hosting ASN with desktop UA, or honeypot trap hit). Choose "SERVE_LITE" for polite/ambiguous content readers, "CHALLENGE" when browser headers lack JS beacon verification, "THROTTLE" for sustained automated crawling, or "BLOCK" for honeypot traps / webdriver evasion.
- "scraper_swarm": Session belonging to a distributed rotating-IP scraper cluster (JA4 or DeviceFingerprint shared across >=4 other distinct IPs, especially datacenter/hosting ASNs enumerating /catalog?page=* or /api/*). Recommended action: "BLOCK" or "THROTTLE".

Requirements for JSON output:
1. reasoning: Concise 1-2 sentence technical rationale citing exact metrics (delta mean/std ms, pointer_entropy, ASN/hosting, JA4/device shared IP count).
2. rule_hint: Actionable compact rule string formatted as "<action>:<scope>:<target>[:<param>]", e.g. "throttle:ja4:ja4_h2_9a4c:rps=2", "serve_lite:session:ambiguous_reader", "block:ja4:ja4_h2_t13_swarm_alpha", or "allow:session:human_verified".
3. Output ONLY valid JSON conforming to the requested schema."""


@dataclass
class ProviderCallMeta:
    provider: str
    model: str
    latency_ms: int
    used_fallback: bool = False
    fallback_reason: str = ""


def _strip_json_fences(raw_text: str) -> str:
    cleaned = raw_text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.IGNORECASE)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    return cleaned.strip()


def _parse_verdict_json(raw: str | dict[str, Any]) -> AdjudicationVerdict:
    if isinstance(raw, dict):
        return AdjudicationVerdict.model_validate(raw)
    cleaned = _strip_json_fences(raw)
    # Handle any stray leading/trailing prose around a JSON object
    if not cleaned.startswith("{"):
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start != -1 and end != -1 and end > start:
            cleaned = cleaned[start : end + 1]
    return AdjudicationVerdict.model_validate_json(cleaned)


_NON_CHAT_MODEL_PATTERNS = (
    "embed",
    "nomic-embed",
    "mxbai-embed",
    "bge-",
    "all-minilm",
    "rerank",
    "whisper",
    "clip",
    "llava-phi",
)


def parse_parameter_billions(model_entry: dict[str, Any]) -> float | None:
    """Estimate parameter size in billions from Ollama /api/tags entry."""
    details = model_entry.get("details") or {}
    param_str = str(details.get("parameter_size") or "").strip().upper()
    if param_str:
        m_b = re.match(r"^(\d+(?:\.\d+)?)\s*B$", param_str)
        if m_b:
            return float(m_b.group(1))
        m_m = re.match(r"^(\d+(?:\.\d+)?)\s*M$", param_str)
        if m_m:
            return float(m_m.group(1)) / 1000.0

    name = str(model_entry.get("name") or model_entry.get("model") or "").lower()
    m_tag = re.search(r"[:\-_](\d+(?:\.\d+)?)b\b", name)
    if m_tag:
        return float(m_tag.group(1))
    m_tag_m = re.search(r"[:\-_](\d+(?:\.\d+)?)m\b", name)
    if m_tag_m:
        return float(m_tag_m.group(1)) / 1000.0

    size_bytes = model_entry.get("size")
    if isinstance(size_bytes, (int, float)) and size_bytes > 0:
        # Typical Q4_K_M quantization uses ~0.62-0.75 GB per billion parameters
        return round(float(size_bytes) / (0.68 * (1024**3)), 2)

    return None


def select_ollama_model_from_tags(
    tags_payload: dict[str, Any],
    preferred_model: str = "gemma4:12b",
    fallback_model: str = "llama3.1:8b",
    max_param_b: float = 26.0,
) -> str | None:
    """Select preferred -> fallback -> smallest fast chat model (<= 26B) from /api/tags."""
    models = tags_payload.get("models")
    if not isinstance(models, list) or not models:
        return None

    installed_names: list[str] = []
    for entry in models:
        if isinstance(entry, dict):
            name = str(entry.get("name") or entry.get("model") or "").strip()
            if name:
                installed_names.append(name)

    def _find_match(target: str) -> str | None:
        if not target:
            return None
        t_low = target.lower()
        for inst in installed_names:
            if inst.lower() == t_low:
                return inst
        # Match bare name vs :latest
        if ":" not in t_low:
            for inst in installed_names:
                if inst.lower() == f"{t_low}:latest":
                    return inst
        return None

    hit_pref = _find_match(preferred_model)
    if hit_pref:
        return hit_pref

    hit_fb = _find_match(fallback_model)
    if hit_fb:
        return hit_fb

    candidates: list[tuple[float, int, str]] = []
    for entry in models:
        if not isinstance(entry, dict):
            continue
        name = str(entry.get("name") or entry.get("model") or "").strip()
        if not name:
            continue
        low_name = name.lower()
        if any(pat in low_name for pat in _NON_CHAT_MODEL_PATTERNS):
            continue
        family = str((entry.get("details") or {}).get("family") or "").lower()
        if "bert" in family or "nomic-bert" in family:
            continue

        param_b = parse_parameter_billions(entry)
        size_bytes = int(entry.get("size") or 0)
        if param_b is not None:
            if param_b <= max_param_b:
                candidates.append((param_b, size_bytes, name))
        elif size_bytes == 0 or size_bytes <= int(max_param_b * 0.8 * (1024**3)):
            candidates.append((12.0, size_bytes, name))

    if not candidates:
        return None

    candidates.sort(key=lambda item: (item[0], item[1], item[2]))
    return candidates[0][2]


class BayesianHeuristicAdjudicator:
    """Deterministic expert Bayesian-heuristic fallback so Tier 3 never stalls."""

    MODEL_NAME = "bayesian-heuristic-v1"

    @classmethod
    def adjudicate(cls, ctx: SessionAdjudicationContext) -> AdjudicationVerdict:
        # 1. Cryptographically verified self-identifying agent
        if ctx.agent_verified and ctx.agent_id:
            est_rps = 0.0
            if (
                ctx.traversal.delta_mean_ms
                and ctx.traversal.delta_mean_ms > 0
                and ctx.traversal.sampled_hits >= 2
            ):
                est_rps = 1000.0 / ctx.traversal.delta_mean_ms
            over_limit = (
                ctx.agent_max_rps is not None
                and est_rps > float(ctx.agent_max_rps) * 1.15
            )
            action: GovernanceAction = "THROTTLE" if over_limit else "ALLOW"
            rule = (
                f"throttle:agent:{ctx.agent_id}:rps={ctx.agent_max_rps}"
                if over_limit
                else f"allow:agent:{ctx.agent_id}"
            )
            reason = (
                f"Verified Ed25519 AgentIdentity '{ctx.agent_id}' ({ctx.agent_operator or 'registered operator'}) "
                f"across {max(ctx.request_count, ctx.traversal.sampled_hits)} hits "
                f"(mean delta {ctx.traversal.delta_mean_ms or 'n/a'}ms, max_rps={ctx.agent_max_rps or 'default'})."
            )
            return AdjudicationVerdict(
                classification="verified_agent",
                confidence=0.96,
                reasoning=reason,
                rule_hint=rule,
                recommended_action=action,
            )

        # 2. Compute log-likelihood scores across remaining 3 classes
        scores: dict[TrafficClassification, float] = {
            "human": 0.0,
            "unverified_agent": 0.15,  # Slight prior because session entered ambiguous middle band
            "scraper_swarm": -1.2,
            "verified_agent": -4.0,
        }
        evidence: list[str] = []

        # Knowledge graph JA4 / Device fan-out across distinct IPs
        max_shared_ips = max(ctx.ja4_shared_other_ips, ctx.device_shared_other_ips)
        if max_shared_ips >= 8:
            scores["scraper_swarm"] += 3.8
            scores["human"] -= 2.5
            fp_label = (
                f"JA4 {ctx.ja4_hash} shared by {ctx.ja4_shared_other_ips + 1} distinct IPs"
                if ctx.ja4_shared_other_ips >= ctx.device_shared_other_ips
                else f"DeviceFP {ctx.device_fp} shared by {ctx.device_shared_other_ips + 1} distinct IPs"
            )
            evidence.append(fp_label)
        elif max_shared_ips >= 4:
            scores["scraper_swarm"] += 2.4
            scores["unverified_agent"] += 0.7
            scores["human"] -= 1.6
            evidence.append(
                f"fingerprint fan-out across {max_shared_ips + 1} distinct IPs (JA4={ctx.ja4_hash or 'n/a'})"
            )

        if ctx.cluster_id:
            scores["scraper_swarm"] += 1.6
            evidence.append(f"active KG cluster {ctx.cluster_id}")

        # ASN & hosting indicators
        if ctx.asn_is_hosting is True:
            scores["unverified_agent"] += 0.95
            scores["scraper_swarm"] += 0.85
            scores["human"] -= 1.1
            evidence.append(f"hosting ASN {ctx.asn_number or ''} ({ctx.asn_org or 'datacenter'})".strip())
        elif ctx.asn_is_hosting is False:
            scores["human"] += 0.85
            evidence.append(f"residential ISP {ctx.asn_number or ''} ({ctx.asn_org or 'ISP'})".strip())

        # Honeypot trap & headless/webdriver automation artifacts
        if ctx.traversal.trap_hits > 0:
            scores["unverified_agent"] += 3.6
            scores["human"] -= 3.5
            evidence.append(f"hit crawler honeypot /_ag/trap ({ctx.traversal.trap_hits}x)")

        ua_low = (ctx.ua or "").lower()
        if any(
            tok in ua_low
            for tok in ("headlesschrome", "python-httpx", "python-requests", "curl/", "go-http-client", "playwright")
        ):
            scores["unverified_agent"] += 2.5
            scores["human"] -= 2.8
            evidence.append(f"automation UA '{ctx.ua[:48]}'")

        if ctx.webdriver is True:
            scores["unverified_agent"] += 2.6
            scores["human"] -= 2.8
            evidence.append("navigator.webdriver=true")

        if ctx.device_software_gl is True:
            scores["unverified_agent"] += 1.25
            scores["scraper_swarm"] += 0.65
            scores["human"] -= 1.2
            evidence.append(
                f"software WebGL renderer ({ctx.device_webgl_renderer or 'SwiftShader'})"
            )

        # Pointer & scroll telemetry entropy
        if ctx.pointer_entropy is not None:
            if ctx.pointer_entropy >= 1.8:
                scores["human"] += 2.1
                scores["unverified_agent"] -= 1.1
                evidence.append(f"high pointer_entropy={ctx.pointer_entropy:.2f}")
            elif ctx.pointer_entropy < 0.45:
                scores["unverified_agent"] += 1.45
                scores["human"] -= 1.3
                evidence.append(f"low pointer_entropy={ctx.pointer_entropy:.2f}")
            else:
                scores["human"] += 0.4
                evidence.append(f"moderate pointer_entropy={ctx.pointer_entropy:.2f}")
        elif max(ctx.request_count, ctx.traversal.sampled_hits) >= 3:
            scores["unverified_agent"] += 0.95
            scores["human"] -= 0.75
            evidence.append(
                f"omitted JS telemetry beacon across {max(ctx.request_count, ctx.traversal.sampled_hits)} requests"
            )

        # Traversal timing cadence
        mean_ms = ctx.traversal.delta_mean_ms
        std_ms = ctx.traversal.delta_std_ms
        cv = ctx.traversal.delta_cv
        if mean_ms is not None and ctx.traversal.sampled_hits >= 3:
            if mean_ms < 650 and (cv is not None and cv < 0.45):
                scores["unverified_agent"] += 1.45
                scores["scraper_swarm"] += 0.55
                scores["human"] -= 1.35
                evidence.append(
                    f"semi-regular robotic cadence (mean={mean_ms:.0f}ms, std={std_ms or 0:.0f}ms, cv={cv:.2f})"
                )
            elif mean_ms >= 1100 and (cv is None or cv >= 0.35):
                scores["human"] += 1.05
                evidence.append(
                    f"organic think-time cadence (mean={mean_ms:.0f}ms, std={std_ms or 0:.0f}ms)"
                )
            elif mean_ms < 250:
                scores["unverified_agent"] += 1.6
                scores["human"] -= 1.6
                evidence.append(f"high-frequency burst (mean delta={mean_ms:.0f}ms)")

        if ctx.traversal.catalog_or_api_hits >= 3 and max_shared_ips >= 4:
            scores["scraper_swarm"] += 0.9
            evidence.append(
                f"systematic catalog/API scraping ({ctx.traversal.catalog_or_api_hits} endpoints)"
            )

        # Neighbor KG verdicts
        for nv in ctx.neighbor_verdicts:
            lbl = nv.get("label")
            cnt = int(nv.get("session_count") or 1)
            weight = min(1.2, 0.35 * cnt)
            if lbl == "scraper_swarm":
                scores["scraper_swarm"] += weight
            elif lbl == "unverified_agent":
                scores["unverified_agent"] += weight * 0.8
            elif lbl == "human":
                scores["human"] += weight * 0.5

        # Softmax posterior calibration
        relevant: list[TrafficClassification] = [
            "human",
            "unverified_agent",
            "scraper_swarm",
        ]
        max_logit = max(scores[c] for c in relevant)
        exps = {c: math.exp(scores[c] - max_logit) for c in relevant}
        total_exp = sum(exps.values())
        probs = {c: exps[c] / total_exp for c in relevant}

        winner: TrafficClassification = max(relevant, key=lambda c: probs[c])
        confidence = round(min(0.98, max(0.54, probs[winner])), 3)

        summary_bits = ", ".join(evidence[:4]) if evidence else f"tier1/2 risk={ctx.risk_score:.2f}"

        if winner == "scraper_swarm":
            target_fp = ctx.ja4_hash or ctx.device_fp or ctx.ip or ctx.session_id
            scope = "ja4" if ctx.ja4_hash else ("device" if ctx.device_fp else "ip")
            if max_shared_ips >= 6 or ctx.asn_is_hosting:
                rec_action: GovernanceAction = "BLOCK"
                rule_hint = f"block:{scope}:{target_fp}"
            else:
                rec_action = "THROTTLE"
                rule_hint = f"throttle:{scope}:{target_fp}:rps=1"
            reasoning = (
                f"Coordinated scraper swarm signature: {summary_bits} "
                f"across {ctx.traversal.sampled_hits} sampled traversal hits."
            )
        elif winner == "unverified_agent":
            if ctx.traversal.trap_hits > 0 or ctx.webdriver is True:
                rec_action = "BLOCK"
                target = ctx.ip or ctx.session_id
                rule_hint = f"block:ip:{target}"
            elif not ctx.has_telemetry and ctx.asn_is_hosting is not True:
                rec_action = "CHALLENGE"
                rule_hint = f"challenge:session:{ctx.session_id}"
            elif mean_ms is not None and mean_ms >= 240 and ctx.risk_score <= 0.66:
                rec_action = "SERVE_LITE"
                rule_hint = f"serve_lite:session:{ctx.session_id}"
            else:
                rec_action = "THROTTLE"
                target_ja4 = ctx.ja4_hash or ctx.session_id
                scope = "ja4" if ctx.ja4_hash else "session"
                rule_hint = f"throttle:{scope}:{target_ja4}:rps=2"
            reasoning = (
                f"Unverified automated session without signed Agent-Identity: {summary_bits}."
            )
        else:
            rec_action = "ALLOW"
            rule_hint = "allow:session:human_verified"
            reasoning = f"Consistent human browsing profile: {summary_bits}."

        return AdjudicationVerdict(
            classification=winner,
            confidence=confidence,
            reasoning=reasoning[:980],
            rule_hint=rule_hint[:195],
            recommended_action=rec_action,
        )


class AdjudicatorProvider:
    """Unified Tier 3 LLM provider supporting Ollama, OpenAI, Anthropic, Gemini + fallback."""

    def __init__(
        self,
        provider: str | None = None,
        ollama_base_url: str | None = None,
        ollama_model: str | None = None,
        ollama_fallback_model: str | None = None,
        openai_api_key: str | None = None,
        openai_model: str | None = None,
        anthropic_api_key: str | None = None,
        anthropic_model: str | None = None,
        gemini_api_key: str | None = None,
        gemini_model: str | None = None,
        timeout_sec: float | None = None,
        http_client: httpx.Client | None = None,
    ) -> None:
        self.provider = (
            provider or os.getenv("LLM_PROVIDER", "ollama")
        ).strip().lower()
        self.ollama_base_url = (
            ollama_base_url
            or os.getenv("OLLAMA_BASE_URL", "http://host.docker.internal:11434")
        ).rstrip("/")
        self.ollama_preferred_model = (
            ollama_model or os.getenv("OLLAMA_MODEL", "gemma4:12b")
        ).strip()
        self.ollama_fallback_model = (
            ollama_fallback_model
            or os.getenv("OLLAMA_FALLBACK_MODEL", "llama3.1:8b")
        ).strip()

        self.openai_api_key = (
            openai_api_key if openai_api_key is not None else os.getenv("OPENAI_API_KEY", "")
        ).strip()
        self.openai_model = (
            openai_model or os.getenv("OPENAI_MODEL", "gpt-4o-mini")
        ).strip()

        self.anthropic_api_key = (
            anthropic_api_key
            if anthropic_api_key is not None
            else os.getenv("ANTHROPIC_API_KEY", "")
        ).strip()
        self.anthropic_model = (
            anthropic_model
            or os.getenv("ANTHROPIC_MODEL", "claude-3-5-haiku-latest")
        ).strip()

        self.gemini_api_key = (
            gemini_api_key if gemini_api_key is not None else os.getenv("GEMINI_API_KEY", "")
        ).strip()
        self.gemini_model = (
            gemini_model or os.getenv("GEMINI_MODEL", "gemini-2.5-flash")
        ).strip()

        self.timeout_sec = float(
            timeout_sec or os.getenv("LLM_TIMEOUT_SEC", "12.0")
        )
        self._client = http_client or httpx.Client(timeout=self.timeout_sec)
        self._resolved_ollama_model: str | None = None
        self._ollama_tags_checked: bool = False

        if self.provider == "ollama":
            self.refresh_ollama_model()

    def close(self) -> None:
        try:
            self._client.close()
        except Exception:
            pass

    def refresh_ollama_model(self) -> str | None:
        """Query Ollama /api/tags once (or on model-not-found refresh) to pick active model."""
        self._ollama_tags_checked = True
        try:
            resp = self._client.get(
                f"{self.ollama_base_url}/api/tags",
                timeout=min(4.0, self.timeout_sec),
            )
            resp.raise_for_status()
            tags_data = resp.json()
            chosen = select_ollama_model_from_tags(
                tags_data,
                preferred_model=self.ollama_preferred_model,
                fallback_model=self.ollama_fallback_model,
                max_param_b=26.0,
            )
            if chosen:
                self._resolved_ollama_model = chosen
                logger.info(
                    "Resolved Ollama model '%s' from %s/api/tags",
                    chosen,
                    self.ollama_base_url,
                )
            else:
                logger.warning(
                    "No suitable <=26B chat model found in %s/api/tags; defaulting to '%s'",
                    self.ollama_base_url,
                    self.ollama_preferred_model,
                )
                self._resolved_ollama_model = self.ollama_preferred_model
            return self._resolved_ollama_model
        except Exception as exc:
            logger.warning(
                "Ollama /api/tags check at %s failed (%s); will attempt '%s' or Bayesian fallback",
                self.ollama_base_url,
                exc,
                self.ollama_preferred_model,
            )
            return None

    @staticmethod
    def build_user_prompt(ctx: SessionAdjudicationContext) -> str:
        compact_json = json.dumps(ctx.to_prompt_dict(), separators=(",", ":"))
        return f"Adjudicate this ambiguous middle-band session context:\n{compact_json}"

    def adjudicate(
        self, ctx: SessionAdjudicationContext
    ) -> tuple[AdjudicationVerdict, ProviderCallMeta]:
        start_ns = time.perf_counter_ns()

        if self.provider in ("heuristic", "fallback", "bayesian"):
            verdict = BayesianHeuristicAdjudicator.adjudicate(ctx)
            elapsed_ms = max(1, int((time.perf_counter_ns() - start_ns) / 1_000_000))
            return verdict, ProviderCallMeta(
                provider="bayesian_fallback",
                model=BayesianHeuristicAdjudicator.MODEL_NAME,
                latency_ms=elapsed_ms,
                used_fallback=False,
            )

        try:
            if self.provider == "ollama":
                verdict, model_used = self._call_ollama(ctx)
            elif self.provider == "openai":
                verdict, model_used = self._call_openai(ctx)
            elif self.provider == "anthropic":
                verdict, model_used = self._call_anthropic(ctx)
            elif self.provider == "gemini":
                verdict, model_used = self._call_gemini(ctx)
            else:
                raise ValueError(f"Unsupported LLM_PROVIDER '{self.provider}'")

            elapsed_ms = max(1, int((time.perf_counter_ns() - start_ns) / 1_000_000))
            return verdict, ProviderCallMeta(
                provider=self.provider,
                model=model_used,
                latency_ms=elapsed_ms,
                used_fallback=False,
            )
        except Exception as exc:
            logger.warning(
                "LLM provider '%s' failed for session=%s (%s); engaging Expert Bayesian-Heuristic Fallback",
                self.provider,
                ctx.session_id,
                exc,
            )
            verdict = BayesianHeuristicAdjudicator.adjudicate(ctx)
            elapsed_ms = max(1, int((time.perf_counter_ns() - start_ns) / 1_000_000))
            return verdict, ProviderCallMeta(
                provider="bayesian_fallback",
                model=BayesianHeuristicAdjudicator.MODEL_NAME,
                latency_ms=elapsed_ms,
                used_fallback=True,
                fallback_reason=str(exc)[:200],
            )

    def _call_ollama(
        self, ctx: SessionAdjudicationContext
    ) -> tuple[AdjudicationVerdict, str]:
        if not self._ollama_tags_checked or not self._resolved_ollama_model:
            self.refresh_ollama_model()
        model_name = self._resolved_ollama_model or self.ollama_preferred_model
        user_prompt = self.build_user_prompt(ctx)

        for attempt in range(2):
            payload = {
                "model": model_name,
                "messages": [
                    {"role": "system", "content": SYSTEM_PROMPT},
                    {"role": "user", "content": user_prompt},
                ],
                "stream": False,
                "think": False,
                "options": {
                    "temperature": 0.1,
                    "num_predict": 320,
                },
                "format": AdjudicationVerdict.model_json_schema(),
            }
            resp = self._client.post(
                f"{self.ollama_base_url}/api/chat",
                json=payload,
                timeout=self.timeout_sec,
            )
            if resp.status_code == 404 and attempt == 0:
                refreshed = self.refresh_ollama_model()
                if refreshed and refreshed != model_name:
                    model_name = refreshed
                    continue
            resp.raise_for_status()
            body = resp.json()
            if isinstance(body, dict) and "error" in body:
                if "not found" in str(body["error"]).lower() and attempt == 0:
                    refreshed = self.refresh_ollama_model()
                    if refreshed and refreshed != model_name:
                        model_name = refreshed
                        continue
                raise RuntimeError(f"Ollama error: {body['error']}")

            content = ((body.get("message") or {}).get("content")) or body.get(
                "response", ""
            )
            if not content:
                raise RuntimeError("Ollama returned empty message.content")
            return _parse_verdict_json(content), model_name

        raise RuntimeError(f"Ollama model '{model_name}' unavailable after refresh")

    def _call_openai(
        self, ctx: SessionAdjudicationContext
    ) -> tuple[AdjudicationVerdict, str]:
        if not self.openai_api_key:
            raise RuntimeError("OPENAI_API_KEY is not configured")
        payload = {
            "model": self.openai_model,
            "temperature": 0.1,
            "max_tokens": 320,
            "messages": [
                {"role": "system", "content": SYSTEM_PROMPT},
                {"role": "user", "content": self.build_user_prompt(ctx)},
            ],
            "response_format": {
                "type": "json_schema",
                "json_schema": {
                    "name": "adjudication_verdict",
                    "strict": True,
                    "schema": openai_strict_json_schema(),
                },
            },
        }
        resp = self._client.post(
            "https://api.openai.com/v1/chat/completions",
            headers={
                "Authorization": f"Bearer {self.openai_api_key}",
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=self.timeout_sec,
        )
        resp.raise_for_status()
        data = resp.json()
        content = data["choices"][0]["message"]["content"]
        return _parse_verdict_json(content), self.openai_model

    def _call_anthropic(
        self, ctx: SessionAdjudicationContext
    ) -> tuple[AdjudicationVerdict, str]:
        if not self.anthropic_api_key:
            raise RuntimeError("ANTHROPIC_API_KEY is not configured")
        payload = {
            "model": self.anthropic_model,
            "max_tokens": 350,
            "temperature": 0.1,
            "system": SYSTEM_PROMPT,
            "messages": [
                {"role": "user", "content": self.build_user_prompt(ctx)},
            ],
            "tools": [
                {
                    "name": "emit_adjudication_verdict",
                    "description": "Emit structured Tier 3 traffic adjudication verdict.",
                    "input_schema": AdjudicationVerdict.model_json_schema(),
                }
            ],
            "tool_choice": {
                "type": "tool",
                "name": "emit_adjudication_verdict",
            },
        }
        resp = self._client.post(
            "https://api.anthropic.com/v1/messages",
            headers={
                "x-api-key": self.anthropic_api_key,
                "anthropic-version": "2023-06-01",
                "content-type": "application/json",
            },
            json=payload,
            timeout=self.timeout_sec,
        )
        resp.raise_for_status()
        data = resp.json()
        for block in data.get("content") or []:
            if isinstance(block, dict):
                if block.get("type") == "tool_use" and isinstance(
                    block.get("input"), dict
                ):
                    return _parse_verdict_json(block["input"]), self.anthropic_model
                if block.get("type") == "text" and block.get("text"):
                    return _parse_verdict_json(block["text"]), self.anthropic_model
        raise RuntimeError("Anthropic response did not contain tool_use or JSON text")

    def _call_gemini(
        self, ctx: SessionAdjudicationContext
    ) -> tuple[AdjudicationVerdict, str]:
        if not self.gemini_api_key:
            raise RuntimeError("GEMINI_API_KEY is not configured")
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{self.gemini_model}:generateContent"
        payload = {
            "systemInstruction": {"parts": [{"text": SYSTEM_PROMPT}]},
            "contents": [
                {
                    "role": "user",
                    "parts": [{"text": self.build_user_prompt(ctx)}],
                }
            ],
            "generationConfig": {
                "temperature": 0.1,
                "maxOutputTokens": 350,
                "responseMimeType": "application/json",
                "responseSchema": gemini_response_schema(),
            },
        }
        resp = self._client.post(
            url,
            headers={
                "x-goog-api-key": self.gemini_api_key,
                "Content-Type": "application/json",
            },
            json=payload,
            timeout=self.timeout_sec,
        )
        resp.raise_for_status()
        data = resp.json()
        parts = (
            ((data.get("candidates") or [{}])[0].get("content") or {}).get("parts")
            or []
        )
        for part in parts:
            if isinstance(part, dict) and part.get("text"):
                return _parse_verdict_json(part["text"]), self.gemini_model
        raise RuntimeError("Gemini response contained no candidate text")
