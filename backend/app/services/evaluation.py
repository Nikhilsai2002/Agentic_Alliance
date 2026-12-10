"""Doctor's "Evaluate for discharge": ML score + explanation + rules plan, then an AI draft
grounded in the hospital's own guidelines.

Safety:
- The risk score, band and the base action list come from the model and fixed rules.
- The AI may only: explain each action (citing a guideline passage), add at most two
  actions from the approved catalogue, summarise uploaded reports, and draft the
  plain-language discharge guide. It cannot dose, prescribe or decide anything.
- Everything AI-written must be reviewed and approved by the doctor (no on-screen AI labels).
- Only de-identified fields go to the AI (no name, MRN, phone, dates).
- If the AI is off or fails, rules-only text is used and the response says so.
"""
from __future__ import annotations

import logging
import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from app import clock
from app.ml.features import icd9_chapter
from app.models import (
    ClinicalReport,
    Encounter,
    EncounterStatus,
    Intervention,
    InterventionStatus,
    User,
)
from app.services import (
    ai_governance,
    audit_chain,
    knowledge,
    llm,
    present,
    recommend,
    scoring,
    workflow,
)

log = logging.getLogger("careguard.evaluation")

LANGUAGES = {"en": "English", "hi": "Hindi", "ta": "Tamil", "te": "Telugu", "mr": "Marathi",
             "bn": "Bengali", "kn": "Kannada", "ml": "Malayalam", "gu": "Gujarati",
             "es": "Spanish"}
# Discharge text must never carry doses: if the AI writes one, the draft is discarded.
DOSE_RE = re.compile(r"\b\d+(\.\d+)?\s?(mg|mcg|µg|g|ml|units?|iu|tablets?|tabs?)\b", re.I)

SYSTEM = (
    "You draft text for a hospital discharge team. A doctor reviews everything you write. "
    "Rules: never diagnose, never name a medicine dose or change, never invent clinical facts, "
    "never contradict the provided risk or plan. Cite guideline passages only by their tag, "
    "like [G1]. If no passage supports something, do not cite. Use plain language for "
    "patients (short sentences, no jargon). Reply with one JSON object only."
)


def _context(enc: Encounter, pred, plan_ivs: list[Intervention]) -> dict:
    drivers = [d["sentence"] for d in (pred.drivers_json or []) if d["contribution"] > 0][:5]
    return {
        "age_band": enc.age, "sex": enc.gender, "department": enc.department.name,
        "primary_diagnosis_group": icd9_chapter(enc.diag_1), "length_of_stay_days":
        present.length_of_stay(enc), "prior_year_visits": {"inpatient": enc.number_inpatient,
                                                    "emergency": enc.number_emergency,
                                                    "outpatient": enc.number_outpatient},
        "medications_this_stay": enc.num_medications, "medication_changed": enc.change == "Ch",
        "insulin": enc.insulin, "hba1c": enc.A1Cresult or "not measured",
        "readmission_risk": {"probability": round(pred.probability, 3), "band": pred.band},
        "model_drivers": drivers,
        "medication_flags": [f["text"] for f in (pred.medication_flags_json or [])],
        "planned_actions": [{"key": iv.intervention_type, "action": iv.description}
                            for iv in plan_ivs],
    }


def fallback_guide(enc: Encounter, plan_ivs: list[Intervention]) -> str:
    group = icd9_chapter(enc.diag_1)
    steps = "\n".join(f"- {iv.description}" for iv in plan_ivs) or "- Your care team will call you."
    meds = ("Your medicines were changed during this stay. Follow the new schedule your care "
            "team gave you and ask if anything is unclear." if enc.change == "Ch" else
            "Keep taking your medicines as your care team advised.")
    return (f"Your stay\nYou were in hospital for {present.length_of_stay(enc)} days "
            f"({enc.department.name}) for a {group} condition.\n\n"
            f"Your medicines\n{meds}\n\nWhat happens next\n{steps}\n\n"
            "Get help now if you have\n- Chest pain\n- Severe breathlessness\n"
            "- Fainting or confusion\n- High fever\n- Swelling that is getting worse\n\n"
            "In an emergency call 112 or go to the nearest emergency department.")


def evaluate(db: Session, enc: Encounter, user: User) -> dict:
    if enc.status != EncounterStatus.ADMITTED:
        raise workflow.bad_request("not_admitted", "Only admitted patients can be evaluated")
    pred = scoring.score_encounter(db, enc, "PRE_DISCHARGE")
    enc.evaluated_at, enc.evaluated_by = clock.now(), user.id
    plan = workflow.generate_plan(db, enc, user)
    ivs = workflow.plan_interventions(db, plan.id)

    # Retrieve hospital guidance relevant to this patient (diagnosis + drivers + actions)
    query = " ".join([icd9_chapter(enc.diag_1), enc.department.name, "discharge follow-up",
                      *[d["label"] for d in (pred.drivers_json or [])[:5]],
                      *[iv.description for iv in ivs]])
    guidance = knowledge.search(db, query, "guideline", k=4)
    # The patient's own recent reports go in directly (keyword search misses lab tables)
    reports = [{"text": (r.text or "")[:1800]} for r in reports_for(db, enc.patient_id)[:2]
               if r.text]
    # AI Governance (Admin): each generative feature must be on and allowed for this role
    # (permitted = on + role ticked). Guideline retrieval is local, so its citations show
    # whenever grounding is permitted; drafting also needs a configured AI provider.
    can = {f: ai_governance.permitted(db, f, user) for f in ai_governance.FEATURES}
    if not can["guideline_grounding"]:
        guidance = []
    if not can["report_summary"]:
        reports = []
    tags = {f"G{i + 1}": g for i, g in enumerate(guidance)}

    ai_used, ai_error, extra_keys, summary = False, None, [], None
    guide = fallback_guide(enc, ivs)
    if ai_governance.provider_ready() and (
            can["plan_drafting"] or can["discharge_guide"] or can["report_summary"]):
        catalogue = {k: v[0] for k, v in recommend.CATALOGUE.items()
                     if k not in {iv.intervention_type for iv in ivs}}
        prompt = {
            "patient": _context(enc, pred, ivs),
            "guideline_passages": {t: g["text"][:900] for t, g in tags.items()},
            "uploaded_report_excerpts": [r["text"] for r in reports],
            "allowed_additional_actions": catalogue,
            "return_format": {
                "action_rationales": {"<planned action key>": "one short sentence written for the "
                                                              "DOCTOR on why this action fits this "
                                                              "patient; cite [G#] if a passage "
                                                              "supports it"},
                "additional_actions": [{"key": "<key from allowed_additional_actions>",
                                        "why": "one sentence", "citation": "G#"}],
                "report_summary": ["up to 4 short factual bullets from the report excerpts, "
                                   "or [] if none"],
                "discharge_guide": "plain-language guide for the patient: your stay, your "
                                   "medicines (no names or doses), what happens next, warning "
                                   "signs, emergency number 112. Under 220 words.",
            },
            "constraints": "Add at most 2 additional actions and only if a guideline passage "
                           "supports them (citation required). Never mention medicine doses.",
        }
        try:
            import json

            out = llm.chat_json(SYSTEM, json.dumps(prompt, ensure_ascii=False),
                                model=ai_governance.model(db))
            if not can["plan_drafting"]:
                out["action_rationales"], out["additional_actions"] = {}, []
            if not can["report_summary"]:
                out["report_summary"] = []
            if not can["discharge_guide"]:
                out["discharge_guide"] = ""
            # --- action rationales (only for actions already in the plan)
            rationales = out.get("action_rationales") or {}
            for iv in ivs:
                text = str(rationales.get(iv.intervention_type) or "").strip()[:280]
                if text and not DOSE_RE.search(text):
                    iv.rationale = f"{iv.rationale}; {text}"[:300]
            # --- at most two extra catalogue actions, each needing a real citation
            for item in (out.get("additional_actions") or [])[:2]:
                key, cite = item.get("key"), str(item.get("citation") or "").strip("[] ")
                if key in catalogue and cite in tags and not DOSE_RE.search(str(item.get("why"))):
                    desc, due = recommend.CATALOGUE[key]
                    db.add(Intervention(
                        plan_id=plan.id, encounter_id=enc.id, intervention_type=key,
                        description=desc, due_offset_days=due,
                        status=InterventionStatus.AWAITING_APPROVAL,
                        rationale=(f"From \"{tags[cite]['title']}\" [{cite}]: "
                                   f"{str(item.get('why'))[:200]}")[:300]))
                    extra_keys.append(key)
            # --- report summary and guide
            bullets = [str(b)[:200] for b in (out.get("report_summary") or []) if str(b).strip()]
            summary = "\n".join(f"- {b}" for b in bullets[:4]) or None
            draft = str(out.get("discharge_guide") or "").strip()
            if draft and not DOSE_RE.search(draft) and len(draft) > 80:
                guide = draft[:3000]
            ai_used = True
        except llm.LLMUnavailable as exc:
            ai_error = str(exc)
            log.warning("AI draft unavailable, using rules only: %s", exc)

    db.flush()
    ivs = workflow.plan_interventions(db, plan.id)
    plan.actions_json = workflow._snapshot(ivs)
    plan.suggested_actions_json = [{"id": iv.id, "intervention_type": iv.intervention_type,
                                    "description": iv.description,
                                    "due_offset_days": iv.due_offset_days} for iv in ivs]
    plan.guide_text, plan.guide_language = guide, "en"
    plan.guide_ai_drafted = ai_used
    plan.report_summary = summary
    plan.citations_json = [{"tag": t, "title": g["title"], "passage": g["passage"],
                            "text": g["text"][:500]} for t, g in tags.items()]
    plan.llm_model = ai_governance.model(db) if ai_used else None
    audit_chain.record(db, user, "encounter.evaluate", "encounter", enc.id, {
        "prediction_id": pred.id, "probability": round(pred.probability, 6), "band": pred.band,
        "plan_id": plan.id, "ai_used": ai_used, "ai_error": ai_error,
        "ai_features": [f for f, ok in can.items() if ok], "model": plan.llm_model,
        "guideline_passages": len(tags), "ai_added_actions": extra_keys})
    return {"plan": present.plan_out(db, plan), "ai_used": ai_used, "ai_error": ai_error,
            "rules_only": not ai_used, "ai_features": can}


def translate_guide(db: Session, plan, language: str, user: User) -> dict:
    if language not in LANGUAGES or language == "en":
        raise workflow.bad_request("bad_language", "Choose a supported language")
    if not plan.guide_text:
        raise workflow.bad_request("no_guide", "There is no discharge guide to translate")
    ai_governance.require(db, "translation", user)
    try:
        out = llm.chat_json(
            "You translate patient discharge instructions. Keep meaning exactly; keep the "
            "headings; plain words; do not add or remove advice. Reply as JSON "
            '{"text": "..."}.',
            f"Translate into {LANGUAGES[language]}:\n\n{plan.guide_text}", max_tokens=2500,
            model=ai_governance.model(db))
    except llm.LLMUnavailable as exc:
        raise workflow.bad_request("ai_unavailable",
                                   f"Translation needs the AI service ({exc})", 503) from None
    text = str(out.get("text") or "").strip()
    if not text or DOSE_RE.search(text) and not DOSE_RE.search(plan.guide_text):
        raise workflow.bad_request("bad_translation", "The translation could not be used", 502)
    tr = dict(plan.translations_json or {})
    tr[language] = {"text": text[:6000], "machine": True, "model": ai_governance.model(db),
                    "at": clock.now().isoformat()}
    plan.translations_json = tr
    audit_chain.record(db, user, "plan.translate", "care_plan", plan.id, {"language": language})
    return tr[language]


def reports_for(db: Session, patient_id: int) -> list[ClinicalReport]:
    return list(db.scalars(select(ClinicalReport).where(ClinicalReport.patient_id == patient_id)
                           .order_by(ClinicalReport.id.desc())))
