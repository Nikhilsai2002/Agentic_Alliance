"""Serialisers shared by routes. Every number comes from stored rows."""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.ml.explain_path import LABEL as PATH_LABEL
from app.ml.explain_path import SCOPE_NOTE
from app.ml.features import MEDICATION_COLUMNS, icd9_chapter
from app.models import (
    CarePlan,
    ClinicalReview,
    Encounter,
    Escalation,
    FollowUpRecord,
    Intervention,
    Outcome,
    Patient,
    Readiness,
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
    "RECOMMENDED": "Recommended", "AWAITING_APPROVAL": "Awaiting clinician approval",
    "APPROVED": "Approved", "ASSIGNED": "Assigned", "IN_PROGRESS": "In progress",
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
    return enc.time_in_hospital


def encounter_summary(db: Session, enc: Encounter) -> dict:
    p = enc.patient
    plan = workflow.current_plan(db, enc.id)
    return {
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
        "due_at": iso(iv.due_at), "status": iv.status.value, "display_status": status,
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
                              "outpatient": enc.number_outpatient},
        "labs": {"hba1c": enc.A1Cresult or "not measured",
                 "glucose_serum": enc.max_glu_serum or "not measured",
                 "lab_procedures": enc.num_lab_procedures, "procedures": enc.num_procedures},
        "source": "UCI Diabetes 130-US Hospitals record attached to a synthetic patient",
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
        "sections": {
            "your_stay": f"You stayed in hospital for {enc.time_in_hospital or '?'} days "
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
                            .order_by(RiskPrediction.id)))
    return {
        **encounter_summary(db, enc),
        "demographics": {"mrn": p.mrn, "full_name": p.full_name, "sex": p.sex,
                         "age_band": p.age_band, "preferred_language": p.preferred_language,
                         "phone": ("•••• " + p.phone_e164[-4:]) if p.phone_e164 else None,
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
                             "note": i.note, "done_at": iso(i.done_at)} for i in items],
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
    }
