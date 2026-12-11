"""One-click 30-day readmission of a discharged patient.

A patient on an active care plan gets worse; the care coordinator (or the doctor after an
escalation, or the front desk when the patient walks in) readmits them. Everything else is
automatic:

- a new admission opens for the same patient in the same department, carrying the previous
  stay's clinical record (diagnoses, diabetes markers, medicines, demographics) and one more
  prior inpatient stay;
- the doctor is the previous attending (if still active in that department), otherwise the
  department's doctor with the fewest inpatients; the coordinator is the one who ran the
  care plan (else the department's coordinator);
- the next free bed in the department is allocated;
- the previous stay is closed: its 30-day outcome is recorded as READMITTED, open follow-up
  activities are cancelled and open escalations resolved, so reminders and worklists stop;
- the doctor, the coordinator and the department's front desk are notified.

Risk is still shown only after the doctor evaluates the new admission.
"""
from __future__ import annotations

import re
from dataclasses import dataclass

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import clock
from app.models import (
    Encounter,
    EncounterStatus,
    Escalation,
    EscalationStatus,
    Intervention,
    InterventionStatus,
    Notification,
    OutcomeStatus,
    Role,
    User,
)
from app.services import audit_chain, beds, workflow

WINDOW_DAYS = 30
IS = InterventionStatus
OPEN_ACTIVITY = {IS.APPROVED, IS.ASSIGNED, IS.IN_PROGRESS, IS.ESCALATED}
# How the patient comes back (UCI admission type / source ids)
ROUTES = {
    "emergency": {"label": "Through the emergency department",
                  "admission_type_id": 1, "admission_source_id": 7},
    "referral": {"label": "Direct admission, referred by the care team",
                 "admission_type_id": 2, "admission_source_id": 1},
}
CARRIED = ["age", "gender", "diag_1", "diag_2", "diag_3", "max_glu_serum", "A1Cresult",
           "change", "diabetesMed", "insulin", "number_outpatient", "number_emergency"]


def _err(code: str, message: str, status: int = 409) -> HTTPException:
    return HTTPException(status, {"code": code, "message": message})


def days_since_discharge(enc: Encounter) -> float | None:
    if not enc.discharged_at:
        return None
    return (clock.now() - enc.discharged_at).total_seconds() / 86400


def readmitted_as(db: Session, enc: Encounter) -> Encounter | None:
    return db.scalar(select(Encounter).where(Encounter.readmission_of_id == enc.id)
                     .order_by(Encounter.id.desc()).limit(1))


def _department_staff(db: Session, role: Role, dept_id: int) -> list[User]:
    return list(db.scalars(select(User).where(
        User.role == role, User.is_active.is_(True), User.department_id == dept_id)
        .order_by(User.id)))


def pick_doctor(db: Session, prev: Encounter) -> User | None:
    """The previous attending when still active in this department; otherwise the
    department's doctor with the fewest current inpatients."""
    doc = db.get(User, prev.attending_clinician_id) if prev.attending_clinician_id else None
    if doc and doc.is_active and doc.role == Role.CLINICIAN and doc.department_id in (
            None, prev.department_id):
        return doc
    doctors = _department_staff(db, Role.CLINICIAN, prev.department_id) or list(db.scalars(
        select(User).where(User.role == Role.CLINICIAN, User.is_active.is_(True),
                           User.department_id.is_(None)).order_by(User.id)))
    if not doctors:
        return None

    def load(u: User) -> int:
        return db.scalar(select(func.count(Encounter.id)).where(
            Encounter.attending_clinician_id == u.id,
            Encounter.status == EncounterStatus.ADMITTED)) or 0
    return min(doctors, key=load)


def pick_coordinator(db: Session, prev: Encounter) -> User | None:
    """The coordinator who ran the care plan, else the stay's coordinator, else the
    department's coordinator."""
    ran_plan = db.scalar(select(Intervention.assigned_coordinator_id).where(
        Intervention.encounter_id == prev.id, Intervention.assigned_coordinator_id.is_not(None))
        .order_by(Intervention.id.desc()).limit(1))
    for uid in (ran_plan, prev.assigned_coordinator_id):
        u = db.get(User, uid) if uid else None
        if u and u.is_active and u.role == Role.COORDINATOR and u.department_id in (
                None, prev.department_id):
            return u
    return workflow.pick_coordinator(db, prev)


@dataclass
class Check:
    prev: Encounter
    day: int | None
    problem: str | None  # why it cannot be readmitted, or None


def coordinator_gate(db: Session, prev: Encounter) -> str | None:
    """Readmitting is a clinical decision. The coordinator readmits only after the doctor
    has answered an escalation with "readmit" and the patient has agreed to come in. The
    doctor and the front desk (an emergency arrival) are not held. None = allowed."""
    esc = workflow.readmit_recommendation(db, prev)
    if not esc:
        return ("Readmission needs the doctor's decision: escalate the patient's symptoms and "
                "the doctor can recommend readmission")
    consent = (esc.assessment_json or {}).get("consent")
    if not consent:
        return "The doctor recommended readmission: record the patient's agreement first"
    if not consent.get("agreed"):
        return "The patient declined readmission; record their agreement if they change their mind"
    return None


def recommendation_out(db: Session, prev: Encounter) -> dict | None:
    esc = workflow.readmit_recommendation(db, prev)
    if not esc:
        return None
    a = esc.assessment_json or {}
    consent = a.get("consent")
    by = db.get(User, a["by"]) if a.get("by") else None
    return {
        "escalation_id": esc.id, "by": by.full_name if by else None,
        "at": esc.resolved_at.isoformat() if esc.resolved_at else None,
        "note": esc.resolution_note, "concern": esc.reported_concern,
        "consent": None if not consent else {
            "agreed": bool(consent.get("agreed")), "at": consent.get("at"),
            "note": consent.get("note"),
            "by": (db.get(User, consent["by"]).full_name if consent.get("by") else None)},
    }


def check(db: Session, prev: Encounter, user: User | None = None) -> Check:
    """`user`: the coordinator also needs the doctor's readmit decision and the patient's
    agreement (coordinator_gate). The doctor and the front desk are not held."""
    days = days_since_discharge(prev)
    day = int(days) + 1 if days is not None else None  # "day 5" = during the 5th day
    problem = None
    if prev.status != EncounterStatus.DISCHARGED:
        problem = "Only a discharged patient can be readmitted"
    elif readmitted_as(db, prev):
        problem = f"Already readmitted ({readmitted_as(db, prev).encounter_code})"
    elif db.scalar(select(Encounter).where(Encounter.patient_id == prev.patient_id,
                                           Encounter.status == EncounterStatus.ADMITTED)):
        problem = "The patient is already admitted"
    elif days is None or days > WINDOW_DAYS:
        problem = (f"More than {WINDOW_DAYS} days since discharge: admit as a new patient "
                   "from the front desk")
    elif user is not None and user.role == Role.COORDINATOR:
        problem = coordinator_gate(db, prev)
    return Check(prev, day, problem)


def preview(db: Session, prev: Encounter, user: User | None = None) -> dict:
    c = check(db, prev, user)
    doc, coord = pick_doctor(db, prev), pick_coordinator(db, prev)
    try:
        ward, bed = beds.allocate(db, prev.department, None, None)
        bed_text, bed_problem = " · ".join(filter(None, [ward, bed and f"Bed {bed}"])), None
    except HTTPException as exc:
        bed_text, bed_problem = None, exc.detail["message"]
    open_activities = db.scalar(select(func.count(Intervention.id)).where(
        Intervention.encounter_id == prev.id, Intervention.status.in_(OPEN_ACTIVITY))) or 0
    open_escalations = db.scalar(select(func.count(Escalation.id)).where(
        Escalation.encounter_id == prev.id, Escalation.status != EscalationStatus.RESOLVED)) or 0
    problem = c.problem or bed_problem or (None if doc else "No active doctor in this department")
    return {
        "allowed": problem is None, "problem": problem,
        "day_after_discharge": c.day, "window_days": WINDOW_DAYS,
        "discharged_at": prev.discharged_at.isoformat() if prev.discharged_at else None,
        "department": prev.department.name,
        "doctor": {"id": doc.id, "full_name": doc.full_name,
                   "same_as_before": doc.id == prev.attending_clinician_id} if doc else None,
        "coordinator": {"id": coord.id, "full_name": coord.full_name} if coord else None,
        "bed": bed_text,
        "closes": {"open_activities": open_activities, "open_escalations": open_escalations},
        "routes": {k: v["label"] for k, v in ROUTES.items()},
    }


def encounter_code(db: Session, enc: Encounter, mrn: str) -> str:
    """ENC + MRN digits for a first stay; ENC-00042 when that code is taken."""
    digits = mrn[1:] if re.fullmatch(r"P\d+", mrn) else None
    code = f"ENC{digits}" if digits else f"ENC-{enc.id:05d}"
    if db.scalar(select(Encounter).where(Encounter.encounter_code == code)):
        code = f"ENC-{enc.id:05d}"
    return code


def close_previous(db: Session, prev: Encounter, enc: Encounter, user: User) -> tuple[int, int]:
    """Close the previous stay's follow-up loop (used by one-click readmit and by the front
    desk's full admission form): 30-day outcome READMITTED, open activities cancelled, open
    escalations resolved. Returns (activities cancelled, escalations resolved)."""
    now = clock.now()
    workflow.record_outcome(db, prev, OutcomeStatus.READMITTED_30D, user)
    if not prev.follow_up_closed_at:
        prev.follow_up_closed_at, prev.follow_up_closed_by = now, user.id
        prev.follow_up_closure = "readmitted"
    days = (enc.admitted_at - prev.discharged_at).total_seconds() / 86400 \
        if prev.discharged_at and enc.admitted_at else None
    day = f"day {int(days) + 1}" if days is not None else "within 30 days"
    note = f"Readmitted on {day} after discharge ({enc.encounter_code})"
    cancelled = 0
    for iv in db.scalars(select(Intervention).where(Intervention.encounter_id == prev.id,
                                                    Intervention.status.in_(OPEN_ACTIVITY))):
        iv.status, iv.updated_at = IS.CANCELLED, now
        iv.coordinator_comments = (f"{iv.coordinator_comments}\n" if iv.coordinator_comments
                                   else "") + note
        cancelled += 1
    resolved = 0
    for esc in db.scalars(select(Escalation).where(Escalation.encounter_id == prev.id,
                                                   Escalation.status != EscalationStatus.RESOLVED)):
        esc.status, esc.resolved_at = EscalationStatus.RESOLVED, now
        esc.ack_at, esc.ack_by = esc.ack_at or now, esc.ack_by or user.id
        esc.assessment_json = {"decision": "readmitted", "by": user.id}
        esc.resolution_note = note
        resolved += 1
    return cancelled, resolved


def readmit(db: Session, prev: Encounter, user: User, reason: str, route: str) -> Encounter:
    c = check(db, prev, user)
    if c.problem:
        raise _err("cannot_readmit", c.problem)
    if route not in ROUTES:
        raise _err("bad_route", "Choose how the patient arrives", 422)
    doc = pick_doctor(db, prev)
    if not doc:
        raise _err("no_doctor", f"{prev.department.name} has no active doctor")
    coord = pick_coordinator(db, prev)
    ward, bed = beds.allocate(db, prev.department, None, None)
    now = clock.now()
    enc = Encounter(
        patient_id=prev.patient_id, department_id=prev.department_id,
        is_synthetic=prev.is_synthetic, admitted_at=now,
        attending_clinician_id=doc.id,
        assigned_coordinator_id=coord.id if coord else None,
        coordinator_assigned_at=now if coord else None,
        ward=ward, bed_number=bed,
        is_readmission=True, readmission_of_id=prev.id, high_priority=True,
        medications_json=dict(prev.medications_json or {}),
        abha_consent_id=prev.abha_consent_id,
        admission_type_id=ROUTES[route]["admission_type_id"],
        admission_source_id=ROUTES[route]["admission_source_id"],
        number_inpatient=(prev.number_inpatient or 0) + 1,
        **{k: getattr(prev, k) for k in CARRIED})
    db.add(enc)
    db.flush()
    enc.encounter_code = encounter_code(db, enc, enc.patient.mrn)
    from app.services import lab_feed  # local import: lab_feed imports models only
    lab_feed.attach_safely(db, enc)  # the new stay gets its own simulated lab report

    cancelled, resolved = close_previous(db, prev, enc, user)

    who = enc.patient.full_name
    where = " · ".join(filter(None, [ward, bed and f"Bed {bed}"]))
    db.add(Notification(user_id=doc.id, kind="readmission", ref=f"encounter:{enc.id}",
                        title=f"30-day READMISSION assigned to you: {who} ({enc.encounter_code}), "
                              f"day {c.day} after discharge"))
    if coord and coord.id != user.id:
        db.add(Notification(user_id=coord.id, kind="readmission", ref=f"encounter:{enc.id}",
                            title=f"Your patient {who} was readmitted on day {c.day} "
                                  f"({enc.encounter_code})"))
    db.add(Notification(role=Role.FRONT_DESK.value, department_id=enc.department_id,
                        kind="readmission", ref=f"encounter:{enc.id}",
                        title=f"Readmission arriving: {who} ({enc.encounter_code}) · {where}"))
    audit_chain.record(db, user, "encounter.readmit", "encounter", enc.id, {
        "readmission_of": prev.id, "day_after_discharge": c.day, "route": route,
        "reason": reason, "doctor_id": doc.id, "coordinator_id": coord.id if coord else None,
        "ward": ward, "bed": bed, "cancelled_activities": cancelled,
        "resolved_escalations": resolved})
    return enc
