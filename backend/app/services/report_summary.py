"""On-demand AI summary of one uploaded report ("Uploaded report summaries" in AI Governance).

Who may use it is decided only by Admin -> AI Governance (feature `report_summary`): any
role ticked there gets the summary in the report pop-up. Identifiers are removed before the
text is sent (patient name, MRN, phone, email, Aadhaar). Summaries are cached per report
text so repeat views do not call the AI again.
"""
from __future__ import annotations

import hashlib
import json
import re

from sqlalchemy.orm import Session

from app.models import ClinicalReport, Patient, User
from app.services import ai_governance, audit_chain, llm
from app.services.assistant_guard import mask_pii

MAX_CHARS = 6000
DOSE_RE = re.compile(r"\b\d+(\.\d+)?\s?(mg|mcg|µg|g|ml|units?|iu|tablets?|tabs?)\b", re.I)
SYSTEM = (
    "You summarise one hospital lab report or clinical note for the care team. Report only "
    "what the text says: key findings, abnormal values with their reference range, and any "
    "follow-up the text itself mentions. Never diagnose, never recommend or name a medicine "
    "dose, never invent values. Plain, short bullets. Reply with one JSON object only: "
    '{"bullets": ["...", "..."]} with at most 5 bullets.'
)
_cache: dict[tuple[int, str], dict] = {}


def _deidentify(db: Session, r: ClinicalReport) -> str:
    text = (r.text or "")[:MAX_CHARS]
    p = db.get(Patient, r.patient_id)
    for ident in filter(None, [p.full_name if p else None, p.mrn if p else None]):
        text = re.sub(re.escape(ident), "[PATIENT]", text, flags=re.I)
        for part in (ident.split() if ident and " " in ident else []):
            if len(part) > 2:
                text = re.sub(rf"\b{re.escape(part)}\b", "[PATIENT]", text, flags=re.I)
    return mask_pii(text)[0]


def summarise(db: Session, r: ClinicalReport, user: User) -> dict:
    ai_governance.require(db, "report_summary", user)
    if not (r.text or "").strip():
        return {"bullets": [], "model": None, "note": "No readable text in this report."}
    key = (r.id, hashlib.sha256((r.text or "").encode()).hexdigest())
    if key in _cache:
        return _cache[key]
    try:
        out = llm.chat_json(SYSTEM, json.dumps({"report_text": _deidentify(db, r)}, ensure_ascii=False),
                            max_tokens=700, model=ai_governance.model(db))
    except llm.LLMUnavailable:
        return {"bullets": [], "model": None,
                "note": "Key findings are unavailable right now. Read the extracted text or the original."}
    bullets = [str(b).strip()[:240] for b in (out.get("bullets") or []) if str(b).strip()]
    bullets = [b for b in bullets if not DOSE_RE.search(b)][:5]
    result = {"bullets": bullets, "model": llm.last_model(), "note": None}
    audit_chain.record(db, user, "report.ai_summary", "patient", r.patient_id,
                       {"report_id": r.id, "model": result["model"], "bullets": len(bullets)})
    db.commit()
    if bullets:
        _cache[key] = result
    return result
