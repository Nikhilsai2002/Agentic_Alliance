"""ICD-9-CM code dictionary: look up a code's name, search by code or disease words, and
(optionally, governed) ask the AI to suggest codes for a free-text description.

Source: ICD-9-CM descriptions (US public domain), 11,700+ codes and 3-digit categories,
plus the 250.x fifth-digit diabetes codes. app/data/icd9_codes.json is {code: name}.
"""
from __future__ import annotations

import json
import re
from functools import lru_cache
from pathlib import Path

from sqlalchemy.orm import Session

from app.models import User
from app.services import ai_governance, llm

DATA = Path(__file__).resolve().parents[1] / "data" / "icd9_codes.json"
CODE_RE = re.compile(r"^(V\d{2}(\.\d{1,2})?|E\d{3}(\.\d)?|\d{3}(\.\d{1,2})?)$", re.IGNORECASE)
CODE_PREFIX_RE = re.compile(r"^(V\d{0,2}|E\d{0,3}|\d{1,3})(\.\d{0,2})?$", re.IGNORECASE)


@lru_cache(maxsize=1)
def codes() -> dict[str, str]:
    return json.loads(DATA.read_text(encoding="utf-8"))


def normalize(code: str) -> str:
    """'38' -> '038', ' v57 ' -> 'V57', '4280' stays '4280' (not a dotted code)."""
    c = (code or "").strip().upper()
    head, dot, tail = c.partition(".")
    if head.isdigit() and len(head) < 3:
        head = head.zfill(3)
    return head + (dot + tail if dot else "")


def name(code: str | None) -> str | None:
    """Name of a code, falling back to its 3-digit category ('428.21' -> 'Heart failure')."""
    if not code:
        return None
    c = normalize(code)
    table = codes()
    if c in table:
        return table[c]
    while "." in c:
        c = c[:-1].rstrip(".")
        if c in table:
            return table[c]
    return None


def duplicate_diagnosis(d1: str | None, d2: str | None, d3: str | None) -> str | None:
    """Secondary/third diagnoses must differ from the primary and from each other."""
    norm = [normalize(x) if x else None for x in (d1, d2, d3)]
    if norm[1] and norm[1] == norm[0]:
        return "secondary diagnosis repeats the primary diagnosis"
    if norm[2] and norm[2] in (norm[0], norm[1]):
        return ("third diagnosis repeats the "
                + ("primary" if norm[2] == norm[0] else "secondary") + " diagnosis")
    return None


def _row(code: str) -> dict:
    return {"code": code, "name": codes()[code], "category": "." not in code}


def search(q: str, limit: int = 25) -> list[dict]:
    """By code prefix ('428', '250.0', 'V5') or by disease words ('heart failure')."""
    q = (q or "").strip()
    if not q:
        return []
    table = codes()
    if CODE_PREFIX_RE.match(q):
        p = normalize(q) if "." in q or len(q.lstrip("VvEe")) >= 3 else q.upper()
        hits = [c for c in table if c.startswith(p)]
        hits.sort(key=lambda c: (c != p, len(c), c))
        return [_row(c) for c in hits[:limit]]
    words = [w for w in re.split(r"[^a-z0-9]+", q.lower()) if w]
    if not words:
        return []
    phrase = " ".join(words)
    scored = []
    for c, n in table.items():
        low = n.lower()
        if all(w in low for w in words):
            # whole phrase first, categories before sub-codes, shorter names first
            scored.append((phrase not in low, not low.startswith(words[0]), "." in c, len(n), c))
    scored.sort()
    return [_row(s[-1]) for s in scored[:limit]]


SYSTEM = ("You are a clinical coding assistant for hospital front-desk staff. Given a short "
          "description of a condition, suggest the most likely ICD-9-CM diagnosis codes. "
          "Reply with JSON only: {\"codes\": [{\"code\": \"428.0\", \"why\": \"...\"}]}. "
          "At most 6 codes, most likely first. Use dotted ICD-9-CM format (e.g. 250.02, 428, "
          "V57). 'why' is under 15 words. Never include patient identifiers.")


def ai_suggest(db: Session, query: str, user: User) -> dict:
    """Governed AI suggestions, kept only when the code exists in the dictionary."""
    ai_governance.require(db, "code_lookup", user)
    q = " ".join((query or "").split())[:200]
    try:
        raw = llm.chat_json(SYSTEM, f"Condition: {q}", max_tokens=700, temperature=0.1,
                            model=ai_governance.model(db))
    except llm.LLMUnavailable as exc:
        return {"items": [], "ai_used": False, "error": str(exc)}
    out, seen = [], set()
    for item in (raw.get("codes") or [])[:10]:
        code = normalize(str(item.get("code", "")))
        if code in codes() and code not in seen:
            seen.add(code)
            out.append({**_row(code), "why": str(item.get("why", ""))[:160]})
    return {"items": out[:6], "ai_used": True, "error": None,
            "note": "AI suggestions, checked against the ICD-9 dictionary. Confirm before use."}
