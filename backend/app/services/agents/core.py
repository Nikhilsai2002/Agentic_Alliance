"""Agent runtime for CareBot: a tool-use loop (Claude, or Groq as the fallback provider)
plus the shared request context.

Safety model (same as the single assistant, extended to actions):
- The AI only ever sees patients as [[PTn]] tokens (assistant_guard.Refs); never names,
  MRNs, phone numbers or email addresses.
- Tools read through the read-only database session, scoped to the user's role and
  department. No tool writes anything.
- A change (send emails, update a task, raise an escalation...) is only *prepared*: the tool
  stores an action server-side and the AI gets an id. The user presses Confirm, and the
  server re-validates and performs it (agents/actions.py).
"""
from __future__ import annotations

import json
import logging
import re
import time
from collections.abc import Callable
from dataclasses import dataclass, field

import anthropic
import httpx
from pydantic import BaseModel, ValidationError
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import Encounter, Role, User
from app.services import llm, scoping
from app.services.assistant_guard import Refs

log = logging.getLogger("careguard.agents")
FALLBACK_BETA = "server-side-fallback-2026-07-01"
MAX_RESULT_CHARS = 12000
GROQ_STYLE = ("\n\nWrite plain text only: no markdown, bold, headings, tables or emoji. "
              "Copy dates, times and numbers exactly as the tool results write them "
              "(e.g. 'Mon, 30 Nov 2026 6:28 AM IST'). Keep it under 150 words.")
GROQ_RESULT_CHARS = 3500  # Groq free tier: 8k tokens a minute
CLAUDE_COOLDOWN_SECONDS = 600  # after a billing/auth failure, go straight to Groq
_claude_down_until = 0.0


class AgentUnavailable(RuntimeError):
    """No provider could complete the run; CareBot falls back to keyword rules."""


class ClaudeUnusable(AgentUnavailable):
    """Claude itself is unusable (no credit, bad key): the run can move to Groq."""


class ToolError(Exception):
    """A tool refused (bad patient, not allowed...). The message is shown to the AI."""


@dataclass
class Ctx:
    user: User
    ro: Session
    refs: Refs
    deadline: float
    actions: list[dict] = field(default_factory=list)
    results: list = field(default_factory=list)  # every tool result: grounds the answer
    agents_used: list[str] = field(default_factory=list)
    tools_used: list[str] = field(default_factory=list)
    calls: int = 0
    provider: str = ""  # chosen per request: "claude" or "groq"

    def tok(self, enc: Encounter) -> str:
        return f"[[{self.refs.token(enc)}]]"

    def encounter(self, token: str) -> Encounter:
        """A [[PTn]] token -> the in-scope stay, or ToolError."""
        tok = str(token or "").strip("[] ").upper()
        d = self.refs.data.get(tok)
        enc = self.ro.get(Encounter, d["encounter_id"]) if d else None
        if not enc or not scoping.can_see(self.user, enc):
            raise ToolError(f"patient {token!r} not found among the patients this user can see")
        return enc

    def add_action(self, type_: str, agent: str, label: str, payload: dict,
                   details: list[str] | None = None, preview: dict | None = None) -> dict:
        """Store a prepared action; return what the AI may see about it."""
        aid = f"a{len(self.actions) + 1}"
        self.actions.append({"id": aid, "type": type_, "agent": agent, "label": label,
                             "payload": payload, "details": details or [],
                             "preview": preview})
        return {"action_id": aid, "label": label,
                "status": "PREPARED ONLY: nothing has been done. The user must press Confirm "
                          "on the card under the reply."}


@dataclass
class Tool:
    name: str
    description: str
    args: type[BaseModel]
    fn: Callable[[Ctx, BaseModel], dict]
    roles: set[Role] | None = None  # None = every role that can use the agent

    def allowed(self, user: User) -> bool:
        return self.roles is None or user.role in self.roles

    def schema(self) -> dict:
        s = self.args.model_json_schema()
        s.pop("title", None)
        for prop in s.get("properties", {}).values():
            prop.pop("title", None)
        return {"name": self.name, "description": self.description, "input_schema": s}


def _clean_args(raw) -> dict:
    args = dict(raw or {}) if isinstance(raw, dict) else {}
    args = {k: v for k, v in args.items() if v is not None}  # null = "use the default"
    if "patient" in args:  # tolerate "[[PT1]]" as well as "PT1"
        args["patient"] = str(args["patient"]).strip("[] ")
    return args


def call_tool(ctx: Ctx, tool: Tool, raw) -> tuple[str, bool]:
    try:
        args = tool.args.model_validate(_clean_args(raw))
    except ValidationError as exc:
        problems = [f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in exc.errors()[:4]]
        return json.dumps({"error": "invalid arguments", "problems": problems}), True
    try:
        out = tool.fn(ctx, args)
    except ToolError as exc:
        return json.dumps({"error": str(exc)}), True
    ctx.tools_used.append(tool.name)
    ctx.results.append(out)
    text = json.dumps(out, default=str, ensure_ascii=False)
    limit = GROQ_RESULT_CHARS if ctx.provider == "groq" else MAX_RESULT_CHARS
    return text[:limit], False


def providers() -> list[str]:
    s = get_settings()
    claude_ok = llm.claude_enabled() and time.monotonic() >= _claude_down_until
    order = {"claude": ["claude"], "groq": ["groq"]}.get(s.agent_provider, ["claude", "groq"])
    return [p for p in order
            if (p == "claude" and claude_ok) or (p == "groq" and llm.groq_enabled())]


def available() -> bool:
    s = get_settings()
    order = {"claude": ["claude"], "groq": ["groq"]}.get(s.agent_provider, ["claude", "groq"])
    return any((p == "claude" and llm.claude_enabled()) or (p == "groq" and llm.groq_enabled())
               for p in order)


def model_label() -> str | None:
    p = providers()
    s = get_settings()
    return (s.claude_model if p[0] == "claude" else s.llm_model) if p else None


def _remaining(ctx: Ctx) -> float:
    remaining = ctx.deadline - time.monotonic()
    if remaining < 5:
        raise AgentUnavailable("time limit reached")
    ctx.calls += 1
    return remaining


def _create(ctx: Ctx, system: str, tools: list[dict], messages: list):
    global _claude_down_until
    s = get_settings()
    remaining = _remaining(ctx)
    try:
        return llm.claude_client().with_options(
            timeout=min(s.agent_timeout_seconds, remaining)).beta.messages.create(
            model=s.claude_model,
            max_tokens=16000,
            system=system,
            tools=tools,
            messages=messages,
            output_config={"effort": s.agent_effort},
            betas=[FALLBACK_BETA],
            fallbacks="default",  # a policy decline is retried server-side on a fallback model
        )
    except (anthropic.AuthenticationError, anthropic.PermissionDeniedError):
        log.warning("Claude rejected the API key")
        _claude_down_until = time.monotonic() + CLAUDE_COOLDOWN_SECONDS
        raise ClaudeUnusable("claude authentication failed") from None
    except anthropic.RateLimitError:
        raise ClaudeUnusable("claude rate limited") from None
    except anthropic.BadRequestError as exc:
        if "credit balance" in str(exc).lower():
            log.warning("Claude account has no credit; agents use Groq")
            _claude_down_until = time.monotonic() + CLAUDE_COOLDOWN_SECONDS
            raise ClaudeUnusable("claude has no credit") from None
        log.warning("Claude returned HTTP 400")
        raise AgentUnavailable("claude returned HTTP 400") from None
    except anthropic.APIStatusError as exc:
        log.warning("Claude returned HTTP %s", exc.status_code)
        raise ClaudeUnusable(f"claude returned HTTP {exc.status_code}") from None
    except anthropic.APIConnectionError:  # includes timeouts
        raise ClaudeUnusable("claude network error or timeout") from None


def _groq_create(ctx: Ctx, messages: list, tools: list[dict]) -> dict:
    s = get_settings()
    remaining = _remaining(ctx)
    body = {"model": s.llm_model, "messages": messages, "tools": tools, "tool_choice": "auto",
            "temperature": 0.2, "max_tokens": 4000}
    if "gpt-oss" in s.llm_model:
        body["reasoning_effort"] = s.agent_effort if s.agent_effort in (
            "low", "medium", "high") else "low"
    for attempt in range(3):
        try:
            r = httpx.post(f"{s.llm_base_url.rstrip('/')}/chat/completions", json=body,
                           headers={"Authorization": f"Bearer {s.llm_api_key}"},
                           timeout=min(s.agent_timeout_seconds, remaining))
        except httpx.HTTPError:
            raise AgentUnavailable("groq network error or timeout") from None
        if r.status_code == 429 and attempt < 2:
            wait = min(float(r.headers.get("retry-after") or 5), 25.0)
            if ctx.deadline - time.monotonic() > wait + 10:
                time.sleep(wait)
                continue
        if r.status_code == 400 and "tool_use_failed" in r.text and attempt < 2:
            continue  # the model wrote a malformed tool call: ask again
        if r.status_code != 200:
            log.warning("Groq returned HTTP %s: %s", r.status_code, r.text[:300])
            raise AgentUnavailable(f"groq returned HTTP {r.status_code}")
        try:
            return r.json()["choices"][0]
        except (ValueError, KeyError, IndexError):
            raise AgentUnavailable("groq returned an unreadable response") from None
    raise AgentUnavailable("groq rate limited")


def run_loop(ctx: Ctx, *, system: str, tools: list[Tool], prompt: str, max_turns: int = 6) -> str:
    """Run one agent until it answers without calling tools. Returns its final text.
    The provider (ctx.provider) is chosen once per request by the orchestrator."""
    if ctx.provider == "groq":
        return _groq_loop(ctx, system=system, tools=tools, prompt=prompt, max_turns=max_turns)
    return _claude_loop(ctx, system=system, tools=tools, prompt=prompt, max_turns=max_turns)


def _nullable_optionals(schema: dict) -> dict:
    """gpt-oss often sends null for optional arguments; Groq validates the call against the
    schema, so optional properties also accept null (dropped again in _clean_args)."""
    schema = json.loads(json.dumps(schema))
    required = set(schema.get("required", []))
    for name, prop in schema.get("properties", {}).items():
        if name not in required:
            schema["properties"][name] = {"anyOf": [prop, {"type": "null"}],
                                          **({"description": prop["description"]}
                                             if "description" in prop else {})}
    return schema


def _groq_loop(ctx: Ctx, *, system: str, tools: list[Tool], prompt: str, max_turns: int) -> str:
    specs = [{"type": "function", "function": {
        "name": t["name"], "description": t["description"],
        "parameters": _nullable_optionals(t["input_schema"])}}
        for t in (tool.schema() for tool in tools)]
    by_name = {t.name: t for t in tools}
    messages: list = [{"role": "system", "content": system + GROQ_STYLE},
                      {"role": "user", "content": prompt}]
    for turn in range(max_turns + 1):
        choice = _groq_create(ctx, messages, specs)
        msg = choice.get("message") or {}
        calls = msg.get("tool_calls") or []
        text = (msg.get("content") or "").strip()
        if not calls:
            if not text:
                raise AgentUnavailable("the model returned no answer")
            return re.sub(r"\*\*|__|^#+ ", "", text, flags=re.M)
        messages.append({"role": "assistant", "content": msg.get("content") or "",
                         "tool_calls": calls})
        if turn == max_turns:
            return text or "I could not finish this within the step limit."
        for c in calls:
            fn = c.get("function") or {}
            tool = by_name.get(fn.get("name"))
            if tool is None:
                content = json.dumps({"error": f"unknown tool {fn.get('name')}"})
            else:
                try:
                    raw = json.loads(fn.get("arguments") or "{}")
                except ValueError:
                    raw = None
                content, _ = (call_tool(ctx, tool, raw) if isinstance(raw, dict) else
                              (json.dumps({"error": "arguments must be a JSON object"}), True))
            messages.append({"role": "tool", "tool_call_id": c.get("id"), "content": content})
        if turn == max_turns - 1:
            messages.append({"role": "user", "content": "Step limit reached: do not call more "
                                                        "tools. Give your final answer now."})
    raise AgentUnavailable("turn limit")


def _claude_loop(ctx: Ctx, *, system: str, tools: list[Tool], prompt: str,
                 max_turns: int) -> str:
    specs = [t.schema() for t in tools]
    by_name = {t.name: t for t in tools}
    messages: list = [{"role": "user", "content": prompt}]
    for turn in range(max_turns + 1):
        r = _create(ctx, system, specs, messages)
        if r.stop_reason == "refusal":
            raise AgentUnavailable("the model declined the request")
        messages.append({"role": "assistant", "content": r.content})
        if r.stop_reason == "pause_turn":
            continue
        uses = [b for b in r.content if b.type == "tool_use"]
        text = "".join(b.text for b in r.content if b.type == "text").strip()
        if not uses:
            if r.stop_reason == "max_tokens" and not text:
                raise AgentUnavailable("the model ran out of tokens")
            return text
        if turn == max_turns:
            return text or "I could not finish this within the step limit."
        results = []
        for b in uses:
            tool = by_name.get(b.name)
            if tool is None:
                content, err = json.dumps({"error": f"unknown tool {b.name}"}), True
            else:
                content, err = call_tool(ctx, tool, b.input)
            results.append({"type": "tool_result", "tool_use_id": b.id, "content": content,
                            "is_error": err})
        if turn == max_turns - 1:
            results.append({"type": "text", "text": "Step limit reached: do not call more "
                                                    "tools. Give your final answer now."})
        messages.append({"role": "user", "content": results})
    raise AgentUnavailable("turn limit")
