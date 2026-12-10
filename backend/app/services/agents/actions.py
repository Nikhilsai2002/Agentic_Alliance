"""Carry out a prepared CareBot action after the user presses Confirm.

Never trusts what was prepared: every executor re-checks the user's role and scope
(routes.common.get_encounter) and goes through the same workflow functions as the screens,
so the same rules, audit entries and notifications apply.
"""
from __future__ import annotations

import datetime as dt

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models import Escalation, Intervention, InterventionStatus, Role, TriageColour, User
from app.services import patient_email, reminders, workflow
from app.services.patient_email import when_text

COORD = {Role.COORDINATOR}
ROLES = {
    "send_follow_up_reminders": COORD, "send_whatsapp_reminders": COORD,
    "send_email_reminders": COORD, "update_activity": COORD, "schedule_activity": COORD,
    "log_follow_up_call": COORD,
    "raise_escalation": {Role.COORDINATOR, Role.CLINICIAN},
    "acknowledge_escalation": {Role.CLINICIAN},
}


def _enc(db: Session, enc_id: int, user: User):
    from app.routes.common import get_encounter
    return get_encounter(db, enc_id, user)


def _iv(db: Session, iv_id: int, user: User) -> Intervention:
    iv = db.get(Intervention, iv_id)
    if not iv:
        raise HTTPException(404, {"code": "not_found", "message": "Activity not found"})
    _enc(db, iv.encounter_id, user)
    return iv


def _whatsapp(db, user, p):
    from app.services.assistant import _sent_summary
    r = reminders.send(db, user, p["encounter_ids"], via="assistant")
    links = [{"label": f"Open WhatsApp for {x['patient']}", "to": x["url"]}
             for x in r["links"][:6]]
    return _sent_summary(r), links, [x["encounter_id"] for x in r["sent"]]


def _email(db, user, p):
    r = patient_email.send(db, user, p["encounter_ids"], p["purpose"], p.get("band"),
                           p.get("days_ahead"), via="assistant")
    lines = []
    if r["sent"]:
        lines.append(f"Emailed {len(r['sent'])} patients ({r['delivery']}):")
        lines += [f"- {x['patient']} ({x['mrn']}) to {x['to']}" for x in r["sent"][:10]]
        if len(r["sent"]) > 10:
            lines.append(f"- and {len(r['sent']) - 10} more")
    else:
        lines.append("No emails were sent.")
    if r["failed"]:
        lines.append(f"Failed ({len(r['failed'])}):")
        lines += [f"- {x['patient']}: {x['reason']}" for x in r["failed"][:6]]
    if r["skipped"]:
        lines.append(f"Skipped at send time ({len(r['skipped'])}): "
                     + "; ".join(sorted({x['reason'] for x in r["skipped"]})))
    return "\n".join(lines), [], [x["encounter_id"] for x in r["sent"]]


def _update(db, user, p):
    iv = _iv(db, p["activity_id"], user)
    workflow.change_intervention_status(db, iv, InterventionStatus(p["status"]), user,
                                        p.get("comment"))
    db.commit()
    word = {"COMPLETED": "done", "CANCELLED": "cancelled", "IN_PROGRESS": "in progress"}
    return f"Updated: \"{iv.description}\" is now {word[p['status']]}.", [], [iv.encounter_id]


def _schedule(db, user, p):
    iv = _iv(db, p["activity_id"], user)
    when = dt.datetime.fromisoformat(p["when"])
    workflow.schedule_intervention(db, iv, when, user, p.get("comment"))
    db.commit()
    return (f"Scheduled: \"{iv.description}\" for {' '.join(when_text(when))}.", [],
            [iv.encounter_id])


def _call(db, user, p):
    enc = _enc(db, p["encounter_id"], user)
    data = dict(p)
    if data.get("next_follow_up_at"):
        data["next_follow_up_at"] = dt.datetime.fromisoformat(data["next_follow_up_at"])
    rec = workflow.record_follow_up(db, enc, user, data)
    db.commit()
    text = (f"Call logged for {enc.patient.full_name} "
            f"({'reached' if rec.contact_successful else 'not reached'}, attempt "
            f"{rec.attempt_number}).")
    if rec.next_action:
        text += f" Next: {rec.next_action}."
    if rec.escalation_id:
        text += " The doctor was alerted (escalation raised)."
    return text, [], [enc.id]


def _raise(db, user, p):
    enc = _enc(db, p["encounter_id"], user)
    esc = workflow.raise_escalation(db, enc, user, p["concern"], TriageColour(p["severity"]))
    db.commit()
    return (f"Escalation raised ({esc.severity.value}) for {enc.patient.full_name}. The "
            f"department's doctors were notified; they must acknowledge within "
            f"{esc.sla_ack_minutes} minutes.", [{"label": "Open escalations",
                                                 "to": "/escalations"}], [enc.id])


def _ack(db, user, p):
    esc = db.get(Escalation, p["escalation_id"])
    if not esc:
        raise HTTPException(404, {"code": "not_found", "message": "Escalation not found"})
    enc = _enc(db, esc.encounter_id, user)
    workflow.acknowledge_escalation(db, esc, user)
    db.commit()
    return (f"Acknowledged the escalation for {enc.patient.full_name}. Record your decision "
            "in Escalations.", [{"label": "Open escalations", "to": "/escalations"}], [enc.id])


EXECUTORS = {
    "send_follow_up_reminders": _whatsapp, "send_whatsapp_reminders": _whatsapp,
    "send_email_reminders": _email, "update_activity": _update,
    "schedule_activity": _schedule, "log_follow_up_call": _call,
    "raise_escalation": _raise, "acknowledge_escalation": _ack,
}


def execute(db: Session, user: User, action: dict) -> tuple[bool, str, list, list]:
    """-> (ok, text, links, encounter ids touched). Errors become a readable sentence."""
    fn = EXECUTORS.get(action["type"])
    if fn is None or user.role not in ROLES.get(action["type"], set()):
        return False, "That action isn't available to your role.", [], []
    try:
        text, links, encs = fn(db, user, action.get("payload") or {})
        return True, text, links, encs
    except HTTPException as exc:
        db.rollback()
        detail = exc.detail if isinstance(exc.detail, dict) else {"message": str(exc.detail)}
        return False, f"Could not complete \"{action.get('label', 'the action')}\": " \
                      f"{detail.get('message', 'request refused')}.", [], []
