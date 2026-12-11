"""Patient outreach by email (used by CareBot's Outreach agent).

Who can be emailed: the same "my patients" rule as WhatsApp reminders (reminders.py):
discharged in the last 30 days, assigned to this coordinator, in their department.

Every email is built by the server from database fields, never written by the AI:
appointment date/time, doctor, department, location and the care coordinator's name.
It never names a diagnosis, a medicine or a dose, and always gives the emergency number.

Each patient is re-checked at send time: email on file, active email consent for
reminders, not readmitted, the purpose still applies (e.g. the appointment is still
booked), not already emailed today for this purpose; plus batch and daily caps.

PATIENT_EMAIL_REDIRECT (demo safety net) delivers every email to one inbox instead.
"""
from __future__ import annotations

import datetime as dt
import html
import uuid
from dataclasses import dataclass, field
from types import SimpleNamespace

from fastapi import HTTPException
from sqlalchemy import case, func, select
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
    ScheduledMessage,
    User,
)
from app.services import audit_chain, mailer, present, reminders, workflow

CHANNEL = "email"
IST = dt.timezone(dt.timedelta(hours=5, minutes=30), "IST")
PURPOSES = {
    "appointment_reminder": "Appointment reminder",
    "missed_appointment": "Missed appointment: please rebook",
    "follow_up_check_in": "Follow-up check-in",
}
DEFAULT_DAYS_AHEAD = 7


@dataclass
class EmailCandidate:
    enc: Encounter
    band: str | None
    probability: float | None
    appointment: Appointment | None
    doctor: str | None
    coordinator: str | None
    subject: str = ""
    text: str = ""
    html: str = ""
    reason: str | None = None  # set when skipped


@dataclass
class EmailBatch:
    purpose: str
    days_ahead: int
    eligible: list[EmailCandidate] = field(default_factory=list)
    skipped: list[EmailCandidate] = field(default_factory=list)


# ------------------------------------------------------------------ helpers
def when_text(d: dt.datetime) -> tuple[str, str]:
    """('Mon, 15 Dec 2026', '10:30 AM IST') in India time."""
    local = d.astimezone(IST)
    return local.strftime("%a, %d %b %Y"), local.strftime("%I:%M %p IST").lstrip("0")


mask_email = present.mask_email


def delivery_status() -> tuple[bool, str, str | None]:
    """(ready, label, problem) for the configured email delivery."""
    s = get_settings()
    mode = s.email_mode.lower()
    redirect = s.patient_email_redirect.strip()
    if mode == "memory":
        return True, "Email (test outbox: nothing leaves the server)", None
    if mode == "console":
        return True, "Email (console mode: logged, not delivered)", None
    if mode == "disabled":
        return False, "Email", "Email sending is disabled (EMAIL_MODE=disabled)"
    if not (s.smtp_user and s.smtp_password):
        return False, "Email", ("Email is not set up: put EMAIL_MODE=smtp, SMTP_USER and "
                                "SMTP_PASSWORD (a Gmail app password) in backend/.env")
    label = f"Email via {s.smtp_host}"
    if redirect:
        label += f" (demo: every email goes to {redirect})"
    return True, label, None


def _consented(db: Session, patient: Patient) -> bool:
    latest = db.scalar(select(Consent).where(
        Consent.patient_id == patient.id, Consent.channel == CHANNEL)
        .order_by(Consent.granted_at.desc(), Consent.id.desc()).limit(1))
    return bool(latest and latest.revoked_at is None and "reminders" in (latest.purposes or []))


# Follow-up activities the coordinator schedules in the discharge wizard: when no booked
# appointment record exists, the scheduled visit time of one of these is the appointment.
APPOINTMENT_ACTIVITIES = ("follow_up_appointment", "appointment_confirmation")


def _next_booked(db: Session, enc: Encounter, days_ahead: int | None):
    now = clock.now()
    q = select(Appointment).where(Appointment.encounter_id == enc.id,
                                  Appointment.status == "BOOKED", Appointment.starts_at >= now)
    if days_ahead:
        q = q.where(Appointment.starts_at <= now + dt.timedelta(days=days_ahead))
    appt = db.scalar(q.order_by(Appointment.starts_at).limit(1))
    if appt:
        return appt
    when = func.coalesce(Intervention.scheduled_for, Intervention.due_at)
    q = select(Intervention, when).where(
        Intervention.encounter_id == enc.id,
        Intervention.intervention_type.in_(APPOINTMENT_ACTIVITIES),
        Intervention.status.in_(workflow.ACTIVE_STATUSES), when >= now)
    if days_ahead:
        q = q.where(when <= now + dt.timedelta(days=days_ahead))
    prefer = case((Intervention.intervention_type == APPOINTMENT_ACTIVITIES[0], 0), else_=1)
    row = db.execute(q.order_by(prefer, when).limit(1)).first()
    if not row:
        return None
    starts = row[1] if row[1].tzinfo else row[1].replace(tzinfo=dt.UTC)
    return SimpleNamespace(id=None, starts_at=starts, location=None, activity_id=row[0].id)


def _last_missed(db: Session, enc: Encounter) -> Appointment | None:
    if _next_booked(db, enc, None):  # already rebooked
        return None
    return db.scalar(select(Appointment).where(
        Appointment.encounter_id == enc.id, Appointment.status == "MISSED")
        .order_by(Appointment.starts_at.desc()).limit(1))


def idempotency_key(purpose: str, enc_id: int) -> str:
    return f"email-{purpose}-{enc_id}-{clock.now():%Y%m%d}"


def _readmitted(db: Session, enc: Encounter) -> bool:
    out = db.scalar(select(Outcome).where(Outcome.encounter_id == enc.id))
    return bool((out and out.status == OutcomeStatus.READMITTED_30D) or db.scalar(
        select(Encounter.id).where(Encounter.patient_id == enc.patient_id,
                                   Encounter.status == EncounterStatus.ADMITTED)))


# ------------------------------------------------------------------ message
def _compose(c: EmailCandidate, purpose: str) -> None:
    s = get_settings()
    p = c.enc.patient
    first = p.full_name.split()[0]
    hospital = s.hospital_name
    call = f"call {s.clinic_phone}" if s.clinic_phone else "call the clinic desk"
    appt = c.appointment
    rows: list[tuple[str, str]] = []
    if appt:
        day, time = when_text(appt.starts_at)
        rows = [("Date", day), ("Time", time)]
    if c.doctor:
        rows.append(("Doctor", c.doctor))
    rows.append(("Department", c.enc.department.name))
    if appt and appt.location:
        rows.append(("Location", appt.location))

    if purpose == "appointment_reminder":
        day = rows[0][1] if appt else ""
        c.subject = f"Reminder: your follow-up appointment on {day}"
        intro = (f"This is a reminder from your care team at {hospital} about your follow-up "
                 "appointment after your recent hospital stay.")
        ask = (f"Please bring your discharge papers and the medicines you are taking. If you "
               f"cannot come, please {call} to choose another time.")
    elif purpose == "missed_appointment":
        day = rows[0][1] if appt else "recently"
        c.subject = "We missed you at your follow-up appointment"
        intro = (f"We missed you at your follow-up appointment on {day}. This check after your "
                 f"hospital stay is important for your recovery.")
        ask = f"Please {call} to book a new appointment at a time that suits you."
    else:  # follow_up_check_in
        c.subject = f"How are you feeling? A check-in from {hospital}"
        intro = (f"Your care team at {hospital} would like to know how you are feeling since "
                 "you went home.")
        ask = (f"Please reply to this email or {call} if anything has changed or you have "
               "questions.")
        if not appt:
            rows = [r for r in rows if r[0] in ("Doctor", "Department")]
    coord = f"Your care coordinator: {c.coordinator}" if c.coordinator else ""
    emergency = f"In an emergency, call {s.emergency_number or '112'} immediately."

    table = "\n".join(f"  {k}: {v}" for k, v in rows)
    c.text = "\n".join(x for x in [
        f"Dear {first},", "", intro, "", table, "", ask, coord, "", emergency, "",
        f"Warm regards,\nCare team, {hospital}"] if x is not None)

    e = html.escape
    trs = "".join(f"<tr><td style='padding:4px 12px 4px 0;color:#4f6570'>{e(k)}</td>"
                  f"<td style='padding:4px 0;font-weight:600;color:#162b36'>{e(v)}</td></tr>"
                  for k, v in rows)
    c.html = (
        "<div style='font-family:Segoe UI,Arial,sans-serif;max-width:560px;margin:auto;"
        "border:1px solid #dfece6;border-radius:14px;overflow:hidden'>"
        f"<div style='background:#0b9b6c;color:#fff;padding:16px 20px;font-size:18px;"
        f"font-weight:700'>{e(hospital)}</div>"
        f"<div style='padding:20px;color:#162b36;font-size:14px;line-height:1.5'>"
        f"<p>Dear {e(first)},</p><p>{e(intro)}</p>"
        + (f"<table style='margin:12px 0;font-size:14px'>{trs}</table>" if trs else "")
        + f"<p>{e(ask)}</p>"
        + (f"<p>{e(coord)}</p>" if coord else "")
        + f"<p style='color:#b42318;font-weight:600'>{e(emergency)}</p>"
        f"<p>Warm regards,<br>Care team, {e(hospital)}</p></div></div>")


# ------------------------------------------------------------------ preview / send
def build(db: Session, user: User, purpose: str, band: str | None = None,
          days_ahead: int | None = None) -> EmailBatch:
    """Read-only: who would get this email now, and who is skipped and why."""
    if purpose not in PURPOSES:
        raise ValueError(f"unknown purpose {purpose}")
    days = days_ahead or DEFAULT_DAYS_AHEAD
    batch = EmailBatch(purpose, days)
    for enc in reminders._my_encounters(db, user):
        pred = workflow.latest_prediction(db, enc.id)
        if band and (not pred or pred.band != band):
            continue
        if purpose == "appointment_reminder":
            appt = _next_booked(db, enc, days)
        elif purpose == "missed_appointment":
            appt = _last_missed(db, enc)
        else:
            appt = _next_booked(db, enc, None)
        coord_id = enc.assigned_coordinator_id or user.id
        c = EmailCandidate(enc, pred.band if pred else None, pred.probability if pred else None,
                           appt, present.user_name(db, enc.attending_clinician_id),
                           present.user_name(db, coord_id))
        p = enc.patient
        if _readmitted(db, enc):
            c.reason = "Readmitted: no reminder needed"
        elif not p.email:
            c.reason = "No email address on file"
        elif not _consented(db, p):
            c.reason = "No email consent for reminders"
        elif purpose == "appointment_reminder" and not appt:
            c.reason = f"No booked appointment in the next {days} days"
        elif purpose == "missed_appointment" and not appt:
            c.reason = "No missed appointment (or already rebooked)"
        elif db.scalar(select(ScheduledMessage.id).where(
                ScheduledMessage.idempotency_key == idempotency_key(purpose, enc.id))):
            c.reason = "Already emailed today for this"
        if not c.reason:
            _compose(c, purpose)
        (batch.skipped if c.reason else batch.eligible).append(c)
    # Soonest appointment first, then highest risk
    batch.eligible.sort(key=lambda c: (c.appointment.starts_at if c.appointment
                                       and purpose == "appointment_reminder" else clock.now(),
                                       -(c.probability or 0)))
    return batch


def _sent_by_today(db: Session, user: User) -> int:
    start = clock.now().replace(hour=0, minute=0, second=0, microsecond=0)
    rows = db.scalars(select(ScheduledMessage.params_json).where(
        ScheduledMessage.channel == CHANNEL, ScheduledMessage.created_at >= start))
    return sum(1 for p in rows if (p or {}).get("sent_by") == user.id)


def send(db: Session, user: User, encounter_ids: list[int], purpose: str,
         band: str | None = None, days_ahead: int | None = None, via: str = "assistant") -> dict:
    """Send to the given stays, re-validating every one at send time. Commits."""
    reminders.require_coordinator(user)
    s = get_settings()
    ready, label, problem = delivery_status()
    if not ready:
        raise HTTPException(503, {"code": "email_not_ready", "message": problem})
    ids = list(dict.fromkeys(int(i) for i in encounter_ids))
    if not ids:
        raise HTTPException(422, {"code": "no_patients", "message": "Choose at least one patient"})
    if len(ids) > s.reminder_batch_max:
        raise HTTPException(422, {"code": "batch_too_large",
                                  "message": f"Send at most {s.reminder_batch_max} at a time"})
    left = s.reminder_daily_max - _sent_by_today(db, user)
    batch = build(db, user, purpose, band, days_ahead)
    current = {c.enc.id: c for c in batch.eligible}
    skipped_now = {c.enc.id: c.reason for c in batch.skipped}
    redirect = s.patient_email_redirect.strip()
    result = {"sent": [], "failed": [], "skipped": [], "delivery": label, "purpose": purpose}
    outgoing: list[EmailCandidate] = []
    for enc_id in ids:
        c = current.get(enc_id)
        if c is None:
            result["skipped"].append({"encounter_id": enc_id,
                                      "reason": skipped_now.get(enc_id) or "Not one of your patients"})
        elif len(outgoing) >= left:
            result["skipped"].append({"encounter_id": enc_id,
                                      "reason": "Daily reminder limit reached"})
        else:
            outgoing.append(c)

    msgs = []
    for c in outgoing:
        to, subject, text, body_html = c.enc.patient.email, c.subject, c.text, c.html
        if redirect:
            note = (f"[Demo redirect] This email was meant for {c.enc.patient.full_name} "
                    f"<{to}> ({c.enc.patient.mrn}).")
            subject = f"[Demo -> {c.enc.patient.full_name}] {subject}"
            text = f"{note}\n\n{text}"
            body_html = (f"<p style='font-family:Arial;background:#fffaeb;border:1px solid "
                         f"#fedf89;padding:8px 12px;border-radius:8px'>{html.escape(note)}</p>"
                         + body_html)
            to = redirect
        msgs.append((to, subject, text, body_html))
    sends = mailer.send_many(msgs) if msgs else []

    now = clock.now()
    for c, r in zip(outgoing, sends, strict=True):
        p = c.enc.patient
        pid = f"email-{uuid.uuid4().hex[:16]}"
        db.add(ScheduledMessage(
            encounter_id=c.enc.id, patient_id=p.id, channel=CHANNEL,
            template_key=f"email_{purpose}", language="en",
            params_json={"sent_by": user.id, "via": via, "subject": c.subject,
                         "redirected_to": redirect or None,
                         "appointment_id": c.appointment.id if c.appointment else None},
            send_at=now, status=MessageStatus.SENT if r.ok else MessageStatus.FAILED,
            attempts=1, idempotency_key=idempotency_key(purpose, c.enc.id),
            provider_message_id=pid, last_error=r.error, sent_at=now if r.ok else None))
        db.add(MessageEvent(provider_message_id=pid, channel=CHANNEL, direction="outbound",
                            type=f"email_{purpose}", patient_id=p.id, encounter_id=c.enc.id,
                            body=f"Subject: {c.subject}\n\n{c.text}", status=r.status,
                            payload_json={"sent_by": user.id, "via": via,
                                          "to": mask_email(p.email)}))
        row = {"encounter_id": c.enc.id, "patient": p.full_name, "mrn": p.mrn,
               "to": mask_email(p.email)}
        (result["sent"] if r.ok else result["failed"]).append(
            row if r.ok else {**row, "reason": r.error})
    db.flush()
    audit_chain.record(db, user, "email.send", "coordinator", user.id, {
        "via": via, "purpose": purpose, "delivery": label, "redirected": bool(redirect),
        "requested": len(ids), "sent": [x["encounter_id"] for x in result["sent"]],
        "failed": [x["encounter_id"] for x in result["failed"]],
        "skipped": [x["encounter_id"] for x in result["skipped"]]})
    db.commit()
    return result
