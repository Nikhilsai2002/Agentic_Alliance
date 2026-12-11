"""Serialisers shared by routes. Every number comes from stored rows."""
from __future__ import annotations

import datetime as dt

from sqlalchemy import select
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.ml.explain_path import LABEL as PATH_LABEL
from app.ml.explain_path import SCOPE_NOTE
from app.ml.features import MEDICATION_COLUMNS, icd9_chapter
from app.models import (
    CarePlan,
    ClinicalReport,
    ClinicalReview,
    Encounter,
    EncounterStatus,
    Escalation,
    FollowUpRecord,
    Intervention,
    Outcome,
    Patient,
    Readiness,
    ReviewStatus,
    RiskPrediction,
    User,
)
from app.services import workflow

READINESS_LABELS = {
    Readiness.NOT_ASSESSED: "Pending assessment",
    Readiness.FIT_FOR_DISCHARGE: "Fit for discharge",
    Readiness.DISCHARGE_POSTPONED: "Discharge postponed",
    Readiness.NOT_FIT_FOR_DISCHARGE: "Not fit for discharge",
}
INTERVENTION_LABELS = {
    "RECOMMENDED": "Recommended", "AWAITING_APPROVAL": "Awaiting doctor approval",
    "APPROVED": "Approved", "ASSIGNED": "Pending", "IN_PROGRESS": "Scheduled",
    "COMPLETED": "Completed", "CANCELLED": "Cancelled", "REJECTED": "Rejected",
    "ESCALATED": "Escalated", "OVERDUE": "Overdue",
}


def iso(d):
    return d.isoformat() if d else None


def user_name(db: Session, uid: int | None) -> str | None:
    if not uid:
        return None
    u = db.get(User, uid)
    return u.full_name if u else None


def risk_brief(pred: RiskPrediction | None) -> dict | None:
    if not pred:
        return None
    return {"prediction_id": pred.id, "probability": pred.probability, "band": pred.band,
            "times_baseline": pred.times_baseline, "model_version": pred.model_version,
            "stage": pred.prediction_stage, "timestamp": iso(pred.created_at),
            "confidence": (pred.confidence_json or {}).get("level")}


def length_of_stay(enc: Encounter) -> int | None:
    if enc.time_in_hospital is not None:
        return enc.time_in_hospital
    from app.services import scoring  # noqa: PLC0415 - avoid an import cycle

    return scoring.stay_days(enc)  # so far, for a patient still in hospital


def doctor_status(enc: Encounter, plan: CarePlan | None) -> str:
    """Doctor queue state: AWAITING_EVALUATION | READY_FOR_REVIEW | HELD | APPROVED | ..."""
    if enc.status == EncounterStatus.DISCHARGED:
        return "APPROVED"
    if enc.readiness in (Readiness.NOT_FIT_FOR_DISCHARGE, Readiness.DISCHARGE_POSTPONED):
        return "HELD"
    if (plan and enc.readiness == Readiness.FIT_FOR_DISCHARGE
            and plan.status in (ReviewStatus.APPROVED, ReviewStatus.MODIFIED)):
        return "AWAITING_COORDINATOR"  # doctor approved; coordinator checklist + discharge
    if not enc.evaluated_at or not plan:
        return "AWAITING_EVALUATION"
    if plan.status == ReviewStatus.PENDING:
        return "READY_FOR_REVIEW"
    return "PLAN_DECIDED"


def encounter_summary(db: Session, enc: Encounter) -> dict:
    p = enc.patient
    plan = workflow.current_plan(db, enc.id)
    return {
        "ward": enc.ward, "bed_number": enc.bed_number,
        "discharge_disposition": enc.discharge_disposition,
        "attending_id": enc.attending_clinician_id,
        "coordinator": user_name(db, enc.assigned_coordinator_id),
        "coordinator_id": enc.assigned_coordinator_id,
        "coordinator_assigned_at": iso(enc.coordinator_assigned_at or (
            enc.admitted_at if enc.assigned_coordinator_id else None)),
        "is_readmission": enc.is_readmission, "high_priority": enc.high_priority,
        "readmission_of_id": enc.readmission_of_id,
        "evaluated_at": iso(enc.evaluated_at),
        "doctor_status": doctor_status(enc, plan),
        "id": enc.id, "encounter_code": enc.encounter_code,
        "patient": {"id": p.id, "mrn": p.mrn, "full_name": p.full_name, "sex": p.sex,
                    "age_band": p.age_band, "is_synthetic": p.is_synthetic},
        "department": {"id": enc.department_id, "name": enc.department.name},
        "status": enc.status.value, "readiness": enc.readiness.value,
        "readiness_label": READINESS_LABELS[enc.readiness],
        "readiness_reason": enc.readiness_reason,
        "admitted_at": iso(enc.admitted_at), "discharged_at": iso(enc.discharged_at),
        "length_of_stay": length_of_stay(enc),
        "attending": user_name(db, enc.attending_clinician_id),
        "risk": risk_brief(workflow.latest_prediction(db, enc.id)),
        "plan_status": plan.status.value if plan else None,
        "is_synthetic": enc.is_synthetic,
    }


def intervention_out(db: Session, iv: Intervention, now=None) -> dict:
    status = workflow.display_status(iv, now)
    return {
        "id": iv.id, "plan_id": iv.plan_id, "encounter_id": iv.encounter_id,
        "intervention_type": iv.intervention_type, "description": iv.description,
        "rationale": iv.rationale, "due_offset_days": iv.due_offset_days,
        "due_at": iso(iv.due_at), "scheduled_for": iso(iv.scheduled_for),
        "hours_to_due": (round((iv.due_at - (now or clock.now())).total_seconds() / 3600, 1)
                         if iv.due_at else None),
        "status": iv.status.value, "display_status": status,
        "display_label": INTERVENTION_LABELS[status], "overdue": status == "OVERDUE",
        "assigned_coordinator_id": iv.assigned_coordinator_id,
        "assigned_coordinator": user_name(db, iv.assigned_coordinator_id),
        "completed_at": iso(iv.completed_at), "coordinator_comments": iv.coordinator_comments,
        "updated_at": iso(iv.updated_at),
    }


def plan_out(db: Session, plan: CarePlan | None) -> dict | None:
    if not plan:
        return None
    now = clock.now()
    return {
        "id": plan.id, "version": plan.version, "status": plan.status.value,
        "is_current": plan.is_current, "prediction_id": plan.prediction_id,
        "clinician": user_name(db, plan.clinician_id),
        "clinician_comments": plan.clinician_comments, "approved_at": iso(plan.approved_at),
        "created_at": iso(plan.created_at),
        "guide_text": plan.guide_text, "guide_ai_drafted": plan.guide_ai_drafted,
        "translations": plan.translations_json or {},
        "report_summary": plan.report_summary, "citations": plan.citations_json or [],
        "llm_model": plan.llm_model, "approved_with_changes": plan.approved_with_changes,
        "interventions": [intervention_out(db, iv, now)
                          for iv in workflow.plan_interventions(db, plan.id)],
    }


def escalation_out(db: Session, esc: Escalation) -> dict:
    enc = db.get(Encounter, esc.encounter_id)
    now = clock.now()
    elapsed = (now - esc.opened_at).total_seconds() / 60
    return {
        "id": esc.id, "encounter_id": esc.encounter_id,
        "encounter_code": enc.encounter_code if enc else None,
        "patient": {"mrn": enc.patient.mrn, "full_name": enc.patient.full_name} if enc else None,
        "department": enc.department.name if enc else None,
        "source": esc.source, "severity": esc.severity.value, "status": esc.status.value,
        "display_status": workflow.ESCALATION_DISPLAY[esc.status],
        "reported_concern": esc.reported_concern, "raised_by": user_name(db, esc.raised_by),
        "opened_at": iso(esc.opened_at), "ack_at": iso(esc.ack_at),
        "ack_by": user_name(db, esc.ack_by), "sla_ack_minutes": esc.sla_ack_minutes,
        "minutes_open": round(elapsed, 1),
        "sla_breached": esc.ack_at is None and elapsed > esc.sla_ack_minutes,
        "assessment": (esc.assessment_json or {}).get("decision"),
        "next_step": workflow.ASSESSMENT_NEXT.get((esc.assessment_json or {}).get("decision")),
        "resolution_note": esc.resolution_note, "resolved_at": iso(esc.resolved_at),
        "level": esc.level,
    }


def follow_up_out(db: Session, r: FollowUpRecord) -> dict:
    return {
        "id": r.id, "intervention_id": r.intervention_id, "call_at": iso(r.call_at),
        "attempt_number": r.attempt_number, "contact_successful": r.contact_successful,
        "patient_feedback": r.patient_feedback, "symptoms": r.symptoms or [],
        "next_action": r.next_action, "next_follow_up_at": iso(r.next_follow_up_at),
        "comments": r.note, "escalation_id": r.escalation_id,
        "recorded_by": user_name(db, r.user_id), "created_at": iso(r.created_at),
    }


def medical_history(enc: Encounter) -> dict:
    meds = enc.medications_json or {}
    on = [{"name": m, "status": str(meds.get(m))} for m in MEDICATION_COLUMNS
          if meds.get(m) not in (None, "No", "")]
    diags = [{"code": c, "group": icd9_chapter(c)} for c in (enc.diag_1, enc.diag_2, enc.diag_3)
             if c]
    return {
        "diagnoses": diags, "number_diagnoses": enc.number_diagnoses,
        "medications": on, "num_medications": enc.num_medications,
        "medication_change": enc.change, "diabetes_medication": enc.diabetesMed,
        "prior_year_visits": {"inpatient": enc.number_inpatient,
                              "emergency": enc.number_emergency,
                              "outpatient": enc.number_outpatient,
                              "from_abha": bool(enc.abha_consent_id)},
        "labs": {"hba1c": enc.A1Cresult or "not measured",
                 "glucose_serum": enc.max_glu_serum or "not measured",
                 "lab_procedures": enc.num_lab_procedures, "procedures": enc.num_procedures},
        "source": ("UCI Diabetes 130-US Hospitals record attached to a synthetic patient"
                   if enc.source_encounter_ref else
                   "Entered at admission" + (" with past-year visits from ABHA records"
                                             if enc.abha_consent_id else "")),
    }


def discharge_summary(db: Session, enc: Encounter) -> dict:
    plan = workflow.current_plan(db, enc.id)
    approved = plan and plan.status.value in ("APPROVED", "MODIFIED")
    pred = workflow.latest_prediction(db, enc.id)
    group = icd9_chapter(enc.diag_1)
    activities = ([iv.description for iv in workflow.plan_interventions(db, plan.id)
                   if iv.status.value not in ("CANCELLED", "REJECTED")] if approved else [])
    s = get_settings()
    return {
        "status": "ready" if approved else "awaiting_plan_approval",
        "note": "Generated from approved records only. Clinician must review before use.",
        # The doctor-approved plain-language guide (AI-drafted then edited), when present
        "guide_text": plan.guide_text if plan else None,
        "guide_approved": bool(approved and plan.guide_text),
        "translations": (plan.translations_json or {}) if plan else {},
        "sections": {
            "your_stay": f"You stayed in hospital for {length_of_stay(enc)} days "
                         f"({enc.department.name}). Main reason: {group} condition.",
            "your_medicines": ("Your medicines were changed during this stay. Use the new "
                               "schedule your care team gave you, and ask if anything is unclear."
                               if enc.change == "Ch" else
                               "Keep taking your medicines as your care team advised."),
            "follow_up": activities,
            "warning_signs": ["Chest pain", "Severe breathlessness", "Fainting or confusion",
                              "High fever", "Swelling that is getting worse"],
            "emergency": s.emergency_text_en,
        },
        "medication_flags": [f["text"] for f in (pred.medication_flags_json or [])] if pred else [],
        "language": "en",
    }


def follow_up_window(enc: Encounter) -> dict | None:
    """Day N of the 30-day follow-up after discharge, and how the plan was closed."""
    if enc.status != EncounterStatus.DISCHARGED or not enc.discharged_at:
        return None
    days = (clock.now() - enc.discharged_at).total_seconds() / 86400
    return {
        "day": max(int(days) + 1, 1), "length": workflow.FOLLOW_UP_DAYS,
        "ends_at": iso(enc.discharged_at + dt.timedelta(days=workflow.FOLLOW_UP_DAYS)),
        "can_complete": days >= workflow.FOLLOW_UP_DAYS,
        "closed_at": iso(enc.follow_up_closed_at), "closure": enc.follow_up_closure,
        "closure_label": {**workflow.CLOSURES, "readmitted": "Readmitted"}.get(
            enc.follow_up_closure or ""),
        "closure_note": enc.follow_up_closure_note,
    }


def readmission_link(db: Session, enc: Encounter) -> dict:
    """The stay this one readmits (`of`) and the stay that readmitted it (`as`)."""
    prev = db.get(Encounter, enc.readmission_of_id) if enc.readmission_of_id else None
    nxt = db.scalar(select(Encounter).where(Encounter.readmission_of_id == enc.id)
                    .order_by(Encounter.id.desc()).limit(1))

    def day(a, b) -> int | None:
        return int((b - a).total_seconds() // 86400) + 1 if a and b else None
    from app.services import readmission  # local: readmission imports workflow/beds
    c = readmission.check(db, enc) if enc.status == EncounterStatus.DISCHARGED else None
    return {
        # Server-side window (the Time Machine may move "now"): may this stay be readmitted?
        "window": {"open": bool(c and not c.problem), "day": c.day if c else None,
                   # why the coordinator may not readmit yet (doctor decision / consent)
                   "coordinator_block": (readmission.coordinator_gate(db, enc)
                                         if c and not c.problem else None)},
        # The doctor's "readmit" decision and the patient's answer to it
        "recommendation": readmission.recommendation_out(db, enc) if c else None,
        "of": None if not prev else {
            "id": prev.id, "encounter_code": prev.encounter_code,
            "discharged_at": iso(prev.discharged_at),
            "day_after_discharge": day(prev.discharged_at, enc.admitted_at)},
        "as": None if not nxt else {
            "id": nxt.id, "encounter_code": nxt.encounter_code, "status": nxt.status.value,
            "admitted_at": iso(nxt.admitted_at),
            "day_after_discharge": day(enc.discharged_at, nxt.admitted_at)},
    }


def report_out(r: ClinicalReport, db: Session) -> dict:
    return {"id": r.id, "patient_id": r.patient_id, "encounter_id": r.encounter_id,
            "kind": r.kind, "filename": r.filename, "content_type": r.content_type,
            "size_bytes": r.size_bytes, "indexed": r.chunk_count > 0,
            "passages": r.chunk_count,
            # No uploader on a lab report = delivered by the (simulated) lab system
            "uploaded_by": user_name(db, r.uploaded_by) if r.uploaded_by or r.kind != "lab"
                           else "Lab system (simulated)",
            "created_at": iso(r.created_at),
            "preview": (r.text or "")[:400]}


def front_desk_detail(db: Session, enc: Encounter) -> dict:
    """Front Desk sees registration, stay, assignment and reports — no risk or plan."""
    p: Patient = enc.patient
    others = list(db.scalars(select(Encounter).where(Encounter.patient_id == p.id)
                             .order_by(Encounter.admitted_at.desc())))
    summary = encounter_summary(db, enc)
    summary["risk"] = None
    return {
        **summary,
        "view": "front_desk",
        "readmission_link": readmission_link(db, enc),
        "demographics": {"mrn": p.mrn, "full_name": p.full_name, "sex": p.sex,
                         "age_band": p.age_band, "preferred_language": p.preferred_language,
                         "phone": p.phone_e164, "email": p.email,
                         "email_consent": email_consent(db, p),
                         "is_synthetic": p.is_synthetic,
                         "aadhaar": f"XXXX XXXX {p.aadhaar_last4}" if p.aadhaar_last4 else None},
        "encounters": [{"id": e.id, "encounter_code": e.encounter_code,
                        "department": e.department.name, "status": e.status.value,
                        "admitted_at": iso(e.admitted_at), "discharged_at": iso(e.discharged_at),
                        "is_readmission": e.is_readmission, "current": e.id == enc.id}
                       for e in others],
        "reports": [report_out(r, db) for r in db.scalars(
            select(ClinicalReport).where(ClinicalReport.patient_id == p.id)
            .order_by(ClinicalReport.id.desc()))],
    }


def encounter_detail(db: Session, enc: Encounter) -> dict:
    """Full patient record for the clinician tabs (also the U08 Brief source)."""
    p: Patient = enc.patient
    pred = workflow.latest_prediction(db, enc.id)
    drivers = (pred.drivers_json or []) if pred else []
    plans = list(db.scalars(select(CarePlan).where(CarePlan.encounter_id == enc.id)
                            .order_by(CarePlan.version.desc())))
    reviews = list(db.scalars(select(ClinicalReview).where(ClinicalReview.encounter_id == enc.id)
                              .order_by(ClinicalReview.id.desc())))
    others = list(db.scalars(select(Encounter).where(Encounter.patient_id == p.id)
                             .order_by(Encounter.admitted_at.desc())))
    outcome = db.scalar(select(Outcome).where(Outcome.encounter_id == enc.id))
    items = workflow.ensure_readiness_items(db, enc)
    preds = list(db.scalars(select(RiskPrediction).where(RiskPrediction.encounter_id == enc.id)
                            .order_by(RiskPrediction.id))) if workflow.is_evaluated(enc) else []
    coord = db.get(User, enc.assigned_coordinator_id) if enc.assigned_coordinator_id else None
    return {
        **encounter_summary(db, enc),
        "demographics": {"mrn": p.mrn, "full_name": p.full_name, "sex": p.sex,
                         "age_band": p.age_band, "preferred_language": p.preferred_language,
                         "phone": ("•••• " + p.phone_e164[-4:]) if p.phone_e164 else None,
                         "email": mask_email(p.email),
                         "is_synthetic": p.is_synthetic},
        "medical_history": medical_history(enc),
        "encounters": [{"id": e.id, "encounter_code": e.encounter_code,
                        "department": e.department.name, "status": e.status.value,
                        "admitted_at": iso(e.admitted_at), "discharged_at": iso(e.discharged_at),
                        "current": e.id == enc.id} for e in others],
        "prediction": None if not pred else {
            **risk_brief(pred),
            "base_rate": pred.probability / pred.times_baseline if pred.times_baseline else None,
            "confidence": pred.confidence_json, "medication_flags": pred.medication_flags_json,
            "label": "Calibrated probability of readmission within 30 days. "
                     "Bands are prototype settings, not clinically validated.",
        },
        "prediction_history": [risk_brief(x) for x in preds],
        "evaluated_at": iso(enc.evaluated_at),
        "evaluated_by": user_name(db, enc.evaluated_by),
        "readmission_link": readmission_link(db, enc),
        "care_coordinator": None if not coord else {
            "id": coord.id, "full_name": coord.full_name, "username": coord.username,
            "email": coord.email, "is_active": coord.is_active,
            "department": coord.department.name if coord.department else "All departments"},
        "explanation": None if not pred else {
            "label": PATH_LABEL if pred.explainer == "path" else "SHAP (TreeExplainer)",
            "scope_note": SCOPE_NOTE,
            "increases": [d for d in drivers if d["contribution"] > 0][:6],
            "decreases": [d for d in drivers if d["contribution"] < 0][:6],
        },
        "plan": plan_out(db, plans[0] if plans and plans[0].is_current else None),
        "plan_history": [{"id": x.id, "version": x.version, "status": x.status.value,
                          "created_at": iso(x.created_at)} for x in plans],
        "reviews": [{"id": r.id, "status": r.status.value, "reason_code": r.reason_code,
                     "comment": r.comment, "reviewer": user_name(db, r.reviewer_id),
                     "decided_at": iso(r.decided_at)} for r in reviews],
        "readiness_items": [{"item_key": i.item_key,
                             "label": workflow.READINESS_LABELS[i.item_key],
                             "status": i.status.value, "owner_role": i.owner_role,
                             "note": i.note, "done_at": iso(i.done_at),
                             "done_by": user_name(db, i.done_by)} for i in items],
        "handover_pending": workflow.handover_pending(db, enc),
        "activities_to_set_up": len(workflow.activities_to_set_up(db, enc))
        if enc.status == EncounterStatus.ADMITTED else 0,
        "follow_up": follow_up_window(enc),
        "follow_ups": [follow_up_out(db, r) for r in db.scalars(
            select(FollowUpRecord).where(FollowUpRecord.encounter_id == enc.id)
            .order_by(FollowUpRecord.id.desc()))],
        "escalations": [escalation_out(db, e) for e in db.scalars(
            select(Escalation).where(Escalation.encounter_id == enc.id)
            .order_by(Escalation.id.desc()))],
        "outcome": None if not outcome else {
            "status": outcome.status.value, "verified_by": user_name(db, outcome.verified_by),
            "verified_at": iso(outcome.verified_at), "is_simulated": outcome.is_simulated},
        "discharge_summary": discharge_summary(db, enc),
        "reports": [report_out(r, db) for r in db.scalars(
            select(ClinicalReport).where(ClinicalReport.patient_id == p.id)
            .order_by(ClinicalReport.id.desc()))],
        "view": "clinical",
    }


def mask_email(email: str | None) -> str | None:
    if not email or "@" not in email:
        return None
    local, domain = email.split("@", 1)
    return f"{local[:2]}•••@{domain}"


def email_consent(db, patient) -> bool:
    from app.models import Consent
    latest = db.scalar(select(Consent).where(Consent.patient_id == patient.id,
                                             Consent.channel == "email")
                       .order_by(Consent.granted_at.desc(), Consent.id.desc()).limit(1))
    return bool(latest and latest.revoked_at is None and "reminders" in (latest.purposes or []))
