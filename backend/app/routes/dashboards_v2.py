"""Role-based dynamic aggregate analytics and operational quick actions.

Every endpoint uses live SQL queries, respects app.clock.now(), enforces
require_role(), and respects department scoping where applicable.
"""
from __future__ import annotations

import datetime as dt
import json
import math
import urllib.parse
import uuid

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.db import get_db
from app.ml import paths
from app.ml.features import build_features
from app.models import (
    Appointment,
    AuditLog,
    CarePlan,
    ClinicalReview,
    Consent,
    Department,
    Encounter,
    EncounterStatus,
    Escalation,
    EscalationStatus,
    FollowUpRecord,
    Intervention,
    InterventionStatus,
    MessageEvent,
    MessageStatus,
    Outcome,
    OutcomeStatus,
    Patient,
    Readiness,
    ReadinessItem,
    ReviewStatus,
    RiskPrediction,
    Role,
    ScheduledMessage,
    User,
)
from app.routes.admin import ACTIVITY
from app.routes.common import get_encounter
from app.security import require_role
from app.services import audit_chain, bands, present, scoping, workflow

router = APIRouter(tags=["analytics-v2"])
IS = InterventionStatus


def _date_window(
    days: int = 30, start_date: str | None = None, end_date: str | None = None
) -> tuple[dt.datetime, dt.datetime]:
    now = clock.now()
    if start_date:
        try:
            d0 = dt.date.fromisoformat(start_date)
            start = dt.datetime(d0.year, d0.month, d0.day, tzinfo=dt.UTC)
        except ValueError:
            raise HTTPException(422, {"code": "bad_date", "message": "Invalid start_date"}) from None
    else:
        start = now - dt.timedelta(days=max(1, min(days, 365)))
    if end_date:
        try:
            d1 = dt.date.fromisoformat(end_date)
            end = dt.datetime(d1.year, d1.month, d1.day, 23, 59, 59, tzinfo=dt.UTC)
        except ValueError:
            raise HTTPException(422, {"code": "bad_date", "message": "Invalid end_date"}) from None
    else:
        end = now
    if start > end:
        raise HTTPException(422, {"code": "bad_date_range", "message": "start_date after end_date"})
    return start, end


def _in_window(ts: dt.datetime | None, start: dt.datetime, end: dt.datetime) -> bool:
    return bool(ts and start <= ts <= end)


# ------------------------------------------------------------------ ADMIN
@router.get("/api/analytics/admin-summary")
def admin_summary(
    days: int = Query(30, ge=1, le=365),
    start_date: str | None = None,
    end_date: str | None = None,
    department_id: int | None = None,
    db: Session = Depends(get_db),
    _: User = Depends(require_role(Role.ADMIN)),
):
    start, end = _date_window(days, start_date, end_date)
    users = list(db.scalars(select(User)))
    role_labels = {
        Role.ADMIN.value: "Admin",
        Role.FRONT_DESK.value: "Front Desk",
        Role.CLINICIAN.value: "Doctor",
        Role.COORDINATOR.value: "Care coordinator",
        Role.LEADER.value: "Leadership",
    }
    by_role = []
    for r in Role:
        grp = [u for u in users if u.role == r]
        by_role.append({
            "role": r.value,
            "label": role_labels[r.value],
            "total": len(grp),
            "active": sum(1 for u in grp if u.is_active),
            "inactive": sum(1 for u in grp if not u.is_active),
        })

    dept_q = select(Department).order_by(Department.name)
    if department_id:
        dept_q = dept_q.where(Department.id == department_id)
    depts_out = []
    for d in db.scalars(dept_q):
        encs = list(db.scalars(select(Encounter).where(Encounter.department_id == d.id)))
        depts_out.append({
            "id": d.id,
            "name": d.name,
            "is_active": d.is_active,
            "bed_count": d.bed_count,
            "occupied_beds": sum(1 for e in encs if e.status == EncounterStatus.ADMITTED),
            "patients": len({e.patient_id for e in encs}),
            "admitted": sum(1 for e in encs if e.status == EncounterStatus.ADMITTED),
            "discharged": sum(1 for e in encs if e.status == EncounterStatus.DISCHARGED),
        })

    names = {u.id: u.full_name for u in users}
    recent_audit = [
        {
            "id": row.id,
            "at": present.iso(row.at),
            "user": names.get(row.actor_id, "System"),
            "role": row.actor_role,
            "action": row.action,
            "activity": ACTIVITY.get(row.action, row.action),
            "entity": row.entity,
            "entity_id": row.entity_id,
            "hash": row.hash[:12],
        }
        for row in db.scalars(select(AuditLog).order_by(AuditLog.id.desc()).limit(15))
    ]

    # Login activity trend over date window
    login_rows = list(
        db.scalars(
            select(AuditLog).where(
                AuditLog.action == "auth.login", AuditLog.at >= start, AuditLog.at <= end
            )
        )
    )
    day_counts: dict[str, int] = {}
    cur = start.date()
    end_d = end.date()
    while cur <= end_d:
        day_counts[cur.isoformat()] = 0
        cur += dt.timedelta(days=1)
    for r in login_rows:
        key = r.at.date().isoformat()
        if key in day_counts:
            day_counts[key] += 1
    login_trend = [{"date": k, "logins": v} for k, v in sorted(day_counts.items())]

    # Live dynamic KPIs, activity trend, and sparklines filtered by window & department
    scoped_enc_q = select(Encounter)
    if department_id:
        scoped_enc_q = scoped_enc_q.where(Encounter.department_id == department_id)
    scoped_encs = list(db.scalars(scoped_enc_q))
    scoped_enc_ids = {e.id for e in scoped_encs}

    scoped_patients_count = len({e.patient_id for e in scoped_encs}) if department_id else len(
        list(db.scalars(select(Patient.id)))
    )
    admitted_now = sum(1 for e in scoped_encs if e.status == EncounterStatus.ADMITTED)
    discharged_total = sum(1 for e in scoped_encs if e.status == EncounterStatus.DISCHARGED)
    window_admissions = [e for e in scoped_encs if _in_window(e.admitted_at, start, end)]
    window_discharges = [e for e in scoped_encs if _in_window(e.discharged_at, start, end)]

    evaluated_ids = {e.id for e in scoped_encs if e.evaluated_at}
    window_evals = [
        rp
        for rp in db.scalars(select(RiskPrediction))
        if rp.encounter_id in evaluated_ids and _in_window(rp.created_at, start, end)
    ]
    ai_drafted_count = len(
        {
            c.encounter_id
            for c in db.scalars(select(ClinicalReview))
            if c.encounter_id in scoped_enc_ids and _in_window(c.created_at, start, end)
        }
    )
    scoped_ivs = [
        iv for iv in db.scalars(select(Intervention)) if iv.encounter_id in scoped_enc_ids
    ]
    window_ivs = [iv for iv in scoped_ivs if _in_window(iv.created_at, start, end)] or scoped_ivs
    completed_ivs = [iv for iv in window_ivs if workflow.display_status(iv) == "COMPLETED"]
    overdue_ivs = [iv for iv in scoped_ivs if workflow.display_status(iv) == "OVERDUE"]
    follow_up_completion = (len(completed_ivs) / len(window_ivs)) if window_ivs else None

    scoped_escs = [
        esc
        for esc in db.scalars(select(Escalation))
        if esc.encounter_id in scoped_enc_ids
    ]
    open_escs = [esc for esc in scoped_escs if esc.status != EscalationStatus.RESOLVED]

    # Build day-by-day activity map across [start, end]
    activity_map: dict[str, dict[str, int]] = {
        d_key: {
            "admissions": 0,
            "discharges": 0,
            "evaluations": 0,
            "completions": 0,
            "escalations": 0,
            "logins": day_counts[d_key],
        }
        for d_key in day_counts
    }
    for e in window_admissions:
        k = e.admitted_at.date().isoformat()
        if k in activity_map:
            activity_map[k]["admissions"] += 1
    for e in window_discharges:
        if e.discharged_at:
            k = e.discharged_at.date().isoformat()
            if k in activity_map:
                activity_map[k]["discharges"] += 1
    for rp in window_evals:
        k = rp.created_at.date().isoformat()
        if k in activity_map:
            activity_map[k]["evaluations"] += 1
    for iv in scoped_ivs:
        if iv.completed_at:
            k = iv.completed_at.date().isoformat()
            if k in activity_map:
                activity_map[k]["completions"] += 1
    for esc in scoped_escs:
        k = esc.opened_at.date().isoformat()
        if k in activity_map:
            activity_map[k]["escalations"] += 1

    sorted_days = sorted(activity_map.keys())
    activity_trend = [{"date": k, **activity_map[k]} for k in sorted_days]
    tail_days = sorted_days[-14:]

    sched = list(
        db.scalars(
            select(ScheduledMessage).where(
                ScheduledMessage.created_at >= start, ScheduledMessage.created_at <= end
            )
        )
    )
    events = list(
        db.scalars(
            select(MessageEvent).where(
                MessageEvent.received_at >= start, MessageEvent.received_at <= end
            )
        )
    )
    failed_msgs = [m for m in sched if m.status == MessageStatus.FAILED]
    sent_statuses = (MessageStatus.SENT, MessageStatus.DELIVERED, MessageStatus.READ)
    pend_statuses = (MessageStatus.PENDING, MessageStatus.SENDING)
    s = get_settings()
    return {
        "generated_at": present.iso(clock.now()),
        "window": {"start": present.iso(start), "end": present.iso(end), "days": days},
        "kpis": {
            "total_patients": scoped_patients_count,
            "admitted_now": admitted_now,
            "discharged_total": discharged_total,
            "admissions_in_window": len(window_admissions),
            "active_users": sum(1 for u in users if u.is_active),
            "total_users": len(users),
            "ai_evaluations": len(window_evals),
            "ai_drafted_plans": ai_drafted_count,
            "follow_up_completion": follow_up_completion,
            "overdue_now": len(overdue_ivs),
            "open_escalations": len(open_escs),
        },
        "sparklines": {
            "patients": [activity_map[d]["admissions"] for d in tail_days],
            "logins": [activity_map[d]["logins"] for d in tail_days],
            "evaluations": [activity_map[d]["evaluations"] for d in tail_days],
            "completions": [activity_map[d]["completions"] for d in tail_days],
            "escalations": [activity_map[d]["escalations"] for d in tail_days],
        },
        "activity_trend": activity_trend,
        "users_by_role": by_role,
        "departments": depts_out,
        "recent_audit": recent_audit,
        "login_trend": login_trend,
        "messaging": {
            "channel_mode": s.channel_mode,
            "total_scheduled": len(sched),
            "pending": sum(1 for m in sched if m.status in pend_statuses),
            "sent": sum(1 for m in sched if m.status in sent_statuses),
            "failed": len(failed_msgs),
            "simulated_events": sum(1 for e in events if e.status == "SIMULATED"),
            "recent_failed": [
                {
                    "id": m.id,
                    "channel": m.channel,
                    "template_key": m.template_key,
                    "error": m.last_error or "Delivery failed",
                    "at": present.iso(m.created_at),
                }
                for m in failed_msgs[:8]
            ],
        },
        "demo": {
            "demo_mode": s.demo_mode,
            "clock_offset_seconds": clock.get_offset_seconds(),
            "simulated_now": present.iso(clock.now()),
            "real_now": present.iso(clock.real_now()),
        },
    }


# ------------------------------------------------------------------ FRONT DESK
PHONE_BOOKING = "phone_booking"
LATE_AFTER = dt.timedelta(hours=2)  # a booked slot this far in the past counts as missed
RESCUE_DAYS = 14  # missed check-ups older than this drop off the rescue call list


def _late(a: Appointment, now: dt.datetime) -> bool:
    return a.status == "BOOKED" and a.starts_at < now - LATE_AFTER


def _mask(phone: str | None) -> str:
    return f"•••• {phone[-4:]}" if phone else "No phone"


def booking_out(db: Session, a: Appointment, now: dt.datetime) -> dict:
    dept = db.get(Department, a.department_id) if a.department_id else None
    return {
        "id": a.id, "encounter_id": None, "encounter_code": None, "patient_id": None,
        "patient_name": a.caller_name, "mrn": None, "phone_masked": _mask(a.caller_phone),
        "department": dept.name if dept else "—", "department_id": a.department_id,
        "starts_at": present.iso(a.starts_at),
        "location": a.location or (f"{dept.name} OPD" if dept else "OPD"),
        "reason": a.reason, "status": "MISSED" if _late(a, now) else a.status,
        "is_synthetic": a.is_synthetic, "source": a.source,
    }


def booking_calls(db: Session, appts: list[Appointment], now: dt.datetime) -> list[dict]:
    """Front Desk call list: a reminder call for check-ups in the next 24 hours, and a
    rescue call to offer a new slot for missed ones (last 14 days)."""
    calls = []
    for a in appts:
        missed = a.status == "MISSED" or _late(a, now)
        if missed and a.starts_at >= now - dt.timedelta(days=RESCUE_DAYS):
            title, priority = "Missed check-up: offer a new slot", "URGENT"
        elif a.status == "BOOKED" and now - LATE_AFTER <= a.starts_at <= now + dt.timedelta(hours=24):
            title, priority = "Check-up reminder call", "TODAY"
        else:
            continue
        b = booking_out(db, a, now)
        calls.append({
            "id": a.id, "appointment_id": a.id, "encounter_id": None, "encounter_code": None,
            "patient_id": None, "patient_name": a.caller_name, "mrn": "New caller",
            "department": b["department"], "phone_masked": b["phone_masked"],
            "has_phone": bool(a.caller_phone), "language": "en", "task_title": title,
            "due_at": b["starts_at"], "priority": priority, "overdue": missed,
            "is_synthetic": a.is_synthetic,
        })
    return calls


@router.get("/api/analytics/front-desk-summary")
def front_desk_summary(
    days: int = Query(30, ge=1, le=365),
    start_date: str | None = None,
    end_date: str | None = None,
    department_id: int | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(require_role(Role.FRONT_DESK, Role.COORDINATOR, Role.ADMIN)),
):
    start, end = _date_window(days, start_date, end_date)
    now = clock.now()
    day_ago = now - dt.timedelta(hours=24)
    # Front Desk: appointments and calls are only the check-ups they booked for callers who
    # are not yet patients. Admitted patients' calls belong to their care coordinator.
    front_desk = user.role == Role.FRONT_DESK

    enc_q = select(Encounter)
    if department_id:
        enc_q = enc_q.where(Encounter.department_id == department_id)
    encs = list(db.scalars(enc_q))
    enc_ids = {e.id for e in encs}
    enc_map = {e.id: e for e in encs}

    admitted = [e for e in encs if e.status == EncounterStatus.ADMITTED]
    unassigned = [e for e in admitted if not e.attending_clinician_id]
    no_coord = [e for e in admitted if not e.assigned_coordinator_id]
    in_window_encs = [e for e in encs if _in_window(e.admitted_at, start, end)]
    readmits = [e for e in in_window_encs if e.is_readmission]
    registrations_today = sum(
        1 for p in db.scalars(select(Patient)) if p.created_at >= day_ago
    )

    if front_desk:
        appts = list(db.scalars(select(Appointment).where(
            Appointment.source == PHONE_BOOKING, Appointment.booked_by == user.id)
            .order_by(Appointment.starts_at)))
        if department_id:
            appts = [a for a in appts if a.department_id == department_id]
    else:
        appts = [
            a
            for a in db.scalars(select(Appointment).order_by(Appointment.starts_at))
            if a.encounter_id in enc_ids
        ]
    upcoming_appts = [a for a in appts if a.status == "BOOKED" and not _late(a, now)]
    missed_appts = [a for a in appts if a.status == "MISSED" or _late(a, now)]

    consents = list(db.scalars(select(Consent)))
    by_patient_consent: dict[int, list[Consent]] = {}
    for c in consents:
        by_patient_consent.setdefault(c.patient_id, []).append(c)
    active_patients = {e.patient_id for e in encs}
    consent_granted = 0
    consent_revoked = 0
    consent_pending = 0
    for pid in active_patients:
        cs = sorted(by_patient_consent.get(pid, []), key=lambda x: x.granted_at, reverse=True)
        if not cs:
            consent_pending += 1
        elif cs[0].revoked_at is not None:
            consent_revoked += 1
        else:
            consent_granted += 1

    sched = [
        m
        for m in db.scalars(select(ScheduledMessage).order_by(ScheduledMessage.send_at.desc()))
        if m.encounter_id in enc_ids and _in_window(m.created_at, start, end)
    ]
    inbound_replies = [
        ev
        for ev in db.scalars(select(MessageEvent))
        if ev.direction == "inbound"
        and (ev.encounter_id in enc_ids if ev.encounter_id else True)
        and _in_window(ev.received_at, start, end)
    ]

    # Today's calls Daily Plan — safe operational view (NO diagnoses or drug names)
    ivs = [
        iv
        for iv in db.scalars(select(Intervention))
        if iv.encounter_id in enc_ids
        and iv.status in (IS.APPROVED, IS.ASSIGNED, IS.IN_PROGRESS, IS.ESCALATED)
    ] if not front_desk else []
    calls = booking_calls(db, appts, now) if front_desk else []
    for iv in ivs:
        enc = enc_map[iv.encounter_id]
        overdue = workflow.is_overdue(iv, now)
        due_soon = bool(iv.due_at and iv.due_at <= now + dt.timedelta(hours=24))
        if not (overdue or due_soon or enc.high_priority):
            continue
        priority = "URGENT" if (overdue or enc.high_priority) else "TODAY"
        task_title = (
            "Post-discharge follow-up call"
            if "call" in iv.intervention_type
            else "Care coordination outreach"
        )
        calls.append({
            "id": iv.id,
            "encounter_id": enc.id,
            "encounter_code": enc.encounter_code,
            "patient_id": enc.patient_id,
            "patient_name": enc.patient.full_name,
            "mrn": enc.patient.mrn,
            "department": enc.department.name,
            "phone_masked": f"•••• {enc.patient.phone_e164[-4:]}" if enc.patient.phone_e164 else "No phone",
            "has_phone": bool(enc.patient.phone_e164),
            "language": enc.patient.preferred_language,
            "task_title": task_title,
            "due_at": present.iso(iv.due_at),
            "priority": priority,
            "overdue": overdue,
            "is_synthetic": enc.is_synthetic,
        })
    calls.sort(key=lambda c: (c["priority"] != "URGENT", c["due_at"] or "9999"))

    def _appt_out(a: Appointment) -> dict:
        if a.source == PHONE_BOOKING:
            return booking_out(db, a, now)
        enc = enc_map[a.encounter_id]
        is_late = _late(a, now)
        return {
            "id": a.id,
            "encounter_id": enc.id,
            "encounter_code": enc.encounter_code,
            "patient_id": enc.patient_id,
            "patient_name": enc.patient.full_name,
            "mrn": enc.patient.mrn,
            "department": enc.department.name,
            "starts_at": present.iso(a.starts_at),
            "location": a.location or f"{enc.department.name} OPD",
            "status": "MISSED" if is_late else a.status,
            "is_synthetic": a.is_synthetic,
            "source": a.source,
        }

    pend_s = (MessageStatus.PENDING, MessageStatus.SENDING)
    sent_s = (MessageStatus.SENT, MessageStatus.DELIVERED, MessageStatus.READ)
    msg_sched = sum(1 for m in sched if m.status in pend_s)
    msg_sent = sum(1 for m in sched if m.status in sent_s)
    msg_failed = sum(1 for m in sched if m.status == MessageStatus.FAILED)

    return {
        "generated_at": present.iso(now),
        "window": {"start": present.iso(start), "end": present.iso(end), "days": days},
        "kpis": {
            "registrations_today": registrations_today,
            "admissions_in_range": len(in_window_encs),
            "currently_admitted": len(admitted),
            "unassigned": len(unassigned),
            "without_coordinator": len(no_coord),
            "readmissions_30d": len(readmits),
            "upcoming_appointments": len(upcoming_appts),
            "missed_appointments": len(missed_appts),
            "consent_granted": consent_granted,
            "consent_pending": consent_pending,
            "consent_revoked": consent_revoked,
            "messages_scheduled": msg_sched,
            "messages_sent": msg_sent,
            "messages_failed": msg_failed,
            "messages_replied": len(inbound_replies),
        },
        "appointments_upcoming": [_appt_out(a) for a in upcoming_appts[:20]],
        "missed_appointments": [_appt_out(a) for a in missed_appts[:20]],
        "messaging_queue": {
            "counts": {
                "scheduled": msg_sched,
                "sent": msg_sent,
                "failed": msg_failed,
                "replied": len(inbound_replies),
            },
            "items": [
                {
                    "id": m.id,
                    "encounter_id": m.encounter_id,
                    "patient_name": enc_map[m.encounter_id].patient.full_name,
                    "channel": m.channel,
                    "template_key": m.template_key,
                    "language": m.language,
                    "status": m.status.value,
                    "send_at": present.iso(m.send_at),
                }
                for m in sched[:15]
            ],
        },
        "todays_calls": calls[:20],
        "consent_patients": [
            {
                "patient_id": e.patient_id,
                "encounter_id": e.id,
                "patient_name": e.patient.full_name,
                "mrn": e.patient.mrn,
                "department": e.department.name,
                "language": e.patient.preferred_language,
                "phone_masked": f"•••• {e.patient.phone_e164[-4:]}" if e.patient.phone_e164 else None,
            }
            for e in admitted[:30]
        ],
    }


class BookAppointmentIn(BaseModel):
    encounter_id: int
    starts_at: dt.datetime
    location: str = Field(min_length=2, max_length=120)


@router.post("/api/front-desk/appointments", status_code=201)
def book_appointment(
    body: BookAppointmentIn,
    db: Session = Depends(get_db),
    # Follow-ups for admitted/discharged patients are booked by their care team; the Front
    # Desk books check-ups for new callers with /api/front-desk/bookings instead.
    user: User = Depends(require_role(Role.COORDINATOR, Role.ADMIN)),
):
    enc = get_encounter(db, body.encounter_id, user)
    starts = body.starts_at if body.starts_at.tzinfo else body.starts_at.replace(tzinfo=dt.UTC)
    appt = Appointment(
        encounter_id=enc.id,
        starts_at=starts,
        location=body.location.strip(),
        status="BOOKED",
        is_synthetic=enc.is_synthetic,
    )
    db.add(appt)
    db.flush()
    audit_chain.record(
        db,
        user,
        "appointment.book",
        "encounter",
        enc.id,
        {"appointment_id": appt.id, "starts_at": starts.isoformat(), "location": appt.location},
    )
    db.commit()
    return {
        "id": appt.id,
        "encounter_id": enc.id,
        "starts_at": present.iso(appt.starts_at),
        "location": appt.location,
        "status": appt.status,
    }


class BookingIn(BaseModel):
    caller_name: str = Field(min_length=2, max_length=120)
    phone: str = Field(min_length=10, max_length=16)
    department_id: int
    starts_at: dt.datetime
    reason: str = Field("General check-up", min_length=2, max_length=200)
    location: str | None = Field(None, max_length=120)


def _phone10(raw: str) -> str:
    d = "".join(ch for ch in raw if ch.isdigit())
    if len(d) == 12 and d.startswith("91"):
        d = d[2:]
    if len(d) != 10 or d[0] not in "6789":
        raise HTTPException(422, {"code": "bad_phone",
                                  "message": "Enter the caller's 10-digit mobile number"})
    return d


def existing_patient_by_phone(db: Session, phone10: str) -> Patient | None:
    return db.scalar(select(Patient).where(Patient.phone_e164.like(f"%{phone10}")).limit(1))


@router.post("/api/front-desk/bookings", status_code=201)
def book_checkup(body: BookingIn, db: Session = Depends(get_db),
                 user: User = Depends(require_role(Role.FRONT_DESK))):
    """Front Desk: book a check-up for someone who phoned in and is not yet a patient."""
    phone = _phone10(body.phone)
    starts = body.starts_at if body.starts_at.tzinfo else body.starts_at.replace(tzinfo=dt.UTC)
    if starts < clock.now() - dt.timedelta(minutes=5):
        raise HTTPException(422, {"code": "past_time", "message": "Choose a future date and time"})
    dept = db.get(Department, body.department_id)
    if not dept or not dept.is_active:
        raise HTTPException(422, {"code": "bad_department", "message": "Choose an active department"})
    p = existing_patient_by_phone(db, phone)
    if p:
        raise HTTPException(409, {
            "code": "existing_patient",
            "message": f"This number belongs to existing patient {p.mrn}. Their follow-up "
                       "visits are booked by their care coordinator."})
    clash = db.scalar(select(Appointment).where(
        Appointment.source == PHONE_BOOKING, Appointment.caller_phone == f"+91{phone}",
        Appointment.status == "BOOKED", Appointment.starts_at >= clock.now() - LATE_AFTER))
    if clash:
        raise HTTPException(409, {
            "code": "already_booked",
            "message": f"This caller already has a check-up on {present.iso(clash.starts_at)[:16]}. "
                       "Reschedule that one instead."})
    a = Appointment(encounter_id=None, starts_at=starts, status="BOOKED", is_synthetic=True,
                    source=PHONE_BOOKING, caller_name=" ".join(body.caller_name.split()),
                    caller_phone=f"+91{phone}", department_id=dept.id,
                    reason=body.reason.strip(), booked_by=user.id,
                    location=(body.location or "").strip() or f"{dept.name} OPD")
    db.add(a)
    db.flush()
    audit_chain.record(db, user, "appointment.book_caller", "appointment", a.id, {
        "department": dept.name, "starts_at": starts.isoformat(), "phone": _mask(a.caller_phone)})
    db.commit()
    return booking_out(db, a, clock.now())


class BookingUpdateIn(BaseModel):
    action: str = Field(pattern="^(arrived|no_show|cancel|reschedule)$")
    starts_at: dt.datetime | None = None


@router.patch("/api/front-desk/bookings/{appointment_id}")
def update_booking(appointment_id: int, body: BookingUpdateIn, db: Session = Depends(get_db),
                   user: User = Depends(require_role(Role.FRONT_DESK))):
    a = db.get(Appointment, appointment_id)
    if not a or a.source != PHONE_BOOKING or a.booked_by != user.id:
        raise HTTPException(404, {"code": "not_found", "message": "Booking not found"})
    if body.action == "reschedule":
        if not body.starts_at:
            raise HTTPException(422, {"code": "time_required", "message": "Choose the new time"})
        starts = body.starts_at if body.starts_at.tzinfo else body.starts_at.replace(tzinfo=dt.UTC)
        if starts < clock.now() - dt.timedelta(minutes=5):
            raise HTTPException(422, {"code": "past_time", "message": "Choose a future date and time"})
        a.starts_at, a.status = starts, "BOOKED"
    else:
        a.status = {"arrived": "COMPLETED", "no_show": "MISSED", "cancel": "CANCELLED"}[body.action]
    audit_chain.record(db, user, f"appointment.{body.action}", "appointment", a.id,
                       {"starts_at": a.starts_at.isoformat(), "status": a.status})
    db.commit()
    return booking_out(db, a, clock.now())


class ConsentIn(BaseModel):
    patient_id: int
    channel: str = Field(default="whatsapp", pattern="^(whatsapp|sms)$")
    language: str = "en"
    purposes: list[str] = Field(default_factory=lambda: ["reminders", "checkins"])
    method: str = Field(
        default="verbal_witnessed",
        pattern="^(signed_form|verbal_witnessed|patient_initiated)$",
    )
    revoke: bool = False


@router.post("/api/front-desk/consents", status_code=201)
def record_consent(
    body: ConsentIn,
    db: Session = Depends(get_db),
    user: User = Depends(require_role(Role.FRONT_DESK, Role.COORDINATOR, Role.ADMIN)),
):
    p = db.get(Patient, body.patient_id)
    if not p:
        raise HTTPException(404, {"code": "not_found", "message": "Patient not found"})
    now = clock.now()
    c = Consent(
        patient_id=p.id,
        channel=body.channel,
        language=body.language,
        purposes=body.purposes,
        method=body.method,
        granted_at=now,
        granted_by=user.id,
        revoked_at=now if body.revoke else None,
    )
    db.add(c)
    db.flush()
    audit_chain.record(
        db,
        user,
        "consent.revoke" if body.revoke else "consent.grant",
        "patient",
        p.id,
        {"consent_id": c.id, "channel": body.channel, "method": body.method},
    )
    db.commit()
    return {
        "id": c.id,
        "patient_id": p.id,
        "status": "REVOKED" if c.revoked_at else "GRANTED",
        "granted_at": present.iso(c.granted_at),
    }


class WaLinkIn(BaseModel):
    encounter_id: int
    template: str = Field(
        default="appointment_reminder",
        pattern="^(appointment_reminder|checkin_invite|general_care)$",
    )


@router.post("/api/front-desk/wa-link")
def create_wa_link(
    body: WaLinkIn,
    db: Session = Depends(get_db),
    user: User = Depends(require_role(Role.FRONT_DESK, Role.COORDINATOR, Role.ADMIN)),
):
    enc = get_encounter(db, body.encounter_id, user)
    p = enc.patient
    if not p.phone_e164:
        raise HTTPException(422, {"code": "no_phone", "message": "No phone number on file for this patient"})
    first_name = p.full_name.split()[0]
    # Strictly free of diagnoses or drug names
    messages = {
        "appointment_reminder": (
            f"Hello {first_name}, this is a reminder from CareGuard regarding your upcoming "
            "follow-up visit. Reply CONFIRM or call the clinic desk."
        ),
        "checkin_invite": (
            f"Hello {first_name}, your care team is checking in after your hospital visit. "
            "Reply BETTER, SAME, or WORSE. For emergencies call 112."
        ),
        "general_care": (
            f"Hello {first_name}, your CareGuard care coordinator is available if you need help "
            "with follow-up scheduling. In an emergency call 112."
        ),
    }
    text = messages[body.template]
    digits = "".join(ch for ch in p.phone_e164 if ch.isdigit())
    url = f"https://wa.me/{digits}?text={urllib.parse.quote(text)}"
    ev = MessageEvent(
        provider_message_id=f"wame-{uuid.uuid4().hex[:14]}",
        channel="wa_me",
        direction="outbound",
        type=body.template,
        patient_id=p.id,
        encounter_id=enc.id,
        body=text,
        status="SIMULATED",
        payload_json={"generated_by": user.id},
    )
    db.add(ev)
    audit_chain.record(
        db,
        user,
        "packet.send_simulated",
        "encounter",
        enc.id,
        {"channel": "wa_me", "template": body.template},
    )
    db.commit()
    return {"url": url, "text": text, "to": f"•••• {digits[-4:]}"}


# ------------------------------------------------------------------ DOCTOR
REJECT_REASONS = {"already_arranged": "Already arranged", "patient_declined": "Patient declined",
                  "clinical_judgement": "Clinical judgement", "data_wrong": "Data is wrong",
                  "other": "Other"}


@router.get("/api/analytics/doctor-summary")
def doctor_summary(
    days: int = Query(30, ge=1, le=365),
    start_date: str | None = None,
    end_date: str | None = None,
    department_id: int | None = None,
    db: Session = Depends(get_db),
    user: User = Depends(require_role(Role.CLINICIAN, Role.ADMIN)),
):
    start, end = _date_window(days, start_date, end_date)
    now = clock.now()
    q = scoping.scope_encounters(select(Encounter), user)
    if user.role == Role.CLINICIAN:
        q = q.where(Encounter.attending_clinician_id == user.id)
    if department_id:
        q = q.where(Encounter.department_id == department_id)
    encs = list(db.scalars(q))
    enc_ids = {e.id for e in encs}
    enc_map = {e.id: e for e in encs}
    preds = {e.id: workflow.latest_prediction(db, e.id) for e in encs}
    plans = {e.id: workflow.current_plan(db, e.id) for e in encs}

    # Pending clinician reviews with SLA ring metrics (24h review SLA)
    pending_reviews = []
    for eid, plan in plans.items():
        if not plan or plan.status != ReviewStatus.PENDING:
            continue
        enc = enc_map[eid]
        hours_open = max(0.0, (now - plan.created_at).total_seconds() / 3600)
        sla_hours = 24.0
        pred = preds.get(eid)
        pending_reviews.append({
            "encounter_id": eid,
            "encounter_code": enc.encounter_code,
            "patient_name": enc.patient.full_name,
            "mrn": enc.patient.mrn,
            "department": enc.department.name,
            "plan_id": plan.id,
            "is_readmission": enc.is_readmission,
            "hours_open": round(hours_open, 1),
            "sla_hours": sla_hours,
            "sla_pct": round(min(100.0, (hours_open / sla_hours) * 100), 1),
            "sla_breached": hours_open > sla_hours,
            "risk": present.risk_brief(pred),
        })
    pending_reviews.sort(
        key=lambda r: (not r["is_readmission"], -(r["risk"]["probability"] if r["risk"] else -1))
    )

    # Open escalations with countdown
    escs = [
        present.escalation_out(db, e)
        for e in db.scalars(
            select(Escalation)
            .where(Escalation.status != EscalationStatus.RESOLVED)
            .order_by(Escalation.opened_at)
        )
        if e.encounter_id in enc_ids
    ]
    for esc in escs:
        esc["remaining_minutes"] = round(esc["sla_ack_minutes"] - esc["minutes_open"], 1)

    # Patients by risk band + full patient list (inpatients & recent discharges in window)
    band_stats: dict[str, list[RiskPrediction]] = {"HIGH": [], "MEDIUM": [], "LOW": []}
    unscored_count = 0
    my_patients = []
    for enc in encs:
        if enc.status == EncounterStatus.DISCHARGED and not _in_window(enc.discharged_at, start, end):
            continue
        pred = preds.get(enc.id)
        if pred and pred.band in band_stats:
            band_stats[pred.band].append(pred)
        else:
            unscored_count += 1
        my_patients.append(present.encounter_summary(db, enc))

    patients_by_band = [
        {
            "band": b,
            "count": len(band_stats[b]),
            "avg_probability": (
                sum(p.probability for p in band_stats[b]) / len(band_stats[b])
                if band_stats[b]
                else None
            ),
            "avg_times_baseline": (
                sum(p.times_baseline for p in band_stats[b]) / len(band_stats[b])
                if band_stats[b]
                else None
            ),
        }
        for b in ("HIGH", "MEDIUM", "LOW")
    ]

    # Readiness funnel (current inpatients)
    inpatients = [e for e in encs if e.status == EncounterStatus.ADMITTED]
    readiness_funnel = [
        {
            "stage": r.value,
            "label": present.READINESS_LABELS[r],
            "count": sum(1 for e in inpatients if e.readiness == r),
        }
        for r in (
            Readiness.NOT_ASSESSED,
            Readiness.FIT_FOR_DISCHARGE,
            Readiness.DISCHARGE_POSTPONED,
            Readiness.NOT_FIT_FOR_DISCHARGE,
        )
    ]

    # Readiness gaps heatmap across checklist items x readiness status
    items = [
        it
        for it in db.scalars(select(ReadinessItem))
        if it.encounter_id in {e.id for e in inpatients}
    ]
    heatmap = []
    for key, label, owner in workflow.READINESS_ITEMS:
        subset = [it for it in items if it.item_key == key]
        open_cnt = sum(1 for it in subset if it.status.value in ("NOT_STARTED", "BLOCKED"))
        done_cnt = sum(1 for it in subset if it.status.value in ("DONE", "NA"))
        heatmap.append({
            "item_key": key,
            "label": label,
            "owner_role": owner,
            "open": open_cnt,
            "done": done_cnt,
            "total": len(subset),
            "gap_rate": (open_cnt / len(subset)) if subset else 0.0,
        })

    # Override reasons breakdown
    reviews = [
        r
        for r in db.scalars(select(ClinicalReview))
        if r.encounter_id in enc_ids and _in_window(r.decided_at, start, end)
    ]
    reason_counts: dict[str, int] = {}
    for rv in reviews:
        if rv.reason_code:
            label = f"Rejected: {REJECT_REASONS.get(rv.reason_code, rv.reason_code)}"
            reason_counts[label] = reason_counts.get(label, 0) + 1
    # Every plan this doctor decided in the window, so the chart moves with their own work
    modified_count = sum(
        1
        for p in db.scalars(select(CarePlan).where(CarePlan.encounter_id.in_(enc_ids)))
        if (p.approved_with_changes is True or p.status == ReviewStatus.MODIFIED)
        and _in_window(p.approved_at or p.created_at, start, end)
    )
    if modified_count:
        reason_counts["Edited AI plan before approving"] = modified_count
    override_reasons = [
        {"reason": k, "count": v}
        for k, v in sorted(reason_counts.items(), key=lambda kv: -kv[1])
    ]

    # Risk trajectories per patient (from RiskPrediction history)
    trajectories = []
    for enc in [e for e in inpatients if e.evaluated_at][:25]:
        hist = list(
            db.scalars(
                select(RiskPrediction)
                .where(RiskPrediction.encounter_id == enc.id)
                .order_by(RiskPrediction.id)
            )
        )
        if hist:
            trajectories.append({
                "encounter_id": enc.id,
                "encounter_code": enc.encounter_code,
                "patient_name": enc.patient.full_name,
                "department": enc.department.name,
                "points": [
                    {
                        "stage": hp.prediction_stage,
                        "probability": round(hp.probability, 4),
                        "band": hp.band,
                        "times_baseline": round(hp.times_baseline, 2),
                        "at": present.iso(hp.created_at),
                    }
                    for hp in hist
                ],
            })

    my_patients.sort(key=lambda r: -(r["risk"]["probability"] if r["risk"] else -1))

    return {
        "generated_at": present.iso(now),
        "window": {"start": present.iso(start), "end": present.iso(end), "days": days},
        "pending_reviews": pending_reviews,
        "open_escalations": escs,
        "patients_by_band": patients_by_band,
        "unscored_count": unscored_count,
        "readiness_funnel": readiness_funnel,
        "readiness_gaps_heatmap": heatmap,
        "override_reasons": override_reasons,
        "modified_plans_count": modified_count,
        "risk_trajectories": trajectories,
        "patients": my_patients[:40],
    }


# ------------------------------------------------------------------ LEADERSHIP
def _compute_psi(ref_stats: dict, scored_encs: list[Encounter]) -> list[dict]:
    """Compute Population Stability Index (PSI) between training reference & live scored cohort."""
    if not scored_encs or not ref_stats:
        return []
    import pandas as pd

    raw_rows = [
        {
            "age": e.age,
            "gender": e.gender,
            "admission_type_id": e.admission_type_id,
            "admission_source_id": e.admission_source_id,
            "time_in_hospital": e.time_in_hospital,
            "num_lab_procedures": e.num_lab_procedures,
            "num_procedures": e.num_procedures,
            "num_medications": e.num_medications,
            "number_outpatient": e.number_outpatient,
            "number_emergency": e.number_emergency,
            "number_inpatient": e.number_inpatient,
            "diag_1": e.diag_1,
            "number_diagnoses": e.number_diagnoses,
            "max_glu_serum": e.max_glu_serum,
            "A1Cresult": e.A1Cresult,
            "change": e.change,
            "diabetesMed": e.diabetesMed,
            "insulin": e.insulin,
        }
        for e in scored_encs
    ]
    df = build_features(pd.DataFrame(raw_rows))
    eps = 1e-4
    out = []
    for feat, spec in ref_stats.items():
        if feat not in df.columns:
            continue
        psi = 0.0
        if spec["type"] == "numeric":
            edges = spec["edges"]
            ref_props = spec["proportions"]
            series = pd.to_numeric(df[feat], errors="coerce").dropna()
            if len(series) == 0:
                continue
            counts = [0] * len(ref_props)
            for v in series:
                placed = False
                for i in range(len(ref_props)):
                    lo = edges[i]
                    hi = edges[i + 1]
                    if (v >= lo and v < hi) or (i == len(ref_props) - 1 and v >= lo):
                        counts[i] += 1
                        placed = True
                        break
                if not placed and v < edges[0]:
                    counts[0] += 1
            total = sum(counts) or 1
            for rp, cnt in zip(ref_props, counts, strict=True):
                ap = max(cnt / total, eps)
                ep = max(rp, eps)
                psi += (ap - ep) * math.log(ap / ep)
        else:
            ref_props = spec["proportions"]
            vc = df[feat].astype(str).value_counts(normalize=True).to_dict()
            for cat, ep in ref_props.items():
                ap = max(float(vc.get(cat, 0.0)), eps)
                ep_s = max(float(ep), eps)
                psi += (ap - ep_s) * math.log(ap / ep_s)
        status = "HIGH" if psi >= 0.25 else "MODERATE" if psi >= 0.1 else "STABLE"
        out.append({"feature": feat, "psi": round(psi, 3), "status": status})
    out.sort(key=lambda r: -r["psi"])
    return out


@router.get("/api/analytics/leadership-summary")
def leadership_summary(
    days: int = Query(90, ge=1, le=365),
    start_date: str | None = None,
    end_date: str | None = None,
    department_id: int | None = None,
    db: Session = Depends(get_db),
    _: User = Depends(require_role(Role.LEADER, Role.ADMIN)),
):
    """Aggregate-only leadership summary. Zero patient identifiers."""
    start, end = _date_window(days, start_date, end_date)
    now = clock.now()

    enc_q = select(Encounter)
    if department_id:
        enc_q = enc_q.where(Encounter.department_id == department_id)
    encs = list(db.scalars(enc_q))
    enc_ids = {e.id for e in encs}
    enc_map = {e.id: e for e in encs}

    outcomes = {
        o.encounter_id: o
        for o in db.scalars(select(Outcome))
        if o.encounter_id in enc_ids
    }
    latest_preds = {
        e.id: workflow.latest_prediction(db, e.id) for e in encs
    }

    # Monthly trend (aggregate only, labeled simulated when is_simulated=true)
    buckets: dict[str, dict] = {}
    for e in encs:
        ref_dt = e.discharged_at or e.admitted_at
        if not _in_window(ref_dt, start, end):
            continue
        key = ref_dt.strftime("%Y-%m")
        b = buckets.setdefault(
            key, {"month": key, "discharges": 0, "verified": 0, "readmitted": 0, "simulated": True}
        )
        if e.status == EncounterStatus.DISCHARGED:
            b["discharges"] += 1
        o = outcomes.get(e.id)
        if o and o.status != OutcomeStatus.UNKNOWN:
            b["verified"] += 1
            if o.status == OutcomeStatus.READMITTED_30D:
                b["readmitted"] += 1
            if not o.is_simulated:
                b["simulated"] = False
    monthly_trend = [
        {**v, "rate": (v["readmitted"] / v["verified"]) if v["verified"] else None}
        for _, v in sorted(buckets.items())
    ]

    # Messaging funnel (sent -> delivered -> read -> replied)
    sched = [
        m
        for m in db.scalars(select(ScheduledMessage))
        if m.encounter_id in enc_ids and _in_window(m.created_at, start, end)
    ]
    events = [
        ev
        for ev in db.scalars(select(MessageEvent))
        if (ev.encounter_id in enc_ids if ev.encounter_id else True)
        and _in_window(ev.received_at, start, end)
    ]
    sent_cnt = sum(
        1
        for m in sched
        if m.status in (MessageStatus.SENT, MessageStatus.DELIVERED, MessageStatus.READ)
    ) + sum(1 for ev in events if ev.direction == "outbound")
    deliv_ev = ("DELIVERED", "READ", "SIMULATED")
    delivered_cnt = sum(
        1 for m in sched if m.status in (MessageStatus.DELIVERED, MessageStatus.READ)
    ) + sum(1 for ev in events if ev.direction == "outbound" and ev.status in deliv_ev)
    read_cnt = sum(1 for m in sched if m.status == MessageStatus.READ)
    replied_cnt = sum(1 for ev in events if ev.direction == "inbound")
    messaging_funnel = [
        {"step": "Sent", "count": sent_cnt},
        {"step": "Delivered", "count": delivered_cnt},
        {"step": "Read", "count": read_cnt},
        {"step": "Replied", "count": replied_cnt},
    ]

    # SLA hit rate (escalations + coordinator follow-up)
    escs = [
        e
        for e in db.scalars(select(Escalation))
        if e.encounter_id in enc_ids and _in_window(e.opened_at, start, end)
    ]
    acked_in_sla = sum(
        1
        for e in escs
        if e.ack_at and (e.ack_at - e.opened_at).total_seconds() / 60 <= e.sla_ack_minutes
    )
    ack_mins = [
        (e.ack_at - e.opened_at).total_seconds() / 60 for e in escs if e.ack_at
    ]

    # Drift PSI vs training reference_stats.json
    drift_psi: list[dict] = []
    if paths.REFERENCE_STATS_PATH.exists():
        try:
            ref_stats = json.loads(paths.REFERENCE_STATS_PATH.read_text(encoding="utf-8"))
            scored_encs = [e for e in encs if latest_preds.get(e.id) is not None]
            drift_psi = _compute_psi(ref_stats, scored_encs)
        except Exception:  # noqa: BLE001 - non-critical analytics
            drift_psi = []

    # Subgroup fairness (aggregate only by sex and age group)
    def _age_bucket(age: str | None) -> str:
        if age in ("[0-10)", "[10-20)", "[20-30)", "[30-40)", "[40-50)", "[50-60)"):
            return "<60"
        if age in ("[60-70)", "[70-80)"):
            return "60-79"
        if age in ("[80-90)", "[90-100)"):
            return "80+"
        return "Unknown"

    fairness_groups: dict[str, list[Encounter]] = {}
    for e in encs:
        if latest_preds.get(e.id) is None:
            continue
        fairness_groups.setdefault(f"Sex: {e.gender or 'Unknown'}", []).append(e)
        fairness_groups.setdefault(f"Age: {_age_bucket(e.age)}", []).append(e)

    subgroup_fairness = []
    for grp, grp_encs in sorted(fairness_groups.items()):
        grp_preds = [latest_preds[e.id] for e in grp_encs if latest_preds[e.id]]
        ver = [
            outcomes[e.id]
            for e in grp_encs
            if e.id in outcomes and outcomes[e.id].status != OutcomeStatus.UNKNOWN
        ]
        readm = sum(1 for o in ver if o.status == OutcomeStatus.READMITTED_30D)
        high_n = sum(1 for p in grp_preds if p.band == "HIGH")
        subgroup_fairness.append({
            "subgroup": grp,
            "n_scored": len(grp_preds),
            "high_risk_rate": (high_n / len(grp_preds)) if grp_preds else None,
            "mean_predicted": (
                sum(p.probability for p in grp_preds) / len(grp_preds)
                if grp_preds
                else None
            ),
            "verified_n": len(ver),
            "observed_readmission_rate": (readm / len(ver)) if ver else None,
            "small_sample": len(grp_preds) < 30,
        })

    # Follow-up & intervention completion
    ivs = [
        iv
        for iv in db.scalars(select(Intervention))
        if iv.encounter_id in enc_ids
        and iv.status in (IS.APPROVED, IS.ASSIGNED, IS.IN_PROGRESS, IS.COMPLETED, IS.ESCALATED)
    ]
    completed_ivs = sum(1 for iv in ivs if iv.status == IS.COMPLETED)
    followups_count = sum(
        1
        for f in db.scalars(select(FollowUpRecord))
        if f.encounter_id in enc_ids and _in_window(f.created_at, start, end)
    )
    successful_calls = sum(
        1
        for f in db.scalars(select(FollowUpRecord))
        if f.encounter_id in enc_ids and f.contact_successful and _in_window(f.created_at, start, end)
    )

    # Operations / impact assumptions for scenario calculator
    ops = bands.operations(db)
    active_depts = db.scalars(
        select(Department).where(Department.is_active.is_(True)).order_by(Department.name)
    )
    depts = [
        {
            "id": d.id,
            "name": d.name,
            "readmission_cost": d.readmission_cost or ops["default_readmission_cost"],
            "avg_readmission_los": d.avg_readmission_los or ops["default_readmission_los"],
        }
        for d in active_depts
    ]

    return {
        "generated_at": present.iso(now),
        "window": {"start": present.iso(start), "end": present.iso(end), "days": days},
        "simulated_label": "SIMULATED outcomes from historical UCI labels attached to synthetic patients.",
        "offline_model_label": "Offline test metrics, not live performance.",
        "monthly_trend": monthly_trend,
        "messaging_funnel": messaging_funnel,
        "sla": {
            "total_escalations": len(escs),
            "acknowledged_in_sla": acked_in_sla,
            "hit_rate": (acked_in_sla / len(escs)) if escs else None,
            "avg_ack_minutes": (sum(ack_mins) / len(ack_mins)) if ack_mins else None,
        },
        "completion": {
            "intervention_completion_rate": (completed_ivs / len(ivs)) if ivs else None,
            "follow_up_contact_rate": (successful_calls / followups_count) if followups_count else None,
            "total_follow_up_calls": followups_count,
        },
        "drift_psi": drift_psi,
        "subgroup_fairness": subgroup_fairness,
        "calculator_defaults": {
            **ops,
            "departments": depts,
            "total_discharges": sum(1 for e in enc_map.values() if e.status == EncounterStatus.DISCHARGED),
        },
    }
