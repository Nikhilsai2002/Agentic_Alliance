"""Encounters, discharge readiness, checklist, discharge, outcomes, summary, brief."""
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import (
    Encounter,
    EncounterStatus,
    ItemStatus,
    OutcomeStatus,
    Patient,
    Readiness,
    RiskPrediction,
    Role,
    User,
)
from app.routes.common import get_encounter, paginate
from app.security import STAFF, require_role
from app.services import present, readmission, scoping, workflow

router = APIRouter(tags=["encounters"])
CLIN = (Role.CLINICIAN,)  # clinical decisions are doctors' only


@router.get("/api/encounters")
def list_encounters(
    status: EncounterStatus | None = None,
    readiness: str | None = Query(None, description="Readiness states, comma-separated"),
    band: str | None = None, department_id: int | None = None, search: str | None = None,
    plan_status: str | None = None,
    page: int = Query(1, ge=1), page_size: int = Query(25, ge=1, le=100),
    unassigned: bool = False,
    db: Session = Depends(get_db), user: User = Depends(require_role(*STAFF, Role.FRONT_DESK)),
):
    q = scoping.scope_encounters(select(Encounter).join(Patient), user)
    if unassigned:
        q = q.where(Encounter.attending_clinician_id.is_(None))
    if status:
        q = q.where(Encounter.status == status)
    if readiness:
        try:
            states = [Readiness(s.strip()) for s in readiness.split(",") if s.strip()]
        except ValueError:
            raise HTTPException(422, {"code": "bad_readiness",
                                      "message": "Unknown readiness state"}) from None
        q = q.where(Encounter.readiness.in_(states))
    if department_id:
        q = q.where(Encounter.department_id == department_id)
    if search:
        like = f"%{search.strip()}%"
        q = q.where(or_(Patient.mrn.ilike(like), Patient.full_name.ilike(like),
                        Encounter.encounter_code.ilike(like)))
    if band:
        q = q.join(RiskPrediction, (RiskPrediction.encounter_id == Encounter.id)
                   & RiskPrediction.is_latest.is_(True)).where(
            RiskPrediction.band == band.upper(), Encounter.evaluated_at.is_not(None))
    rows = [present.encounter_summary(db, e) for e in db.scalars(q.order_by(Encounter.id))]
    if plan_status:
        # "APPROVED" includes plans the clinician modified and approved in one step
        wanted = {"APPROVED", "MODIFIED"} if plan_status == "APPROVED" else {plan_status}
        rows = [r for r in rows if (r["plan_status"] or "NONE") in wanted]
    if user.role == Role.FRONT_DESK:
        # Front Desk works with registration and routing, not risk scores
        for r in rows:
            r["risk"] = None
        rows.sort(key=lambda r: r["admitted_at"] or "", reverse=True)
    elif user.role == Role.COORDINATOR:
        # Newest assignment first, so a patient the front desk just routed is on top
        rows.sort(key=lambda r: r["coordinator_assigned_at"] or r["admitted_at"] or "",
                  reverse=True)
    else:
        # Highest risk first within the page set
        rows.sort(key=lambda r: -(r["risk"]["probability"] if r["risk"] else -1))
    start = (page - 1) * page_size
    return paginate(page, page_size, len(rows), rows[start:start + page_size])


@router.get("/api/encounters/{encounter_id}")
def encounter_detail(encounter_id: int, db: Session = Depends(get_db),
                     user: User = Depends(require_role(Role.CLINICIAN, Role.COORDINATOR, Role.FRONT_DESK))):
    enc = get_encounter(db, encounter_id, user)
    if user.role == Role.FRONT_DESK:
        return present.front_desk_detail(db, enc)
    out = present.encounter_detail(db, enc)
    db.commit()  # readiness items may have been created
    return out


@router.get("/api/briefs/{encounter_id}")
def brief(encounter_id: int, db: Session = Depends(get_db),
          user: User = Depends(require_role(Role.CLINICIAN, Role.COORDINATOR))):
    """U08 30-second Clinical Brief: same stored data as the record, compact."""
    d = encounter_detail(encounter_id, db, user)
    return {k: d[k] for k in ("id", "encounter_code", "patient", "department", "status",
                              "readiness", "readiness_label", "length_of_stay", "prediction",
                              "explanation", "plan", "readiness_items")} | {
        "open_checklist_items": sum(1 for i in d["readiness_items"]
                                    if i["status"] not in ("DONE", "NA")),
        "medication_flags": (d["prediction"] or {}).get("medication_flags") or [],
    }


class ReadinessIn(BaseModel):
    readiness: Readiness
    reason: str | None = None


@router.put("/api/encounters/{encounter_id}/discharge-readiness")
def set_readiness(encounter_id: int, body: ReadinessIn, db: Session = Depends(get_db),
                  user: User = Depends(require_role(*CLIN))):
    enc = get_encounter(db, encounter_id, user)
    workflow.set_readiness(db, enc, body.readiness, body.reason, user)
    db.commit()
    return present.encounter_summary(db, enc)


class ConfirmDischargeIn(BaseModel):
    reason: str | None = None


@router.post("/api/encounters/{encounter_id}/discharge")
def discharge(encounter_id: int, body: ConfirmDischargeIn | None = None,
              db: Session = Depends(get_db),
              user: User = Depends(require_role(Role.COORDINATOR))):
    """Coordinator confirms the discharge after the doctor's approval and their checklist."""
    enc = get_encounter(db, encounter_id, user)
    workflow.confirm_discharge(db, enc, user, body.reason if body else None)
    db.commit()
    return present.encounter_summary(db, enc)


@router.get("/api/handovers")
def handovers(db: Session = Depends(get_db),
              user: User = Depends(require_role(Role.COORDINATOR, Role.ADMIN))):
    """Patients the doctor approved for discharge, waiting for the coordinator's checklist."""
    q = scoping.scope_encounters(select(Encounter).where(
        Encounter.status == EncounterStatus.ADMITTED,
        Encounter.readiness == Readiness.FIT_FOR_DISCHARGE), user)
    rows = []
    for enc in db.scalars(q):
        if not workflow.handover_pending(db, enc):
            continue
        plan = workflow.current_plan(db, enc.id)
        items = workflow.ensure_readiness_items(db, enc)
        mine = [i for i in items if i.owner_role == "coordinator"]
        rows.append({
            **present.encounter_summary(db, enc),
            "approved_by": present.user_name(db, plan.clinician_id),
            "approved_at": present.iso(plan.approved_at),
            "coordinator_items_open": sum(i.status.value not in ("DONE", "NA") for i in mine),
            "coordinator_items_total": len(mine),
            "activities_to_set_up": len(workflow.activities_to_set_up(db, enc)),
            "assigned_to_me": enc.assigned_coordinator_id == user.id,
        })
    rows.sort(key=lambda r: (not r["assigned_to_me"],
                             -(r["risk"]["probability"] if r["risk"] else 0)))
    db.commit()
    return {"items": rows, "total": len(rows)}


@router.get("/api/readiness/{encounter_id}")
def readiness_items(encounter_id: int, db: Session = Depends(get_db),
                    user: User = Depends(require_role(*STAFF))):
    enc = get_encounter(db, encounter_id, user)
    items = workflow.ensure_readiness_items(db, enc)
    db.commit()
    return [{"item_key": i.item_key, "label": workflow.READINESS_LABELS[i.item_key],
             "status": i.status.value, "owner_role": i.owner_role, "note": i.note} for i in items]


class ItemIn(BaseModel):
    status: ItemStatus
    note: str | None = None


@router.put("/api/readiness/{encounter_id}/{item_key}")
def set_item(encounter_id: int, item_key: str, body: ItemIn, db: Session = Depends(get_db),
             user: User = Depends(require_role(Role.CLINICIAN, Role.COORDINATOR, Role.ADMIN))):
    enc = get_encounter(db, encounter_id, user)
    item = workflow.set_readiness_item(db, enc, item_key, body.status, body.note, user)
    db.commit()
    return {"item_key": item.item_key, "status": item.status.value, "note": item.note}


@router.get("/api/discharge-summary/{encounter_id}")
def discharge_summary(encounter_id: int, db: Session = Depends(get_db),
                      user: User = Depends(require_role(*STAFF))):
    return present.discharge_summary(db, get_encounter(db, encounter_id, user))


class OutcomeIn(BaseModel):
    status: OutcomeStatus


@router.post("/api/outcomes/{encounter_id}")
def record_outcome(encounter_id: int, body: OutcomeIn, db: Session = Depends(get_db),
                   user: User = Depends(require_role(*CLIN))):
    enc = get_encounter(db, encounter_id, user)
    out = workflow.record_outcome(db, enc, body.status, user)
    db.commit()
    return {"encounter_id": enc.id, "status": out.status.value,
            "verified_at": present.iso(out.verified_at)}


# ------------------------------------------------------------------ 30-day readmission
# The coordinator (care plan worsening), the doctor (after an escalation) or the front desk
# (patient arrives) readmits in one step; assignment, bed and closing the old plan are automatic.
READMITTERS = (Role.COORDINATOR, Role.CLINICIAN, Role.FRONT_DESK)


class ReadmitIn(BaseModel):
    reason: str = Field(min_length=3, max_length=500)
    route: str = "emergency"


@router.get("/api/encounters/{encounter_id}/readmit-preview")
def readmit_preview(encounter_id: int, db: Session = Depends(get_db),
                    user: User = Depends(require_role(*READMITTERS))):
    return readmission.preview(db, get_encounter(db, encounter_id, user), user)


@router.post("/api/encounters/{encounter_id}/readmit", status_code=201)
def readmit(encounter_id: int, body: ReadmitIn, db: Session = Depends(get_db),
            user: User = Depends(require_role(*READMITTERS))):
    enc = readmission.readmit(db, get_encounter(db, encounter_id, user), user,
                              body.reason.strip(), body.route)
    db.commit()
    return present.encounter_summary(db, enc)


class ConsentIn(BaseModel):
    agreed: bool
    note: str | None = Field(default=None, max_length=500)


@router.post("/api/encounters/{encounter_id}/readmit-consent")
def readmit_consent(encounter_id: int, body: ConsentIn, db: Session = Depends(get_db),
                    user: User = Depends(require_role(Role.COORDINATOR))):
    """The patient's answer to the doctor's readmission recommendation (coordinator call)."""
    enc = get_encounter(db, encounter_id, user)
    workflow.record_readmit_consent(db, enc, user, body.agreed, body.note)
    db.commit()
    return present.readmission_link(db, enc)


class CloseFollowUpIn(BaseModel):
    closure: str
    note: str | None = Field(default=None, max_length=1000)


@router.post("/api/encounters/{encounter_id}/close-follow-up")
def close_follow_up(encounter_id: int, body: CloseFollowUpIn, db: Session = Depends(get_db),
                    user: User = Depends(require_role(Role.COORDINATOR, Role.ADMIN))):
    """Day 30: close the follow-up plan (completed), or earlier as lost to follow-up."""
    enc = get_encounter(db, encounter_id, user)
    workflow.close_follow_up(db, enc, user, body.closure, body.note)
    db.commit()
    return present.follow_up_window(enc)


@router.get("/api/outcomes/{encounter_id}")
def get_outcome(encounter_id: int, db: Session = Depends(get_db),
                user: User = Depends(require_role(*STAFF))):
    return present.encounter_detail(db, get_encounter(db, encounter_id, user))["outcome"]


@router.get("/api/patients")
def list_patients(search: str | None = None, department_id: int | None = None,
                  page: int = Query(1, ge=1), page_size: int = Query(25, ge=1, le=100),
                  db: Session = Depends(get_db), user: User = Depends(require_role(*STAFF))):
    q = scoping.scope_encounters(select(Patient).join(Encounter), user).distinct()
    if department_id:
        q = q.where(Encounter.department_id == department_id)
    if search:
        like = f"%{search.strip()}%"
        q = q.where(or_(Patient.mrn.ilike(like), Patient.full_name.ilike(like)))
    total = db.scalar(select(func.count()).select_from(q.subquery()))
    patients = db.scalars(q.order_by(Patient.mrn).offset((page - 1) * page_size)
                          .limit(page_size)).all()
    items = []
    for p in patients:
        encs = sorted(p.encounters, key=lambda e: e.admitted_at, reverse=True)
        latest = encs[0] if encs else None
        items.append({"id": p.id, "mrn": p.mrn, "full_name": p.full_name, "sex": p.sex,
                      "age_band": p.age_band, "is_synthetic": p.is_synthetic,
                      "encounters": len(encs),
                      "latest_encounter":
                          present.encounter_summary(db, latest) if latest else None})
    return paginate(page, page_size, total, items)


@router.get("/api/patients/{patient_id}")
def get_patient(patient_id: int, db: Session = Depends(get_db),
                user: User = Depends(require_role(*STAFF))):
    p = db.get(Patient, patient_id)
    encs = [e for e in (p.encounters if p else []) if scoping.can_see(user, e)]
    if not p or not encs:
        from fastapi import HTTPException
        raise HTTPException(404, {"code": "not_found", "message": "Patient not found"})
    return {"id": p.id, "mrn": p.mrn, "full_name": p.full_name, "sex": p.sex,
            "age_band": p.age_band, "preferred_language": p.preferred_language,
            "is_synthetic": p.is_synthetic,
            "encounters": [present.encounter_summary(db, e) for e in encs]}
