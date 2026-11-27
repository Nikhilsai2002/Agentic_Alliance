"""Role dashboards and leadership analytics. Live SQL only; verified outcomes only for rates."""
from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import clock
from app.db import get_db
from app.models import (
    CarePlan,
    Department,
    Encounter,
    EncounterStatus,
    Escalation,
    EscalationStatus,
    Intervention,
    InterventionStatus,
    Outcome,
    OutcomeStatus,
    Readiness,
    ReviewStatus,
    Role,
    User,
)
from app.routes.coordination import worklist_rows
from app.security import require_role
from app.services import present, scoping, workflow

router = APIRouter(tags=["analytics"])
IS = InterventionStatus
SIM_LABEL = ("Synthetic demo patients. Outcomes are the historical UCI labels attached to "
             "synthetic records (simulated), not real hospital results.")


def _encs(db: Session, user: User, **filters) -> list[Encounter]:
    q = scoping.scope_encounters(select(Encounter), user)
    for k, v in filters.items():
        q = q.where(getattr(Encounter, k) == v)
    return list(db.scalars(q))


@router.get("/api/dashboard/clinician")
def clinician_dashboard(db: Session = Depends(get_db),
                        user: User = Depends(require_role(Role.CLINICIAN, Role.ADMIN))):
    admitted = _encs(db, user, status=EncounterStatus.ADMITTED)
    preds = {e.id: workflow.latest_prediction(db, e.id) for e in admitted}
    plans = {e.id: workflow.current_plan(db, e.id) for e in _encs(db, user)}
    pending = [eid for eid, p in plans.items() if p and p.status == ReviewStatus.PENDING]
    approved = [eid for eid, p in plans.items()
                if p and p.status in (ReviewStatus.APPROVED, ReviewStatus.MODIFIED)]
    awaiting = [e for e in admitted if e.readiness == Readiness.NOT_ASSESSED]
    reassess = [e for e in admitted if e.readiness in (Readiness.DISCHARGE_POSTPONED,
                                                       Readiness.NOT_FIT_FOR_DISCHARGE)]
    esc_q = scoping.scope_encounters(
        select(Escalation).join(Encounter, Encounter.id == Escalation.encounter_id)
        .where(Escalation.status != EscalationStatus.RESOLVED), user)
    open_esc = list(db.scalars(esc_q))

    def rows(encs):
        out = [present.encounter_summary(db, e) for e in encs]
        return sorted(out, key=lambda r: -(r["risk"]["probability"] if r["risk"] else 0))[:8]

    return {
        "kpis": {
            "assigned_patients": len(admitted),
            "high_risk_patients": sum(1 for p in preds.values() if p and p.band == "HIGH"),
            "pending_reviews": len(pending),
            "approved_plans": len(approved),
            "awaiting_discharge_assessment": len(awaiting),
            "needs_reassessment": len(reassess),
            "open_escalations": len(open_esc),
        },
        "pending_reviews": rows([db.get(Encounter, i) for i in pending]),
        "awaiting_assessment": rows(awaiting),
        "needs_reassessment": rows(reassess),
        "escalations": [present.escalation_out(db, e) for e in open_esc][:5],
        "label": "Counts are live from the database (synthetic demo data).",
    }


@router.get("/api/dashboard/coordinator")
def coordinator_dashboard(db: Session = Depends(get_db),
                          user: User = Depends(require_role(Role.COORDINATOR, Role.ADMIN))):
    rows = worklist_rows(db, user)
    mine = [r for r in rows if user.id in r["assigned_coordinator_ids"]]
    base = mine if user.role == Role.COORDINATOR and mine else rows
    ids = {r["id"] for r in base}
    now = clock.now()
    ivs = [iv for iv in db.scalars(select(Intervention)) if iv.encounter_id in ids]
    overdue = [iv for iv in ivs if workflow.is_overdue(iv, now)]
    pending = [iv for iv in ivs if iv.status in workflow.ACTIVE_STATUSES and iv not in overdue]
    upcoming = sorted((iv for iv in pending if iv.due_at), key=lambda iv: iv.due_at)[:8]
    return {
        "scope": "assigned to you" if base is mine else "all in your scope",
        "kpis": {
            "assigned_patients": len(base),
            "pending_activities": len(pending),
            "overdue_activities": len(overdue),
            "completed_activities": sum(iv.status == IS.COMPLETED for iv in ivs),
            "escalated_cases": sum(1 for r in base if r["escalated"]),
        },
        # patients behind each activity count (what the linked worklist will show)
        "patients": {
            "pending": sum(1 for r in base if r["due_tasks"]),
            "overdue": sum(1 for r in base if r["overdue_tasks"]),
            "completed": sum(1 for r in base if r["completed_tasks"]),
        },
        "priority": base[:8],
        "upcoming": [{**present.intervention_out(db, iv, now),
                      "patient": present.encounter_summary(db, db.get(Encounter, iv.encounter_id))
                      ["patient"]} for iv in upcoming],
        "overdue": [{**present.intervention_out(db, iv, now),
                     "patient": present.encounter_summary(db, db.get(Encounter, iv.encounter_id))
                     ["patient"]} for iv in overdue[:8]],
    }


APPROVED_FAMILY = {IS.APPROVED, IS.ASSIGNED, IS.IN_PROGRESS, IS.COMPLETED, IS.ESCALATED}


@router.get("/api/analytics/leadership")
def leadership(db: Session = Depends(get_db),
               _: User = Depends(require_role(Role.LEADER, Role.ADMIN))):
    now = clock.now()
    outcomes = {o.encounter_id: o for o in db.scalars(select(Outcome))}
    encs = {e.id: e for e in db.scalars(select(Encounter))}

    # A. Department-wise verified readmissions and rates
    depts = []
    for d in db.scalars(select(Department).order_by(Department.name)):
        mine = [o for eid, o in outcomes.items() if encs[eid].department_id == d.id]
        r = sum(o.status == OutcomeStatus.READMITTED_30D for o in mine)
        n = sum(o.status != OutcomeStatus.UNKNOWN for o in mine)
        depts.append({"department": d.name, "verified_readmissions": r, "verified_total": n,
                      "awaiting_verification": sum(o.status == OutcomeStatus.UNKNOWN for o in mine),
                      "rate": r / n if n else None, "small_sample": n < 30})

    # B/C. Verified rate and predicted vs actual (verified outcomes only)
    bands = ["HIGH", "MEDIUM", "LOW"]
    matrix = {b: {"readmitted": 0, "not_readmitted": 0, "mean_predicted": []} for b in bands}
    for eid, o in outcomes.items():
        if o.status == OutcomeStatus.UNKNOWN:
            continue
        pred = workflow.latest_prediction(db, eid)
        if not pred:
            continue
        cell = matrix[pred.band]
        cell["readmitted" if o.status == OutcomeStatus.READMITTED_30D else "not_readmitted"] += 1
        cell["mean_predicted"].append(pred.probability)
    pva = []
    for b in bands:
        c = matrix[b]
        n = c["readmitted"] + c["not_readmitted"]
        pva.append({"band": b, "n": n, "readmitted": c["readmitted"],
                    "not_readmitted": c["not_readmitted"],
                    "observed_rate": c["readmitted"] / n if n else None,
                    "mean_predicted": sum(c["mean_predicted"]) / n if n else None})
    verified = [o for o in outcomes.values() if o.status != OutcomeStatus.UNKNOWN]
    readmitted = sum(o.status == OutcomeStatus.READMITTED_30D for o in verified)

    # D. Intervention completion
    ivs = [iv for iv in db.scalars(select(Intervention)) if iv.status in APPROVED_FAMILY]
    completed = sum(iv.status == IS.COMPLETED for iv in ivs)
    overdue = sum(workflow.is_overdue(iv, now) for iv in ivs)
    pending = sum(iv.status in workflow.ACTIVE_STATUSES | {IS.ESCALATED} for iv in ivs) - overdue
    by_type: dict[str, dict] = {}
    for iv in ivs:
        t = by_type.setdefault(iv.description, {"total": 0, "completed": 0})
        t["total"] += 1
        t["completed"] += iv.status == IS.COMPLETED

    # Risk distribution of current scores
    dist = {b: 0 for b in bands}
    for eid in encs:
        p = workflow.latest_prediction(db, eid)
        if p:
            dist[p.band] += 1

    plans = list(db.scalars(select(CarePlan).where(CarePlan.is_current.is_(True))))
    esc = list(db.scalars(select(Escalation)))
    return {
        "label": SIM_LABEL,
        "departments": depts,
        "verified": {"total": len(verified), "readmitted": readmitted,
                     "rate": readmitted / len(verified) if verified else None,
                     "awaiting_verification": sum(o.status == OutcomeStatus.UNKNOWN
                                                  for o in outcomes.values())},
        "predicted_vs_actual": pva,
        "interventions": {"total_approved": len(ivs), "completed": completed,
                          "pending": pending, "overdue": overdue,
                          "completion_rate": completed / len(ivs) if ivs else None,
                          "by_type": [{"type": k, **v} for k, v in
                                      sorted(by_type.items(), key=lambda kv: -kv[1]["total"])]},
        "risk_distribution": dist,
        "reviews": {s.value: sum(p.status == s for p in plans) for s in ReviewStatus},
        "escalations": {"total": len(esc),
                        "resolved": sum(e.status == EscalationStatus.RESOLVED for e in esc),
                        "acknowledged_within_sla": sum(
                            1 for e in esc if e.ack_at and
                            (e.ack_at - e.opened_at).total_seconds() / 60 <= e.sla_ack_minutes)},
    }
