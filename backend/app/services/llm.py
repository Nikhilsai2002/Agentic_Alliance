"""LLM client: Groq (primary, OpenAI-compatible) with Claude as the fallback.

Used only to *draft* text a clinician reviews (plan rationale, discharge guide, report
summaries, translations) and to word the staff assistant's answers. Never used for triage,
risk scores or any decision. Callers must handle `LLMUnavailable` by falling back to
deterministic text. Only de-identified clinical fields are sent (no names, MRNs, phones).

Order per request: Groq -> Claude (if ANTHROPIC_API_KEY is set) -> LLMUnavailable.
"""
from __future__ import annotations

import json
import logging
import re
from contextvars import ContextVar

import anthropic
import httpx

from app.config import get_settings

log = logging.getLogger("careguard.llm")

# Which model actually answered the last call in this request (for labels/audit)
_last_model: ContextVar[str | None] = ContextVar("llm_last_model", default=None)


class LLMUnavailable(RuntimeError):
    pass


def groq_enabled() -> bool:
    s = get_settings()
    return bool(s.llm_provider and s.llm_api_key)


def claude_enabled() -> bool:
    return bool(get_settings().anthropic_api_key)


def enabled() -> bool:
    return groq_enabled() or claude_enabled()


def model_name() -> str | None:
    s = get_settings()
    return s.llm_model if groq_enabled() else s.claude_model if claude_enabled() else None


def last_model() -> str | None:
    return _last_model.get()


def chat_json(system: str, user: str, max_tokens: int = 1500, temperature: float = 0.2,
              model: str | None = None, reasoning_tokens: int = 1500,
              timeout: float | None = None) -> dict:
    """Ask for a JSON object. Raises LLMUnavailable when every provider fails."""
    if not enabled():
        raise LLMUnavailable("LLM is not configured")
    errors = []
    if groq_enabled():
        try:
            out = _groq(system, user, max_tokens, temperature, model, reasoning_tokens, timeout)
            _last_model.set(model or get_settings().llm_model)
            return out
        except LLMUnavailable as exc:
            errors.append(f"groq: {exc}")
    if claude_enabled():
        try:
            out = _claude(system, user, max_tokens, timeout)
            _last_model.set(get_settings().claude_model)
            if errors:
                log.info("Claude answered after Groq failed (%s)", errors[0])
            return out
        except LLMUnavailable as exc:
            errors.append(f"claude: {exc}")
    raise LLMUnavailable("; ".join(errors))


def _parse(content: str) -> dict:
    content = re.sub(r"^```(?:json)?|```$", "", (content or "").strip()).strip()
    try:
        data = json.loads(content)
    except ValueError:
        # Tolerate a sentence around the object: take the outermost {...}
        start, end = content.find("{"), content.rfind("}")
        if start < 0 or end <= start:
            raise LLMUnavailable("provider returned malformed JSON") from None
        try:
            data = json.loads(content[start:end + 1])
        except ValueError:
            raise LLMUnavailable("provider returned malformed JSON") from None
    if not isinstance(data, dict):
        raise LLMUnavailable("provider returned non-object JSON")
    return data


def _groq(system, user, max_tokens, temperature, model, reasoning_tokens, timeout) -> dict:
    s = get_settings()
    model = model or s.llm_model
    if model.startswith("claude"):  # a Claude model name is not a Groq model
        model = s.llm_model
    payload = {
        "model": model, "temperature": temperature, "max_tokens": max_tokens,
        "response_format": {"type": "json_object"},
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
    }
    if "gpt-oss" in model:
        # Reasoning models spend output tokens thinking; keep it short so the JSON fits.
        payload["reasoning_effort"] = "low"
        payload["max_tokens"] = max_tokens + reasoning_tokens
    try:
        r = httpx.post(
            f"{s.llm_base_url.rstrip('/')}/chat/completions",
            headers={"Authorization": f"Bearer {s.llm_api_key}"},
            json=payload,
            timeout=timeout or s.llm_timeout_seconds,
        )
    except httpx.HTTPError as exc:
        raise LLMUnavailable(f"network error: {type(exc).__name__}") from None
    if r.status_code != 200:
        # Never log the key; the response body does not contain it
        log.warning("LLM %s returned HTTP %s", model, r.status_code)
        raise LLMUnavailable(f"provider returned HTTP {r.status_code}")
    try:
        content = r.json()["choices"][0]["message"]["content"] or ""
    except (KeyError, IndexError, ValueError):
        raise LLMUnavailable("provider returned malformed JSON") from None
    return _parse(content)


_claude_client: anthropic.Anthropic | None = None


def _client() -> anthropic.Anthropic:
    global _claude_client
    if _claude_client is None:
        # One retry: the caller already has a rules fallback, so fail fast
        _claude_client = anthropic.Anthropic(api_key=get_settings().anthropic_api_key,
                                             max_retries=1)
    return _claude_client


def claude_client() -> anthropic.Anthropic:
    """Shared Claude client (also used by CareBot's agents in app.services.agents)."""
    return _client()


def _claude(system: str, user: str, max_tokens: int, timeout: float | None) -> dict:
    s = get_settings()
    try:
        r = _client().with_options(timeout=timeout or s.llm_timeout_seconds).messages.create(
            model=s.claude_model,
            # Thinking is always on for this model; leave room for it before the JSON
            max_tokens=max(4000, max_tokens * 3),
            output_config={"effort": s.claude_effort},
            system=system + "\nRespond with a single JSON object and nothing else.",
            messages=[{"role": "user", "content": user}],
        )
    except anthropic.AuthenticationError:
        log.warning("Claude rejected the API key")
        raise LLMUnavailable("claude authentication failed") from None
    except anthropic.RateLimitError:
        raise LLMUnavailable("claude rate limited") from None
    except anthropic.APIStatusError as exc:
        # e.g. 400 when the account has no credit; never log the request body
        log.warning("Claude returned HTTP %s", exc.status_code)
        raise LLMUnavailable(f"claude returned HTTP {exc.status_code}") from None
    except anthropic.APIConnectionError:
        raise LLMUnavailable("claude network error") from None
    if r.stop_reason == "refusal":
        raise LLMUnavailable("claude declined the request")
    if r.stop_reason == "max_tokens":
        raise LLMUnavailable("claude ran out of tokens")
    text = "".join(b.text for b in r.content if b.type == "text")
    return _parse(text)
