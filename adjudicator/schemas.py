"""Strict Pydantic schemas and score calibration for Tier 3 LLM Adjudicator."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field

TrafficClassification = Literal[
    "human",
    "verified_agent",
    "unverified_agent",
    "scraper_swarm",
]

GovernanceAction = Literal[
    "ALLOW",
    "SERVE_LITE",
    "THROTTLE",
    "CHALLENGE",
    "BLOCK",
]


class AdjudicationVerdict(BaseModel):
    """Structured Tier 3 adjudication output enforced via JSON Schema."""

    model_config = ConfigDict(extra="forbid")

    classification: TrafficClassification = Field(
        ...,
        description="Traffic class assigned after evaluating traversal cadence, telemetry entropy, and KG neighborhood.",
    )
    confidence: float = Field(
        ...,
        ge=0.0,
        le=1.0,
        description="Posterior confidence score between 0.0 and 1.0.",
    )
    reasoning: str = Field(
        ...,
        min_length=8,
        max_length=1000,
        description="Concise technical explanation citing traversal timing, telemetry entropy, headers, and KG neighborhood.",
    )
    rule_hint: str = Field(
        ...,
        min_length=3,
        max_length=200,
        description='Actionable rule hint, e.g. "throttle:ja4:ja4_h2_9a4c:rps=2" or "allow:session:human_verified".',
    )
    recommended_action: GovernanceAction = Field(
        ...,
        description="Governance action to enforce in the Tier 1 Edge hot cache.",
    )


def openai_strict_json_schema() -> dict[str, Any]:
    """Return an OpenAI-strict-mode compatible JSON schema for AdjudicationVerdict."""
    raw = AdjudicationVerdict.model_json_schema()
    properties: dict[str, Any] = {}
    for key, prop in raw.get("properties", {}).items():
        cleaned = {
            k: v
            for k, v in prop.items()
            if k in ("type", "enum", "description")
        }
        properties[key] = cleaned
    return {
        "type": "object",
        "additionalProperties": False,
        "properties": properties,
        "required": list(properties.keys()),
    }


def gemini_response_schema() -> dict[str, Any]:
    """Return a Gemini REST responseSchema compatible object for AdjudicationVerdict."""
    raw = AdjudicationVerdict.model_json_schema()
    properties: dict[str, Any] = {}
    for key, prop in raw.get("properties", {}).items():
        prop_type = str(prop.get("type", "string")).upper()
        entry: dict[str, Any] = {"type": prop_type}
        if "description" in prop:
            entry["description"] = prop["description"]
        if "enum" in prop:
            entry["enum"] = prop["enum"]
        properties[key] = entry
    return {
        "type": "OBJECT",
        "properties": properties,
        "required": list(properties.keys()),
    }


def calibrate_risk_score(verdict: AdjudicationVerdict) -> float:
    """Map classification + confidence + recommended_action to a calibrated [0.0, 1.0] risk score.

    Calibrated scores sit cleanly outside the [0.40, 0.75] ambiguous trigger band once resolved
    with reasonable confidence, preventing repeated Tier 3 re-adjudication loops while updating
    Tier 1 hot-cache governance accurately.
    """
    conf = max(0.0, min(1.0, float(verdict.confidence)))
    cls = verdict.classification
    act = verdict.recommended_action

    if cls == "human":
        if act == "ALLOW":
            score = 0.30 - 0.24 * conf
        else:
            score = 0.38 - 0.14 * conf
        return round(max(0.02, min(0.38, score)), 4)

    if cls == "verified_agent":
        if act == "ALLOW":
            score = 0.26 - 0.18 * conf
        elif act in ("THROTTLE", "SERVE_LITE"):
            score = 0.56 + 0.16 * conf
        else:
            score = 0.32
        return round(max(0.04, min(0.74, score)), 4)

    if cls == "unverified_agent":
        if act == "BLOCK":
            score = 0.88 + 0.10 * conf
        elif act in ("THROTTLE", "CHALLENGE"):
            score = 0.76 + 0.11 * conf
        elif act == "SERVE_LITE":
            score = 0.76 + 0.05 * conf
        else:
            score = 0.46 - 0.08 * conf
        return round(max(0.35, min(0.98, score)), 4)

    # scraper_swarm
    if act == "BLOCK":
        score = 0.89 + 0.10 * conf
    else:
        score = 0.80 + 0.14 * conf
    return round(max(0.78, min(0.99, score)), 4)
