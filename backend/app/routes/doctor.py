"""Doctor workspace (queue, Evaluate for discharge, Approve / Hold) and discharge packet
actions used by coordinators (translate, simulated SMS/WhatsApp)."""
import uuid

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import (
    CarePlan,
    Encounter,
    EncounterStatus,
    MessageEvent,
    Patient,
    Readiness,
    Role,
    User,
)
from app.routes.common import get_encounter
from app.security import require_role
from app.services import ai_governance, audit_chain, evaluation, present, scoping, workflow

router = APIRouter(tags=["doctor"])
DOCTOR = (Role.CLINICIAN, Role.ADMIN)  # may view the queue
DECIDES = (Role.CLINICIAN,)  # only doctors evaluate, approve, hold or edit the guide
QUEUE_STATES = {"AWAITING_EVALUATION", "READY_FOR_REVIEW", "HELD", "AWAITING_COORDINATOR",
                "APPROVED", "PLAN_DECIDED"}


@router.get("/api/doctor/queue")
def queue(status: str | None = None, search: str | None = None,
          encounter_status: EncounterStatus | None = None, band: str | None = None,
          readiness: str | None = None, plan_status: str | None = None,
          db: Session = Depends(get_db), user: User = Depends(require_role(*DOCTOR))):
    """"My patients": the stays this doctor is the attending for, newest admission first.
    Filters mirror the patient directory; the status chips count within the other filters."""
    q = scoping.scope_encounters(select(Encounter).join(Patient), user)
    if user.role == Role.CLINICIAN:
        q = q.where(Encounter.attending_clinician_id == user.id)
    if search and search.strip():
        like = f"%{search.strip()}%"
        q = q.where(or_(Patient.mrn.ilike(like), Patient.full_name.ilike(like),
                        Encounter.encounter_code.ilike(like)))
    if encounter_status:
        q = q.where(Encounter.status == encounter_status)
    if readiness:
        try:
            states = [Readiness(s.strip()) for s in readiness.split(",") if s.strip()]
        except ValueError:
            raise HTTPException(422, {"code": "bad_readiness",
                                      "message": "Unknown readiness state"}) from None
        q = q.where(Encounter.readiness.in_(states))
    rows = [present.encounter_summary(db, enc) for enc in db.scalars(q)]
    if band:
        rows = [r for r in rows if r["risk"] and r["risk"]["band"] == band.upper()]
    if plan_status:
        wanted_plan = {"APPROVED", "MODIFIED"} if plan_status == "APPROVED" else {plan_status}
        rows = [r for r in rows if (r["plan_status"] or "NONE") in wanted_plan]
    counts = {k: 0 for k in QUEUE_STATES}
    for r in rows:
        counts[r["doctor_status"]] += 1
    if status:
        wanted = {x.strip().upper() for x in status.split(",")}
        if not wanted <= QUEUE_STATES:
            raise HTTPException(422, {"code": "bad_status", "message": "Unknown queue status"})
        rows = [r for r in rows if r["doctor_status"] in wanted]
    rows.sort(key=lambda r: r["admitted_at"] or "", reverse=True)
    return {"items": rows, "total": len(rows), "counts": counts}


@router.post("/api/encounters/{encounter_id}/evaluate")
def evaluate(encounter_id: int, db: Session = Depends(get_db),
             user: User = Depends(require_role(*DECIDES))):
    enc = get_encounter(db, encounter_id, user)
    out = evaluation.evaluate(db, enc, user)
    db.commit()
    return {**out, "encounter": present.encounter_summary(db, enc)}


class ActionIn(BaseModel):
    id: int | None = None
    intervention_type: str | None = None
    description: str = Field(min_length=2, max_length=300)
    due_offset_days: int = Field(3, ge=0, le=60)


class ApproveIn(BaseModel):
    actions: list[ActionIn]
    guide_text: str | None = Field(None, max_length=6000)
    comment: str | None = Field(None, max_length=1000)
    readiness_reason: str | None = Field(None, max_length=1000)


@router.post("/api/encounters/{encounter_id}/approve-discharge")
def approve_discharge(encounter_id: int, body: ApproveIn, db: Session = Depends(get_db),
                      user: User = Depends(require_role(*DECIDES))):
    enc = get_encounter(db, encounter_id, user)
    plan = workflow.approve_discharge(db, enc, user, [a.model_dump() for a in body.actions],
                                      body.guide_text, body.comment, body.readiness_reason)
    db.commit()
    return {"plan": present.plan_out(db, plan), "encounter": present.encounter_summary(db, enc)}


class HoldIn(BaseModel):
    readiness: Readiness = Readiness.DISCHARGE_POSTPONED
    reason: str = Field(min_length=3, max_length=1000)


@router.post("/api/encounters/{encounter_id}/hold")
def hold(encounter_id: int, body: HoldIn, db: Session = Depends(get_db),
         user: User = Depends(require_role(*DECIDES))):
    enc = get_encounter(db, encounter_id, user)
    workflow.hold_discharge(db, enc, user, body.readiness, body.reason)
    db.commit()
    return present.encounter_summary(db, enc)


class GuideIn(BaseModel):
    guide_text: str = Field(min_length=20, max_length=6000)


@router.put("/api/care-plans/{plan_id}/guide")
def save_guide(plan_id: int, body: GuideIn, db: Session = Depends(get_db),
               user: User = Depends(require_role(*DECIDES))):
    plan = _plan(db, plan_id, user)
    if plan.status.value != "PENDING":
        raise HTTPException(409, {"code": "locked", "message": "The plan is already approved"})
    plan.guide_text = body.guide_text.strip()
    plan.translations_json = {}  # translations must be redone from the new text
    audit_chain.record(db, user, "plan.guide_edit", "care_plan", plan.id, {})
    db.commit()
    return present.plan_out(db, plan)


def _plan(db: Session, plan_id: int, user: User) -> CarePlan:
    plan = db.get(CarePlan, plan_id)
    if not plan:
        raise HTTPException(404, {"code": "not_found", "message": "Plan not found"})
    get_encounter(db, plan.encounter_id, user)
    return plan


class TranslateIn(BaseModel):
    language: str


@router.post("/api/care-plans/{plan_id}/translate")
def translate(plan_id: int, body: TranslateIn, db: Session = Depends(get_db),
              user: User = Depends(require_role(Role.COORDINATOR, Role.CLINICIAN, Role.ADMIN))):
    plan = _plan(db, plan_id, user)
    out = evaluation.translate_guide(db, plan, body.language, user)
    db.commit()
    return {"language": body.language, "language_name": evaluation.LANGUAGES[body.language],
            **out}


@router.get("/api/languages")
def languages(db: Session = Depends(get_db),
              user: User = Depends(require_role(Role.COORDINATOR, Role.CLINICIAN, Role.ADMIN))):
    return {"languages": evaluation.LANGUAGES,
            "translation_allowed": ai_governance.permitted(db, "translation", user),
            "ai_available": ai_governance.provider_ready()}


class SendIn(BaseModel):
    channel: str = Field(pattern="^(sms|whatsapp)$")
    language: str = "en"


@router.post("/api/care-plans/{plan_id}/send")
def send_packet(plan_id: int, body: SendIn, db: Session = Depends(get_db),
                user: User = Depends(require_role(Role.COORDINATOR, Role.ADMIN))):
    """Simulated delivery: recorded and shown in an in-app phone, never sent for real."""
    plan = _plan(db, plan_id, user)
    enc = db.get(Encounter, plan.encounter_id)
    if plan.status.value not in ("APPROVED", "MODIFIED") or not plan.guide_text:
        raise HTTPException(409, {"code": "not_approved",
                                  "message": "Only a doctor-approved guide can be sent"})
    if not enc.patient.phone_e164:
        raise HTTPException(422, {"code": "no_phone", "message": "No phone number on file. "
                                  "Ask Front Desk to add one."})
    text = plan.guide_text
    if body.language != "en":
        tr = (plan.translations_json or {}).get(body.language)
        if not tr:
            raise HTTPException(422, {"code": "not_translated",
                                      "message": "Translate the guide into this language first"})
        text = tr["text"]
    ev = MessageEvent(provider_message_id=f"sim-{uuid.uuid4().hex[:16]}",
                      channel=f"simulated_{body.channel}", direction="outbound",
                      type="discharge_guide", patient_id=enc.patient_id, encounter_id=enc.id,
                      body=text[:4000], status="SIMULATED",
                      payload_json={"language": body.language, "sent_by": user.id})
    db.add(ev)
    audit_chain.record(db, user, "packet.send_simulated", "encounter", enc.id,
                       {"channel": body.channel, "language": body.language})
    db.commit()
    phone = enc.patient.phone_e164
    return {"id": ev.id, "channel": body.channel, "language": body.language,
            "to": f"•••• {phone[-4:]}", "status": "SIMULATED", "text": text,
            "label": "Simulated message: not sent to a real phone"}


@router.get("/api/encounters/{encounter_id}/messages")
def messages(encounter_id: int, db: Session = Depends(get_db),
             user: User = Depends(require_role(Role.COORDINATOR, Role.CLINICIAN, Role.ADMIN))):
    get_encounter(db, encounter_id, user)
    rows = db.scalars(select(MessageEvent).where(MessageEvent.encounter_id == encounter_id)
                      .order_by(MessageEvent.id.desc()))
    return {"items": [{"id": m.id, "channel": m.channel, "status": m.status, "body": m.body,
                       "language": (m.payload_json or {}).get("language"),
                       "at": present.iso(m.received_at)} for m in rows]}


