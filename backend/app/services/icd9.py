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


# Sub-code names that only make sense after their parent ("401.9 Unspecified")
_RELATIVE = ("unspecified", "with ", "without ", "other", "of ", "in ", "due to", "not ",
             "site ", "type ", "acute", "chronic", "benign", "malignant")


def display_name(code: str) -> str | None:
    """Readable name: a relative sub-code name gets its parent's name in front."""
    n = name(code)
    c = normalize(code)
    if not n or "." not in c or not n.lower().startswith(_RELATIVE):
        return n
    parent = c.split(".")[0]
    pn = codes().get(parent)
    return f"{pn}: {n}" if pn and pn.lower() not in n.lower() else n


def _row(code: str) -> dict:
    return {"code": code, "name": display_name(code) or codes()[code], "category": "." not in code}


# Everyday words staff type -> the ICD-9 codes they usually mean (shown first)
LAY_TERMS: dict[str, list[str]] = {
    "heart attack": ["410"], "mi": ["410"], "cardiac arrest": ["427.5"],
    "heart failure": ["428"], "chf": ["428.0"], "irregular heartbeat": ["427"],
    "sugar": ["250"], "high sugar": ["250.02"], "low sugar": ["251.2"],
    "blood sugar": ["250"], "diabetic": ["250"], "dm": ["250"],
    "bp": ["401"], "high bp": ["401"], "blood pressure": ["401"], "hypertensive": ["401"],
    "high blood pressure": ["401"], "low bp": ["458"], "low blood pressure": ["458"],
    "stroke": ["434", "436"], "paralysis": ["434", "342"], "brain attack": ["436"],
    "fits": ["780.39"], "seizure": ["780.39"], "epilepsy": ["345"],
    "kidney failure": ["584", "585"], "kidney disease": ["585"], "ckd": ["585"],
    "breathlessness": ["786.05"], "breathing difficulty": ["786.05"], "copd": ["491.21", "496"],
    "asthma": ["493"], "tb": ["011"], "tuberculosis": ["011"],
    "fever": ["780.60"], "jaundice": ["782.4"], "dengue": ["061"], "malaria": ["084"],
    "typhoid": ["002.0"], "loose motion": ["787.91"], "loose motions": ["787.91"],
    "diarrhea": ["787.91"], "vomiting": ["787.03"], "cough": ["786.2"],
    "headache": ["784.0"], "piles": ["455"], "cold": ["460"], "uti": ["599.0"],
    "urine infection": ["599.0"], "dehydration": ["276.51"], "liver cirrhosis": ["571.5"],
    "chest pain": ["786.50"], "fall": ["E888.9"], "hiv": ["042"], "pneumonia": ["486"],
}
# British spellings and common variants -> the US spellings ICD-9 uses
_SPELLING = {"diarrhoea": "diarrhea", "anaemia": "anemia", "oedema": "edema",
             "haemorrhage": "hemorrhage", "haemorrhoids": "hemorrhoids", "oesophagus": "esophagus",
             "tumour": "tumor", "leukaemia": "leukemia", "ischaemic": "ischemic",
             "septicaemia": "septicemia", "paediatric": "pediatric", "faeces": "feces"}


def _words(text: str) -> set[str]:
    return {w for w in re.split(r"[^a-z0-9]+", text.lower()) if len(w) > 2}


@lru_cache(maxsize=1)
def _vocabulary() -> tuple[list[str], list[str]]:
    """(common words: everyday terms + 3-digit category names, every dictionary word)."""
    common = {w for k in LAY_TERMS for w in k.split() if len(w) > 2}
    every = set(common)
    for c, n in codes().items():
        ws = _words(n)
        every |= ws
        if "." not in c:
            common |= ws
    return sorted(common), sorted(every)


def _correct(word: str) -> str:
    """Spelling fix for a word that is not in the dictionary ('feaver' -> 'fever').
    Common clinical words win over rare ones ('fevar' -> 'fever', not 'fear')."""
    import difflib

    word = _SPELLING.get(word, word)
    common, every = _vocabulary()
    if len(word) < 4 or word.isdigit() or word in every:
        return word
    for vocab in (common, every):
        near = difflib.get_close_matches(word, vocab, n=1, cutoff=0.78)
        if near:
            return near[0]
    return word


def search_meta(q: str, limit: int = 25) -> dict:
    """search() plus the corrected query when spelling was fixed."""
    q = (q or "").strip()
    if not q or CODE_PREFIX_RE.match(q):
        return {"items": search(q, limit), "corrected": None}
    words = [w for w in re.split(r"[^a-z0-9]+", q.lower()) if w]
    fixed = [_correct(w) for w in words]
    corrected = " ".join(fixed) if fixed != words else None
    return {"items": search(" ".join(fixed), limit), "corrected": corrected}


def search(q: str, limit: int = 25) -> list[dict]:
    """By code prefix ('428', '250.0', 'V5'), disease words ('heart failure') or everyday
    words ('heart attack', 'sugar', 'high bp'). Spelling is fixed by search_meta()."""
    q = (q or "").strip()
    if not q:
        return []
    table = codes()
    if CODE_PREFIX_RE.match(q):
        p = normalize(q) if "." in q or len(q.lstrip("VvEe")) >= 3 else q.upper()
        hits = [c for c in table if c.startswith(p)]
        hits.sort(key=lambda c: (c != p, len(c), c))
        return [_row(c) for c in hits[:limit]]
    words = [_SPELLING.get(w, w) for w in re.split(r"[^a-z0-9]+", q.lower()) if w]
    if not words:
        return []
    phrase = " ".join(words)
    first = [c for c in LAY_TERMS.get(phrase, []) if c in table]
    scored = []
    for c, n in table.items():
        low = n.lower()
        if c not in first and all(re.search(rf"\b{re.escape(w)}", low) for w in words):
            # whole phrase first, categories before sub-codes, shorter names first
            scored.append((phrase not in low, not low.startswith(words[0]), "." in c, len(n), c))
    scored.sort()
    return [_row(c) for c in first] + [_row(s[-1]) for s in scored[:limit - len(first)]]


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
            "note": None}
