"""Coordinator worklist, interventions, follow-ups, escalations, notifications."""
import datetime as dt

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app import clock
from app.db import get_db
from app.models import (
    Encounter,
    EncounterStatus,
    Escalation,
    EscalationStatus,
    FollowUpRecord,
    Intervention,
    InterventionStatus,
    Notification,
    Role,
    TriageColour,
    User,
)
from app.routes.common import get_encounter
from app.security import STAFF, require_role
from app.services import audit_chain, present, readmission, scoping, workflow

router = APIRouter(tags=["coordination"])
COORD = (Role.COORDINATOR, Role.ADMIN)
IS = InterventionStatus
WORK_STATUSES = {IS.APPROVED, IS.ASSIGNED, IS.IN_PROGRESS, IS.COMPLETED, IS.CANCELLED,
                 IS.ESCALATED}


def worklist_rows(db: Session, user: User) -> list[dict]:
    """One row per discharged encounter that has coordinator activities."""
    now = clock.now()
    q = scoping.scope_encounters(
        select(Encounter).where(Encounter.status == EncounterStatus.DISCHARGED), user)
    rows = []
    for enc in db.scalars(q):
        ivs = [iv for iv in db.scalars(select(Intervention).where(
            Intervention.encounter_id == enc.id)) if iv.status in WORK_STATUSES]
        if not ivs:
            continue
        active = [iv for iv in ivs if iv.status in workflow.ACTIVE_STATUSES | {IS.ESCALATED}]
        overdue = [iv for iv in ivs if workflow.is_overdue(iv, now)]
        due = [iv for iv in ivs if iv.status in workflow.ACTIVE_STATUSES and iv not in overdue]
        dues = sorted(iv.due_at for iv in active if iv.due_at)
        upcoming = sorted((iv for iv in active if iv.due_at), key=lambda iv: iv.due_at)
        open_esc = db.scalar(select(Escalation).where(
            Escalation.encounter_id == enc.id, Escalation.status != EscalationStatus.RESOLVED))
        coords = sorted({present.user_name(db, iv.assigned_coordinator_id) or "Unassigned"
                         for iv in active})
        again = readmission.readmitted_as(db, enc)
        rows.append({
            **present.encounter_summary(db, enc),
            "next_due": present.iso(dues[0]) if dues else None,
            # The suggested interventions themselves, soonest first (worklist shows them)
            "next_activity": upcoming[0].description if upcoming else None,
            "activities": [iv.description for iv in upcoming],
            "next_due_hours": round((dues[0] - now).total_seconds() / 3600, 1) if dues else None,
            "pending_tasks": len(active), "overdue_tasks": len(overdue),
            "due_tasks": len(due),  # pending and not yet overdue
            "completed_tasks": sum(iv.status == IS.COMPLETED for iv in ivs),
            "escalated": open_esc is not None,
            "assigned_coordinators": coords,
            # every activity counts for "assigned to me", including completed ones
            "assigned_coordinator_ids": sorted({iv.assigned_coordinator_id for iv in ivs
                                                if iv.assigned_coordinator_id}),
            "readmitted_as": ({"id": again.id, "encounter_code": again.encounter_code}
                              if again else None),
            "follow_up_day": (int((now - enc.discharged_at).total_seconds() // 86400) + 1
                              if enc.discharged_at else None),
            "task_status": ("READMITTED" if again else "CLOSED" if enc.follow_up_closed_at
                            else "ESCALATED" if open_esc
                            else "OVERDUE" if overdue else "PENDING" if active else "COMPLETED"),
        })
    return rows


@router.get("/api/worklist")
def worklist(band: str | None = None, department_id: int | None = None,
             task_status: str | None = None, overdue_only: bool = False,
             activity: str | None = None,
             coordinator_id: int | None = None, mine: bool = False,
             db: Session = Depends(get_db),
             user: User = Depends(require_role(Role.COORDINATOR, Role.ADMIN, Role.CLINICIAN))):
    """`activity` keeps patients with at least one activity in that state
    (pending | overdue | completed | escalated) — matches the dashboard KPI cards."""
    rows = worklist_rows(db, user)
    if activity:
        key = {"pending": "due_tasks", "overdue": "overdue_tasks",
               "completed": "completed_tasks", "escalated": "escalated"}.get(activity.lower())
        if not key:
            raise HTTPException(422, {"code": "bad_activity",
                                      "message": "activity must be pending, overdue, completed "
                                                 "or escalated"})
        rows = [r for r in rows if r[key]]
    if band:
        rows = [r for r in rows if r["risk"] and r["risk"]["band"] == band.upper()]
    if department_id:
        rows = [r for r in rows if r["department"]["id"] == department_id]
    if task_status:
        rows = [r for r in rows if r["task_status"] == task_status.upper()]
    if overdue_only:
        rows = [r for r in rows if r["overdue_tasks"]]
    if mine:
        coordinator_id = user.id
    if coordinator_id:
        rows = [r for r in rows if coordinator_id in r["assigned_coordinator_ids"]]
    # Risk-prioritised: highest predicted risk first, then earliest due date.
    # Escalated / overdue rows are highlighted in the UI rather than reordered.
    # Prioritised: open work first (escalated, overdue, pending), highest risk first within
    # it; finished or readmitted plans go to the bottom.
    rows.sort(key=lambda r: (r["task_status"] in ("COMPLETED", "READMITTED", "CLOSED"),
                             -(r["risk"]["probability"] if r["risk"] else 0),
                             r["next_due"] or "9999"))
    return {"items": rows, "total": len(rows)}


@router.get("/api/interventions")
def list_interventions(encounter_id: int | None = None, status: str | None = None,
                       db: Session = Depends(get_db),
                       user: User = Depends(require_role(*STAFF))):
    q = scoping.scope_encounters(
        select(Intervention).join(Encounter, Encounter.id == Intervention.encounter_id), user)
    if encounter_id:
        q = q.where(Intervention.encounter_id == encounter_id)
    now = clock.now()
    items = [present.intervention_out(db, iv, now)
             for iv in db.scalars(q.order_by(Intervention.id))]
    if status:
        items = [i for i in items if i["display_status"] == status.upper()]
    return {"items": items, "total": len(items)}


class StatusIn(BaseModel):
    status: InterventionStatus
    comment: str | None = None


def _intervention(db: Session, iv_id: int, user: User) -> Intervention:
    iv = db.get(Intervention, iv_id)
    if not iv:
        raise HTTPException(404, {"code": "not_found", "message": "Activity not found"})
    get_encounter(db, iv.encounter_id, user)
    return iv


@router.put("/api/interventions/{iv_id}/status")
def set_status(iv_id: int, body: StatusIn, db: Session = Depends(get_db),
               user: User = Depends(require_role(*COORD))):
    iv = workflow.change_intervention_status(db, _intervention(db, iv_id, user), body.status,
                                             user, body.comment)
    db.commit()
    return present.intervention_out(db, iv)


class ScheduleIn(BaseModel):
    scheduled_for: dt.datetime
    comment: str | None = None


@router.put("/api/interventions/{iv_id}/schedule")
def schedule(iv_id: int, body: ScheduleIn, db: Session = Depends(get_db),
             user: User = Depends(require_role(*COORD))):
    iv = workflow.schedule_intervention(db, _intervention(db, iv_id, user),
                                        _aware(body.scheduled_for), user, body.comment)
    db.commit()
    return present.intervention_out(db, iv)


class AssignIn(BaseModel):
    coordinator_id: int


@router.put("/api/interventions/{iv_id}/assign")
def assign(iv_id: int, body: AssignIn, db: Session = Depends(get_db),
           user: User = Depends(require_role(*COORD))):
    iv = _intervention(db, iv_id, user)
    coord = db.get(User, body.coordinator_id)
    if not coord or coord.role != Role.COORDINATOR or not coord.is_active:
        raise HTTPException(422, {"code": "bad_coordinator",
                                  "message": "Choose an active coordinator"})
    if iv.status not in workflow.ACTIVE_STATUSES | {IS.ESCALATED}:
        raise HTTPException(409, {"code": "not_assignable", "message": "Activity is not active"})
    before = iv.assigned_coordinator_id
    iv.assigned_coordinator_id = coord.id
    if iv.status == IS.APPROVED:
        iv.status = IS.ASSIGNED
    iv.updated_at = clock.now()
    audit_chain.record(db, user, "intervention.assign", "intervention", iv.id,
                       {"before": before, "after": coord.id})
    db.commit()
    return present.intervention_out(db, iv)


class FollowUpIn(BaseModel):
    encounter_id: int
    intervention_id: int | None = None
    call_at: dt.datetime | None = None
    contact_successful: bool
    patient_feedback: str | None = None
    symptoms: list[str] = []
    next_action: str | None = None
    next_follow_up_at: dt.datetime | None = None
    comments: str | None = None
    complete_activity: bool = False
    escalate: bool = False
    concern: str | None = None
    severity: TriageColour = TriageColour.AMBER


@router.get("/api/coordination/today")
def today(mine: bool = False, db: Session = Depends(get_db),
          user: User = Depends(require_role(Role.COORDINATOR, Role.ADMIN))):
    """The coordinator's day, one queue in action order:
    overdue -> due today -> doctor recommends readmission -> waiting on the doctor ->
    ready to close (day 30 passed) -> upcoming (next 7 days)."""
    now = clock.now()
    end_of_day = now.replace(hour=23, minute=59, second=59, microsecond=0)
    week = now + dt.timedelta(days=7)
    q = scoping.scope_encounters(select(Encounter).where(
        Encounter.status == EncounterStatus.DISCHARGED,
        Encounter.follow_up_closed_at.is_(None)), user)
    groups: dict[str, list] = {k: [] for k in (
        "overdue", "due_today", "readmit", "waiting_on_doctor", "ready_to_close", "upcoming")}
    patients = 0
    for enc in db.scalars(q):
        if readmission.readmitted_as(db, enc):
            continue
        ivs = list(db.scalars(select(Intervention).where(Intervention.encounter_id == enc.id)))
        if mine and user.id not in {enc.assigned_coordinator_id,
                                    *(iv.assigned_coordinator_id for iv in ivs)}:
            continue
        patients += 1
        days = (now - enc.discharged_at).total_seconds() / 86400 if enc.discharged_at else 0
        base = {
            "encounter_id": enc.id, "encounter_code": enc.encounter_code,
            "patient": {"full_name": enc.patient.full_name, "mrn": enc.patient.mrn},
            "department": enc.department.name,
            "risk": present.risk_brief(workflow.latest_prediction(db, enc.id)),
            "day": max(int(days) + 1, 1),
        }
        for iv in ivs:
            if iv.status not in workflow.ACTIVE_STATUSES or not iv.due_at:
                continue
            row = {**base, "activity_id": iv.id, "activity": iv.description,
                   "activity_type": iv.intervention_type, "due_at": present.iso(iv.due_at),
                   "hours_to_due": round((iv.due_at - now).total_seconds() / 3600, 1)}
            if iv.due_at < now:
                groups["overdue"].append(row)
            elif iv.due_at <= end_of_day:
                groups["due_today"].append(row)
            elif iv.due_at <= week:
                groups["upcoming"].append(row)
        open_esc = db.scalar(select(Escalation).where(
            Escalation.encounter_id == enc.id, Escalation.status != EscalationStatus.RESOLVED)
            .order_by(Escalation.id.desc()).limit(1))
        if open_esc:
            groups["waiting_on_doctor"].append({
                **base, "escalation_id": open_esc.id, "severity": open_esc.severity.value,
                "concern": open_esc.reported_concern, "opened_at": present.iso(open_esc.opened_at),
                "status": workflow.ESCALATION_DISPLAY[open_esc.status]})
        rec = readmission.recommendation_out(db, enc)
        if rec and days <= readmission.WINDOW_DAYS and not (
                rec["consent"] and not rec["consent"]["agreed"]):
            groups["readmit"].append({**base, "recommendation": rec})
        if days >= workflow.FOLLOW_UP_DAYS and not open_esc:
            groups["ready_to_close"].append(base)

    def by_risk(r):
        return -(r["risk"]["probability"] if r["risk"] else 0)
    for key in ("overdue", "due_today", "upcoming"):
        groups[key].sort(key=lambda r: (r["due_at"], by_risk(r)))
    groups["waiting_on_doctor"].sort(key=lambda r: ({"RED": 0, "AMBER": 1}.get(r["severity"], 2),
                                                    r["opened_at"]))
    groups["readmit"].sort(key=by_risk)
    groups["ready_to_close"].sort(key=lambda r: -r["day"])
    return {"generated_at": present.iso(now), "patients": patients,
            "counts": {k: len(v) for k, v in groups.items()}, **groups}


def _aware(d: dt.datetime | None) -> dt.datetime | None:
    if d and d.tzinfo is None:
        return d.replace(tzinfo=dt.UTC)
    return d


@router.post("/api/followups")
def create_follow_up(body: FollowUpIn, db: Session = Depends(get_db),
                     user: User = Depends(require_role(*COORD))):
    enc = get_encounter(db, body.encounter_id, user)
    data = body.model_dump()
    data["call_at"] = _aware(body.call_at)
    data["next_follow_up_at"] = _aware(body.next_follow_up_at)
    rec = workflow.record_follow_up(db, enc, user, data)
    db.commit()
    return present.follow_up_out(db, rec)


@router.get("/api/followups")
def list_follow_ups(encounter_id: int, db: Session = Depends(get_db),
                    user: User = Depends(require_role(*STAFF))):
    get_encounter(db, encounter_id, user)
    rows = db.scalars(select(FollowUpRecord).where(FollowUpRecord.encounter_id == encounter_id)
                      .order_by(FollowUpRecord.id.desc()))
    return {"items": [present.follow_up_out(db, r) for r in rows]}


class EscalateIn(BaseModel):
    concern: str
    severity: TriageColour = TriageColour.AMBER


@router.post("/api/followups/{followup_id}/escalate")
def escalate_follow_up(followup_id: int, body: EscalateIn, db: Session = Depends(get_db),
                       user: User = Depends(require_role(*COORD))):
    rec = db.get(FollowUpRecord, followup_id)
    if not rec:
        raise HTTPException(404, {"code": "not_found", "message": "Follow-up not found"})
    enc = get_encounter(db, rec.encounter_id, user)
    esc = workflow.raise_escalation(db, enc, user, body.concern, body.severity, "coordinator",
                                    f"followup:{rec.id}")
    rec.escalation_id = esc.id
    db.commit()
    return present.escalation_out(db, esc)


class RaiseIn(BaseModel):
    encounter_id: int
    concern: str
    severity: TriageColour = TriageColour.AMBER


@router.post("/api/escalations")
def raise_escalation(body: RaiseIn, db: Session = Depends(get_db),
                     user: User = Depends(require_role(Role.COORDINATOR, Role.CLINICIAN,
                                                       Role.ADMIN))):
    enc = get_encounter(db, body.encounter_id, user)
    esc = workflow.raise_escalation(db, enc, user, body.concern, body.severity)
    db.commit()
    return present.escalation_out(db, esc)


@router.get("/api/escalations")
def list_escalations(status: str | None = None, db: Session = Depends(get_db),
                     user: User = Depends(require_role(*STAFF))):
    q = scoping.scope_encounters(
        select(Escalation).join(Encounter, Encounter.id == Escalation.encounter_id), user)
    items = [present.escalation_out(db, e) for e in db.scalars(q.order_by(Escalation.id.desc()))]
    if status == "active":
        items = [i for i in items if i["status"] != "RESOLVED"]
    elif status:
        items = [i for i in items if i["display_status"].lower().replace(" ", "_") == status]
    severity_rank = {"RED": 0, "AMBER": 1, "GREEN": 2}
    items.sort(key=lambda i: (i["status"] == "RESOLVED", severity_rank[i["severity"]],
                              i["opened_at"]))
    return {"items": items, "total": len(items)}


def _esc(db: Session, esc_id: int, user: User) -> Escalation:
    esc = db.get(Escalation, esc_id)
    if not esc:
        raise HTTPException(404, {"code": "not_found", "message": "Escalation not found"})
    get_encounter(db, esc.encounter_id, user)
    return esc


@router.post("/api/escalations/{esc_id}/ack")
def ack(esc_id: int, db: Session = Depends(get_db),
        user: User = Depends(require_role(Role.CLINICIAN, Role.ADMIN))):
    esc = workflow.acknowledge_escalation(db, _esc(db, esc_id, user), user)
    db.commit()
    return present.escalation_out(db, esc)


class AssessIn(BaseModel):
    assessment: str
    note: str | None = None


@router.post("/api/escalations/{esc_id}/assess")
def assess(esc_id: int, body: AssessIn, db: Session = Depends(get_db),
           user: User = Depends(require_role(Role.CLINICIAN, Role.ADMIN))):
    esc = workflow.resolve_escalation(db, _esc(db, esc_id, user), user, body.assessment,
                                      body.note)
    db.commit()
    return present.escalation_out(db, esc)


def _my_notifications(user: User):
    return select(Notification).where(or_(
        Notification.user_id == user.id,
        (Notification.role == user.role.value) & (
            (Notification.department_id == user.department_id)
            if user.department_id else Notification.id.is_not(None))))


@router.post("/api/notifications/{notification_id}/read")
def mark_read(notification_id: int, db: Session = Depends(get_db),
              user: User = Depends(require_role(*STAFF))):
    n = db.scalar(_my_notifications(user).where(Notification.id == notification_id))
    if not n:
        raise HTTPException(404, {"code": "not_found", "message": "Notification not found"})
    n.read_at = n.read_at or clock.now()
    db.commit()
    return {"id": n.id, "read": True}


@router.post("/api/notifications/read-all")
def mark_all_read(db: Session = Depends(get_db), user: User = Depends(require_role(*STAFF))):
    n = 0
    for row in db.scalars(_my_notifications(user).where(Notification.read_at.is_(None))):
        row.read_at = clock.now()
        n += 1
    db.commit()
    return {"marked": n}


@router.get("/api/notifications")
def notifications(db: Session = Depends(get_db), user: User = Depends(require_role(*STAFF))):
    q = _my_notifications(user).order_by(Notification.id.desc()).limit(30)
    rows = db.scalars(q).all()
    return {"items": [{"id": n.id, "kind": n.kind, "title": n.title, "ref": n.ref,
                       "created_at": present.iso(n.created_at), "read": n.read_at is not None}
                      for n in rows],
            "unread": sum(1 for n in rows if n.read_at is None)}
