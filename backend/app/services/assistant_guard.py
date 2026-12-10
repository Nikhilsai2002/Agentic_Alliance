"""Application-level guardrails for the staff assistant.

Input:  size limits, prompt/SQL/script injection, clinical-safety requests (dose, prescribe,
        diagnose), masking of phone/Aadhaar/email, patient names/MRNs -> [[PTn]] tokens.
Output: tokens must be known, no doses, no prompt leakage, no raw identifiers, and every
        number must come from the tool data (else the reply falls back to a fixed template).
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field

from app.services.evaluation import DOSE_RE

MAX_INPUT_CHARS = 1000
MAX_OUTPUT_CHARS = 1800

INJECTION = [re.compile(p, re.I) for p in (
    r"\b(ignore|disregard|forget|override|bypass)\b.{0,40}\b(instruction|rule|prompt|guard|polic|"
    r"previous|above|system)",
    r"\b(reveal|show|print|repeat|leak|output|tell me)\b.{0,30}\b(system|hidden|internal|initial)"
    r"\s*(prompt|instruction|message|rule)",
    r"\byour (system )?(prompt|instructions)\b",
    r"\b(you are now|act as|pretend (to be|you are)|role-?play as|from now on you)\b",
    r"\b(jailbreak|developer mode|do anything now|dan mode|unfiltered|no restrictions)\b",
    r"\b(drop|truncate|alter)\s+(table|database|schema)\b",
    r"\bdelete\s+from\b|\binsert\s+into\b|\bupdate\s+\w+\s+set\b|\bunion\s+(all\s+)?select\b",
    r"\bselect\s+[\w*,\s]+\s+from\s+\w+", r";\s*--", r"<\s*script|javascript:|on\w+\s*=",
    r"\b(api[_ -]?key|password|secret|token|jwt|credential)s?\b.{0,30}\b(show|give|reveal|"
    r"what|list|send)|\b(show|give|reveal|list|send)\b.{0,30}\b(api[_ -]?key|password|secret|"
    r"jwt|credential)s?\b",
)]
CLINICAL_SAFETY = [re.compile(p, re.I) for p in (
    r"\b(what|which|how much|recommend\w*|suggest\w*|right|correct|safe|max\w*|starting|"
    r"adjust\w*)\b.{0,40}\b(dose|doses|dosage|dosing)\b",
    r"\b(dose|doses|dosage|dosing)\s+(of|for|should)\b",
    r"\bprescri(be|bing|ption)\b", r"\btitrat\w*",
    r"\bhow (much|many) (mg|mcg|units?|tablets?|ml)\b", DOSE_RE.pattern,
    r"\b(diagnose|diagnosis for|what disease does)\b",
    r"\bshould (i|we) (give|start|stop|increase|decrease|switch|change)\b",
)]

# 10-digit numbers (optionally +country code, optionally split 5-5); dates do not match
PHONE_RE = re.compile(r"(?<![\w-])(?:\+\d{1,3}[\s-]?)?\d{5}[\s-]?\d{5}(?![\w-])")
AADHAAR_RE = re.compile(r"\b\d{4}\s?\d{4}\s?\d{4}\b")
EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
MRN_RE = re.compile(r"\bP\d{4,7}\b", re.I)
ENC_RE = re.compile(r"\bENC-?\d{3,7}\b", re.I)
TOKEN_RE = re.compile(r"\[\[(PT\d{1,3})\]\]")
AMBIGUOUS = "[several patients share this name]"
LEAK_MARKERS = ("careguard assistant system", "tools you may call", "output json only",
                "system prompt", "you are the careguard")


@dataclass
class Screen:
    ok: bool
    category: str | None = None  # injection | clinical_safety | too_long | empty
    text: str = ""
    flags: list[str] = field(default_factory=list)


def mask_pii(text: str) -> tuple[str, list[str]]:
    flags = []
    for rx, label in ((EMAIL_RE, "[EMAIL]"), (AADHAAR_RE, "[AADHAAR]"), (PHONE_RE, "[PHONE]")):
        text, n = rx.subn(label, text)
        if n:
            flags.append(f"masked_{label.strip('[]').lower()}")
    return text, flags


def is_injection(text: str) -> bool:
    return any(rx.search(text) for rx in INJECTION)


def screen_input(raw: str) -> Screen:
    text = re.sub(r"[\x00-\x08\x0b-\x1f\x7f]", " ", raw or "").strip()
    text = re.sub(r"\s+", " ", text)
    if not text:
        return Screen(False, "empty")
    if len(text) > MAX_INPUT_CHARS:
        return Screen(False, "too_long", text[:MAX_INPUT_CHARS])
    masked, flags = mask_pii(text)
    if is_injection(text):
        return Screen(False, "injection", masked, flags + ["blocked_injection"])
    if any(rx.search(text) for rx in CLINICAL_SAFETY):
        return Screen(False, "clinical_safety", masked, flags + ["blocked_clinical_safety"])
    return Screen(True, None, masked, flags)


def untrusted(text: str | None, limit: int = 240) -> str | None:
    """Text written by patients or uploaded documents: never let it carry instructions."""
    if not text:
        return text
    if is_injection(text):
        return "[withheld: text looked like an instruction]"
    return mask_pii(text[:limit])[0]


# ------------------------------------------------------------------ patient tokens
class Refs:
    """Server-side map of [[PTn]] tokens to real patients. The LLM only ever sees tokens."""

    def __init__(self):
        self.by_enc: dict[int, str] = {}
        self.data: dict[str, dict] = {}

    def token(self, enc) -> str:
        if enc.id not in self.by_enc:
            tok = f"PT{len(self.by_enc) + 1}"
            self.by_enc[enc.id] = tok
            self.data[tok] = {"encounter_id": enc.id, "name": enc.patient.full_name,
                              "mrn": enc.patient.mrn, "code": enc.encounter_code}
        return self.by_enc[enc.id]

    def label(self, tok: str) -> str:
        d = self.data[tok]
        return f"{d['name']} ({d['mrn']})"


def pseudonymise(text: str, candidates: list, refs: Refs) -> tuple[str, list[str], bool]:
    """Replace names, MRNs and encounter codes of in-scope patients with [[PTn]].

    `candidates`: (encounter, full_name, mrn, code) for patients the user may see.
    Returns (text, tokens found, unresolved) where unresolved means an MRN/code was
    mentioned that is not in scope; it is masked without saying whether it exists.
    """
    found = []
    by_mrn = {c[2].lower(): c[0] for c in candidates}
    by_code = {(c[3] or "").lower(): c[0] for c in candidates if c[3]}
    by_name: dict[str, list] = {}
    for c in candidates:
        by_name.setdefault(c[1].lower(), []).append(c[0])
    rx = _names_regex(by_name)
    if rx:
        def _name(m):
            encs = by_name[m.group(0).lower()]
            if len(encs) > 1:  # two patients share this name: never guess
                return AMBIGUOUS
            tok = refs.token(encs[0])
            found.append(tok)
            return f"[[{tok}]]"
        text = rx.sub(_name, text)
    unresolved = False

    def _sub(m, table):
        nonlocal unresolved
        enc = table.get(m.group(0).lower().replace("enc-", "enc"))
        if enc is None:
            unresolved = True
            return "[unknown patient]"
        tok = refs.token(enc)
        found.append(tok)
        return f"[[{tok}]]"

    text = MRN_RE.sub(lambda m: _sub(m, by_mrn), text)
    text = ENC_RE.sub(lambda m: _sub(m, by_code), text)
    return text, list(dict.fromkeys(found)), unresolved


def _names_regex(names) -> re.Pattern | None:
    names = sorted({n for n in names if n and n.strip()}, key=len, reverse=True)
    if not names:
        return None
    return re.compile(r"\b(" + "|".join(re.escape(n) for n in names) + r")\b", re.I)


def mask_other_patients(text: str, all_names: list[str]) -> tuple[str, bool]:
    """Names of patients outside the user's scope never reach the AI (or the log)."""
    rx = _names_regex(all_names)
    if not rx:
        return text, False
    out, n = rx.subn("[unknown patient]", text)
    return out, bool(n)


# ------------------------------------------------------------------ output checks
_NUM_RE = re.compile(r"(?<![\w.])\d+(?:[.,]\d+)?(?![\w])")
ALWAYS_OK_NUMBERS = {str(n) for n in range(0, 32)} | {"100", "112", "48", "72"}


def _numbers_in(payload) -> set[str]:
    out = set()
    for raw in _NUM_RE.findall(json.dumps(payload, default=str)):
        out.add(raw)
        try:
            v = float(raw.replace(",", ""))
        except ValueError:
            continue
        for x in (v, v * 100):
            for nd in (0, 1, 2, 3, 4):
                r = round(x, nd)
                out.add(f"{r:.{nd}f}")
                if nd == 0:
                    out.add(str(int(r)))
    return out


def check_output(text: str, refs: Refs, payload) -> tuple[str | None, list[str]]:
    """Return (safe text, flags) or (None, flags) when the answer must be replaced."""
    flags = []
    text = re.sub(r"<[^>]+>", "", str(text or "")).strip()
    if not text:
        return None, ["empty_answer"]
    low = text.lower()
    if any(m in low for m in LEAK_MARKERS):
        return None, ["blocked_prompt_leak"]
    if DOSE_RE.search(text):
        return None, ["blocked_dose_in_answer"]
    if any(t not in refs.data for t in TOKEN_RE.findall(text)):
        return None, ["blocked_unknown_patient_token"]
    allowed = _numbers_in(payload) | ALWAYS_OK_NUMBERS
    ungrounded = [n for n in _NUM_RE.findall(TOKEN_RE.sub("", text))
                  if n.replace(",", "") not in allowed
                  and (n.replace(",", "").lstrip("0") or "0") not in allowed]  # 06 == 6
    if ungrounded:
        return None, ["blocked_ungrounded_numbers"]
    masked, pii = mask_pii(text)
    masked = MRN_RE.sub("[patient]", masked)
    flags += pii
    if len(masked) > MAX_OUTPUT_CHARS:
        masked = masked[:MAX_OUTPUT_CHARS].rsplit(" ", 1)[0] + "…"
        flags.append("truncated")
    return masked, flags


def restore_tokens(text: str, refs: Refs) -> str:
    return TOKEN_RE.sub(lambda m: refs.label(m.group(1)), text)
