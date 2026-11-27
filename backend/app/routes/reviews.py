"""Recommendations (PRD Module 7) and clinician review (F04)."""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import CarePlan, Encounter, ReviewStatus, Role, User
from app.routes.common import get_encounter
from app.security import STAFF, require_role
from app.services import present, scoping, workflow

router = APIRouter(tags=["reviews"])
CLIN = (Role.CLINICIAN,)  # clinical decisions are doctors' only


def _plan(db: Session, plan_id: int, user: User) -> CarePlan:
    plan = db.get(CarePlan, plan_id)
    if not plan:
        raise HTTPException(404, {"code": "not_found", "message": "Plan not found"})
    get_encounter(db, plan.encounter_id, user)  # scope check
    return plan


@router.post("/api/recommendations/{encounter_id}/generate")
def generate(encounter_id: int, db: Session = Depends(get_db),
             user: User = Depends(require_role(*CLIN))):
    enc = get_encounter(db, encounter_id, user)
    plan = workflow.generate_plan(db, enc, user)
    db.commit()
    return present.plan_out(db, plan)


@router.get("/api/recommendations/{encounter_id}")
def get_plan(encounter_id: int, db: Session = Depends(get_db),
             user: User = Depends(require_role(*STAFF))):
    get_encounter(db, encounter_id, user)
    return present.plan_out(db, workflow.current_plan(db, encounter_id))


@router.get("/api/clinical-reviews/pending")
def pending(db: Session = Depends(get_db), user: User = Depends(require_role(*CLIN))):
    q = scoping.scope_encounters(
        select(CarePlan).join(Encounter, Encounter.id == CarePlan.encounter_id)
        .where(CarePlan.is_current.is_(True), CarePlan.status == ReviewStatus.PENDING), user)
    items = []
    for plan in db.scalars(q):
        enc = db.get(Encounter, plan.encounter_id)
        items.append({**present.encounter_summary(db, enc), "plan_id": plan.id,
                      "plan_created_at": present.iso(plan.created_at),
                      "actions": len(plan.actions_json or [])})
    items.sort(key=lambda r: -(r["risk"]["probability"] if r["risk"] else 0))
    return {"items": items, "total": len(items)}


class ApproveIn(BaseModel):
    comment: str | None = None


class RejectIn(BaseModel):
    reason_code: str
    comment: str | None = None


class ActionIn(BaseModel):
    id: int | None = None
    intervention_type: str | None = None
    description: str
    due_offset_days: int = 3


class ModifyIn(BaseModel):
    actions: list[ActionIn]
    comment: str | None = None


@router.post("/api/clinical-reviews/{plan_id}/approve")
def approve(plan_id: int, body: ApproveIn, db: Session = Depends(get_db),
            user: User = Depends(require_role(*CLIN))):
    plan = workflow.approve_plan(db, _plan(db, plan_id, user), user, body.comment)
    db.commit()
    return present.plan_out(db, plan)


@router.post("/api/clinical-reviews/{plan_id}/reject")
def reject(plan_id: int, body: RejectIn, db: Session = Depends(get_db),
           user: User = Depends(require_role(*CLIN))):
    plan = workflow.reject_plan(db, _plan(db, plan_id, user), user, body.reason_code,
                                body.comment)
    db.commit()
    return present.plan_out(db, plan)


@router.put("/api/clinical-reviews/{plan_id}/modify")
def modify(plan_id: int, body: ModifyIn, db: Session = Depends(get_db),
           user: User = Depends(require_role(*CLIN))):
    plan = workflow.modify_plan(db, _plan(db, plan_id, user), user,
                                [a.model_dump() for a in body.actions], body.comment)
    db.commit()
    return present.plan_out(db, plan)
