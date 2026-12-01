"""Coordinator-triggered WhatsApp follow-up reminders.

Who is reachable ("my patients") - department-bifurcated and assignment-bound:
  discharged in the last 30 days (the readmission window), AND assigned to this coordinator
  (routing on the stay, or an active follow-up activity), AND - when the coordinator has a
  department - in that department. A Cardiology coordinator can never message anyone else.

Each patient is re-checked at send time (never trust a client-supplied list):
  phone on file, active WhatsApp consent for reminders, not readmitted, not already
  reminded today (idempotency key), plus batch and daily caps.
Messages never contain diagnoses, medicine names or doses.
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, field

from fastapi import HTTPException
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.models import (
    Appointment,
    Consent,
    Encounter,
    EncounterStatus,
    Intervention,
    MessageEvent,
    MessageStatus,
    Outcome,
    OutcomeStatus,
    Patient,
    Role,
    ScheduledMessage,
    User,
)
from app.services import audit_chain, channels, workflow

TEMPLATE = "follow_up_reminder"
WINDOW_DAYS = 30
BANDS = ("HIGH", "MEDIUM", "LOW")

TEXT = {
    "en": ("Hello {name}, this is your care team at CareGuard. A reminder about {what}. "
           "Reply BETTER, SAME or WORSE to tell us how you feel, or call the clinic desk. "
           "In an emergency call 112."),
    "hi": ("नमस्ते {name}, यह CareGuard से आपकी देखभाल टीम है। याद दिलाना: {what}। "
           "आप कैसा महसूस कर रहे हैं, BETTER, SAME या WORSE लिखकर बताएँ, या क्लिनिक डेस्क पर कॉल करें। "
           "आपात स्थिति में 112 पर कॉल करें।"),
}


@dataclass
class Candidate:
    enc: Encounter
    band: str | None
    probability: float | None
    what: str
    language: str
    text: str
    reason: str | None = None  # set when skipped


@dataclass
class Batch:
    eligible: list[Candidate] = field(default_factory=list)
    skipped: list[Candidate] = field(default_factory=list)


def require_coordinator(user: User) -> None:
    if user.role != Role.COORDINATOR:
        raise HTTPException(403, {"code": "forbidden",
                                  "message": "Only care coordinators send follow-up reminders"})


def _my_encounters(db: Session, user: User) -> list[Encounter]:
    since = clock.now() - dt.timedelta(days=WINDOW_DAYS)
    mine = select(Intervention.encounter_id).where(
        Intervention.assigned_coordinator_id == user.id,
        Intervention.status.in_(workflow.ACTIVE_STATUSES))
    q = (select(Encounter).where(
        Encounter.status == EncounterStatus.DISCHARGED, Encounter.discharged_at >= since,
        or_(Encounter.assigned_coordinator_id == user.id, Encounter.id.in_(mine))))
    if user.department_id:  # department bifurcation
        q = q.where(Encounter.department_id == user.department_id)
    return list(db.scalars(q.order_by(Encounter.discharged_at.desc()).limit(500)))


def _next_item(db: Session, enc: Encounter) -> str:
    now = clock.now()
    appt = db.scalar(select(Appointment).where(
        Appointment.encounter_id == enc.id, Appointment.status == "BOOKED",
        Appointment.starts_at >= now).order_by(Appointment.starts_at).limit(1))
    if appt:
        return f"your follow-up appointment on {appt.starts_at:%d %b}"
    plan = workflow.current_plan(db, enc.id)
    ivs = [i for i in (workflow.plan_interventions(db, plan.id) if plan else [])
           if i.status in workflow.ACTIVE_STATUSES and i.due_at]
    if not ivs:
        return "your follow-up after your hospital stay"
    iv = min(ivs, key=lambda i: i.due_at)
    kind = iv.intervention_type
    what = ("a call from your care coordinator" if "call" in kind
            else "your follow-up appointment" if "appointment" in kind
            else "a home visit" if "home_visit" in kind
            else "your follow-up with the care team")  # never the clinical description
    return f"{what}, due {iv.due_at:%d %b}"


def _consented(db: Session, patient: Patient) -> bool:
    latest = db.scalar(select(Consent).where(
        Consent.patient_id == patient.id, Consent.channel == "whatsapp")
        .order_by(Consent.granted_at.desc(), Consent.id.desc()).limit(1))
    return bool(latest and latest.revoked_at is None and "reminders" in (latest.purposes or []))


def idempotency_key(enc_id: int) -> str:
    return f"fu-reminder-{enc_id}-{clock.now():%Y%m%d}"


def _sent_today(db: Session, enc_id: int) -> bool:
    return db.scalar(select(ScheduledMessage.id).where(
        ScheduledMessage.idempotency_key == idempotency_key(enc_id))) is not None


def _skip_reason(db: Session, enc: Encounter) -> str | None:
    p = enc.patient
    out = db.scalar(select(Outcome).where(Outcome.encounter_id == enc.id))
    if (out and out.status == OutcomeStatus.READMITTED_30D) or db.scalar(
            select(Encounter.id).where(Encounter.patient_id == p.id,
                                       Encounter.status == EncounterStatus.ADMITTED)):
        return "Readmitted: no reminder needed"
    if not p.phone_e164:
        return "No phone number on file"
    if not _consented(db, p):
        return "No WhatsApp consent for reminders"
    if _sent_today(db, enc.id):
        return "Already reminded today"
    return None


def build(db: Session, user: User, band: str | None = None) -> Batch:
    """Read-only: who would get a reminder now, and who is skipped and why."""
    batch = Batch()
    for enc in _my_encounters(db, user):
        pred = workflow.latest_prediction(db, enc.id)
        if band and (not pred or pred.band != band):
            continue
        lang = enc.patient.preferred_language if enc.patient.preferred_language in TEXT else "en"
        what = _next_item(db, enc)
        c = Candidate(enc, pred.band if pred else None, pred.probability if pred else None,
                      what, lang, TEXT[lang].format(name=enc.patient.full_name.split()[0],
                                                    what=what))
        c.reason = _skip_reason(db, enc)
        (batch.skipped if c.reason else batch.eligible).append(c)
    batch.eligible.sort(key=lambda c: -(c.probability or 0))
    return batch


def _sent_by_today(db: Session, user: User) -> int:
    start = clock.now().replace(hour=0, minute=0, second=0, microsecond=0)
    rows = db.scalars(select(ScheduledMessage.params_json).where(
        ScheduledMessage.template_key == TEMPLATE, ScheduledMessage.created_at >= start))
    return sum(1 for p in rows if (p or {}).get("sent_by") == user.id)


def send(db: Session, user: User, encounter_ids: list[int], via: str) -> dict:
    """Send to the given stays, re-validating every one. Commits."""
    require_coordinator(user)
    s = get_settings()
    try:
        channels.check_ready()
    except channels.ChannelNotReady as exc:
        raise HTTPException(503, {"code": "channel_not_ready", "message": str(exc)}) from None
    ids = list(dict.fromkeys(int(i) for i in encounter_ids))
    if not ids:
        raise HTTPException(422, {"code": "no_patients", "message": "Choose at least one patient"})
    if len(ids) > s.reminder_batch_max:
        raise HTTPException(422, {"code": "batch_too_large",
                                  "message": f"Send at most {s.reminder_batch_max} at a time"})
    left = s.reminder_daily_max - _sent_by_today(db, user)
    current = {c.enc.id: c for c in build(db, user).eligible}
    result = {"sent": [], "failed": [], "skipped": [], "links": [], "channel": channels.mode()}
    for enc_id in ids:
        c = current.get(enc_id)
        if c is None:
            enc = db.get(Encounter, enc_id)
            mine = enc is not None and any(e.id == enc_id for e in _my_encounters(db, user))
            reason = (_skip_reason(db, enc) if mine else None) or "Not one of your patients"
            result["skipped"].append({"encounter_id": enc_id, "reason": reason})
            continue
        if left <= 0:
            result["skipped"].append({"encounter_id": enc_id, "reason": "Daily reminder limit "
                                      "reached"})
            continue
        p = c.enc.patient
        r = channels.send_reminder(p.phone_e164, c.text, [p.full_name.split()[0], c.what],
                                   c.language)
        now = clock.now()
        status = {"SENT": MessageStatus.SENT, "LINK": MessageStatus.PENDING}.get(
            r.status, MessageStatus.FAILED)
        db.add(ScheduledMessage(
            encounter_id=c.enc.id, patient_id=p.id, channel=channels.mode(),
            template_key=TEMPLATE, language=c.language,
            params_json={"what": c.what, "sent_by": user.id, "via": via},
            send_at=now, status=status, attempts=1, idempotency_key=idempotency_key(c.enc.id),
            provider_message_id=r.provider_message_id, last_error=r.error,
            sent_at=now if r.status == "SENT" else None))
        if r.provider_message_id:
            db.add(MessageEvent(provider_message_id=r.provider_message_id,
                                channel=channels.mode(), direction="outbound", type=TEMPLATE,
                                patient_id=p.id, encounter_id=c.enc.id, body=c.text,
                                status=r.status, payload_json={"sent_by": user.id, "via": via}))
        row = {"encounter_id": c.enc.id, "patient": p.full_name, "mrn": p.mrn}
        if r.status == "FAILED":
            result["failed"].append({**row, "reason": r.error})
        else:
            left -= 1
            result["sent"].append(row)
            if r.link:
                result["links"].append({**row, "url": r.link})
    db.flush()
    audit_chain.record(db, user, "reminder.send", "coordinator", user.id, {
        "via": via, "channel": channels.mode(), "requested": len(ids),
        "sent": [x["encounter_id"] for x in result["sent"]],
        "failed": [x["encounter_id"] for x in result["failed"]],
        "skipped": [x["encounter_id"] for x in result["skipped"]]})
    db.commit()
    return result


def mask_phone(phone: str | None) -> str | None:
    return f"•••• {channels.digits(phone)[-4:]}" if phone else None


def candidate_out(c: Candidate) -> dict:
    p = c.enc.patient
    return {"encounter_id": c.enc.id, "patient": p.full_name, "mrn": p.mrn,
            "department": c.enc.department.name, "risk_band": c.band,
            "risk_pct": round(c.probability * 100, 1) if c.probability is not None else None,
            "discharged_at": c.enc.discharged_at.isoformat() if c.enc.discharged_at else None,
            "next_item": c.what, "language": c.language, "phone": mask_phone(p.phone_e164),
            "message": c.text, "reason": c.reason}
