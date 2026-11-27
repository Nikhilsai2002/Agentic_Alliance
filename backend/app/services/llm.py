"""LLM client (Groq, OpenAI-compatible chat completions).

Used only to *draft* text a clinician reviews: plan rationale, a plain-language discharge
guide, report summaries and translations. Never used for triage, risk scores or any
decision. Callers must handle `LLMUnavailable` by falling back to deterministic text.
Only de-identified clinical fields are sent (no names, MRNs, phone numbers).
"""
from __future__ import annotations

import json
import logging
import re

import httpx

from app.config import get_settings

log = logging.getLogger("careguard.llm")


class LLMUnavailable(RuntimeError):
    pass


def enabled() -> bool:
    s = get_settings()
    return bool(s.llm_provider and s.llm_api_key)


def model_name() -> str | None:
    return get_settings().llm_model if enabled() else None


def chat_json(system: str, user: str, max_tokens: int = 1500, temperature: float = 0.2,
              model: str | None = None) -> dict:
    """Ask for a JSON object. Raises LLMUnavailable on any failure or malformed output."""
    if not enabled():
        raise LLMUnavailable("LLM is not configured")
    s = get_settings()
    model = model or s.llm_model
    payload = {
        "model": model, "temperature": temperature, "max_tokens": max_tokens,
        "response_format": {"type": "json_object"},
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
    }
    if "gpt-oss" in model:
        # Reasoning models spend output tokens thinking; keep it short so the JSON fits.
        payload["reasoning_effort"] = "low"
        payload["max_tokens"] = max_tokens + 1500
    try:
        r = httpx.post(
            f"{s.llm_base_url.rstrip('/')}/chat/completions",
            headers={"Authorization": f"Bearer {s.llm_api_key}"},
            json=payload,
            timeout=s.llm_timeout_seconds,
        )
    except httpx.HTTPError as exc:
        raise LLMUnavailable(f"network error: {type(exc).__name__}") from None
    if r.status_code != 200:
        # Never log the key; the response body does not contain it
        raise LLMUnavailable(f"provider returned HTTP {r.status_code}")
    try:
        content = r.json()["choices"][0]["message"]["content"] or ""
        content = re.sub(r"^```(?:json)?|```$", "", content.strip()).strip()
        data = json.loads(content)
    except (KeyError, IndexError, ValueError):
        raise LLMUnavailable("provider returned malformed JSON") from None
    if not isinstance(data, dict):
        raise LLMUnavailable("provider returned non-object JSON")
    return data
