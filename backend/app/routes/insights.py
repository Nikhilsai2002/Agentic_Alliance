"""Dashboards for Front Desk and Doctor, Admin analytics (end-to-end funnel, per-doctor and
per-coordinator performance, prediction log) and Leadership extras (department charts,
overdue feed, bed/cost estimate, quality metrics). Live queries only."""
import datetime as dt
from statistics import median

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import clock
from app.db import get_db
from app.models import (
    AuditLog,
    CarePlan,
    ClinicalReport,
    Department,
    Encounter,
    EncounterStatus,
    Escalation,
    EscalationStatus,
    FollowUpRecord,
    Intervention,
    InterventionStatus,
    Outcome,
    OutcomeStatus,
    ReviewStatus,
    RiskPrediction,
    Role,
    User,
)
from app.security import require_role
from app.services import bands, present, scoping, workflow

router = APIRouter(tags=["insights"])
IS = InterventionStatus
APPROVED_FAMILY = {IS.APPROVED, IS.ASSIGNED, IS.IN_PROGRESS, IS.COMPLETED, IS.ESCALATED}


def _hours(a: dt.datetime | None, b: dt.datetime | None) -> float | None:
    return (b - a).total_seconds() / 3600 if a and b else None


def _rate(num: int, den: int) -> float | None:
    return num / den if den else None


# ------------------------------------------------------------------ Front Desk
@router.get("/api/dashboard/front-desk")
def front_desk_dashboard(db: Session = Depends(get_db),
                         _: User = Depends(require_role(Role.FRONT_DESK, Role.COORDINATOR, Role.ADMIN))):
    now = clock.now()
    day = now - dt.timedelta(hours=24)
    encs = list(db.scalars(select(Encounter)))
    admitted = [e for e in encs if e.status == EncounterStatus.ADMITTED]
    unassigned = [e for e in admitted if not e.attending_clinician_id]
    no_coord = [e for e in admitted if not e.assigned_coordinator_id]
    readmits = [e for e in encs if e.is_readmission and e.admitted_at >= now - dt.timedelta(days=30)]
    reports_today = db.scalar(select(func.count(ClinicalReport.id))
                              .where(ClinicalReport.created_at >= day))
    no_reports = [e for e in admitted if not db.scalar(
        select(func.count(ClinicalReport.id)).where(ClinicalReport.patient_id == e.patient_id))]
    beds = [{"department": d.name, "beds": d.bed_count,
             "occupied": sum(1 for e in admitted if e.department_id == d.id)}
            for d in db.scalars(select(Department).where(Department.is_active.is_(True))
                                .order_by(Department.name))]

    def rows(xs):
        out = [present.encounter_summary(db, e) for e in xs]
        for r in out:
            r["risk"] = None  # Front Desk does not see risk scores
        return sorted(out, key=lambda r: r["admitted_at"], reverse=True)[:10]

    return {
        "kpis": {"admissions_today": sum(1 for e in encs if e.admitted_at >= day),
                 "currently_admitted": len(admitted), "unassigned": len(unassigned),
                 "without_coordinator": len(no_coord), "readmissions_30d": len(readmits),
                 "reports_today": reports_today, "without_reports": len(no_reports)},
        "unassigned": rows(unassigned), "readmissions": rows(readmits),
        "recent": rows([e for e in encs if e.admitted_at >= day]),
        "without_reports": rows(no_reports), "beds": beds,
    }


# ------------------------------------------------------------------ Care coordinator intake
@router.get("/api/dashboard/coordinator/intake")
def coordinator_intake(db: Session = Depends(get_db),
                       user: User = Depends(require_role(Role.COORDINATOR, Role.ADMIN))):
    """30-day readmissions among the coordinator's own patients, and intake still waiting
    for a coordinator (or a doctor) in their department. Admin sees every department."""
    now = clock.now()
    encs = list(db.scalars(select(Encounter)))
    coord = user.role == Role.COORDINATOR
    in_dept = (lambda e: not user.department_id or e.department_id == user.department_id)  # noqa: E731
    mine = (lambda e: not coord or (e.assigned_coordinator_id == user.id and in_dept(e)))  # noqa: E731
    readmits = [e for e in encs if e.is_readmission and mine(e)
                and e.admitted_at >= now - dt.timedelta(days=30)]
    admitted = [e for e in encs if e.status == EncounterStatus.ADMITTED]
    waiting = [e for e in admitted
               if (not e.assigned_coordinator_id and (not coord or in_dept(e)))
               or (not e.attending_clinician_id and mine(e))]

    def rows(xs):
        return sorted((present.encounter_summary(db, e) for e in xs),
                      key=lambda r: r["admitted_at"], reverse=True)[:20]

    scope = "All departments" if not coord or not user.department_id else user.department.name
    return {"scope": scope, "readmissions": rows(readmits), "unassigned": rows(waiting)}


# ------------------------------------------------------------------ Doctor
@router.get("/api/dashboard/doctor")
def doctor_dashboard(db: Session = Depends(get_db),
                     user: User = Depends(require_role(Role.CLINICIAN, Role.ADMIN))):
    q = scoping.scope_encounters(select(Encounter), user)
    if user.role == Role.CLINICIAN:
        q = q.where(Encounter.attending_clinician_id == user.id)
    mine = list(db.scalars(q))
    summaries = [present.encounter_summary(db, e) for e in mine]
    by = lambda s: [r for r in summaries if r["doctor_status"] == s]  # noqa: E731
    admitted = [r for r in summaries if r["status"] == "ADMITTED"]
    esc = [e for e in db.scalars(select(Escalation).where(
        Escalation.status != EscalationStatus.RESOLVED)) if e.encounter_id in {x.id for x in mine}]

    def top(rows):
        return sorted(rows, key=lambda r: (not r["high_priority"],
                                           -(r["risk"]["probability"] if r["risk"] else -1)))[:8]

    return {
        "kpis": {"assigned_inpatients": len(admitted),
                 "awaiting_evaluation": len(by("AWAITING_EVALUATION")),
                 "ready_for_review": len(by("READY_FOR_REVIEW")), "held": len(by("HELD")),
                 "with_coordinator": len(by("AWAITING_COORDINATOR")),
                 "approved": len(by("APPROVED")),
                 "high_risk": sum(1 for r in admitted if r["risk"] and r["risk"]["band"] == "HIGH"),
                 "readmissions": sum(1 for r in admitted if r["is_readmission"]),
                 "open_escalations": len(esc)},
        "awaiting_evaluation": top(by("AWAITING_EVALUATION")),
        "ready_for_review": top(by("READY_FOR_REVIEW")), "held": top(by("HELD")),
        "escalations": [present.escalation_out(db, e) for e in esc][:5],
    }


# ------------------------------------------------------------------ Admin analytics
def _doctor_stats(db: Session, doc: User, encs: list[Encounter], outcomes: dict) -> dict:
    mine = [e for e in encs if e.attending_clinician_id == doc.id]
    plans = list(db.scalars(select(CarePlan).where(CarePlan.clinician_id == doc.id)))
    decided = [p for p in plans if p.status in (ReviewStatus.APPROVED, ReviewStatus.MODIFIED)]
    with_flag = [p for p in decided if p.approved_with_changes is not None]
    holds = db.scalar(select(func.count(AuditLog.id)).where(
        AuditLog.actor_id == doc.id, AuditLog.action == "encounter.readiness",
        AuditLog.data_json.is_not(None))) or 0
    evaluations = db.scalar(select(func.count(AuditLog.id)).where(
        AuditLog.actor_id == doc.id, AuditLog.action == "encounter.evaluate")) or 0
    eval_to_decision = [h for h in (_hours(e.evaluated_at, e.discharged_at) for e in mine) if h]
    admit_to_discharge = [h for h in (_hours(e.admitted_at, e.discharged_at) for e in mine) if h]
    discharged = [e for e in mine if e.status == EncounterStatus.DISCHARGED]
    verified = [outcomes[e.id] for e in discharged if e.id in outcomes
                and outcomes[e.id].status != OutcomeStatus.UNKNOWN]
    readmitted = sum(o.status == OutcomeStatus.READMITTED_30D for o in verified)
    held_now = sum(1 for e in mine if e.status == EncounterStatus.ADMITTED
                   and e.readiness.value in ("NOT_FIT_FOR_DISCHARGE", "DISCHARGE_POSTPONED"))
    return {
        "id": doc.id, "name": doc.full_name, "username": doc.username,
        "department": doc.department.name if doc.department else "All departments",
        "is_active": doc.is_active,
        "assigned_patients": len(mine),
        "inpatients_now": sum(1 for e in mine if e.status == EncounterStatus.ADMITTED),
        "awaiting_evaluation": sum(1 for e in mine if e.status == EncounterStatus.ADMITTED
                                   and not e.evaluated_at),
        "evaluations": evaluations, "approved_discharges": len(decided), "held_now": held_now,
        "readiness_decisions": holds,
        "agreement_rate": _rate(sum(1 for p in with_flag if not p.approved_with_changes),
                                len(with_flag)),
        "median_hours_evaluate_to_discharge": median(eval_to_decision) if eval_to_decision else None,
        "median_length_of_stay_hours": median(admit_to_discharge) if admit_to_discharge else None,
        "verified_outcomes": len(verified), "verified_readmissions": readmitted,
        "readmission_rate": _rate(readmitted, len(verified)),
    }


def _coordinator_stats(db: Session, c: User, now: dt.datetime) -> dict:
    ivs = list(db.scalars(select(Intervention).where(Intervention.assigned_coordinator_id == c.id)))
    work = [iv for iv in ivs if iv.status in APPROVED_FAMILY | {IS.CANCELLED}]
    done = [iv for iv in work if iv.status == IS.COMPLETED]
    on_time = [iv for iv in done if iv.due_at and iv.completed_at and iv.completed_at <= iv.due_at]
    overdue = [iv for iv in work if workflow.is_overdue(iv, now)]
    calls = db.scalar(select(func.count(FollowUpRecord.id)).where(FollowUpRecord.user_id == c.id))
    escalations = db.scalar(select(func.count(Escalation.id)).where(Escalation.raised_by == c.id))
    return {
        "id": c.id, "name": c.full_name, "username": c.username,
        "department": c.department.name if c.department else "All departments",
        "is_active": c.is_active,
        "patients": len({iv.encounter_id for iv in work}), "activities": len(work),
        "completed": len(done), "completed_on_time": len(on_time),
        "on_time_rate": _rate(len(on_time), len(done) + len(overdue)),
        "overdue_now": len(overdue),
        "pending": sum(1 for iv in work if iv.status in (IS.ASSIGNED, IS.APPROVED)),
        "scheduled": sum(1 for iv in work if iv.status == IS.IN_PROGRESS),
        "calls_logged": calls, "escalations_raised": escalations,
    }


@router.get("/api/admin/analytics")
def admin_analytics(db: Session = Depends(get_db),
                    _: User = Depends(require_role(Role.ADMIN))):
    now = clock.now()
    encs = list(db.scalars(select(Encounter)))
    outcomes = {o.encounter_id: o for o in db.scalars(select(Outcome))}
    ivs = list(db.scalars(select(Intervention)))
    work = [iv for iv in ivs if iv.status in APPROVED_FAMILY]
    funnel = [
        {"step": "Admitted", "count": len(encs)},
        {"step": "Assigned to a doctor", "count": sum(1 for e in encs if e.attending_clinician_id)},
        {"step": "Evaluated for discharge", "count": sum(1 for e in encs if e.evaluated_at)},
        {"step": "Discharge approved", "count": sum(1 for e in encs
                                                    if e.status == EncounterStatus.DISCHARGED)},
        {"step": "All follow-ups completed", "count": sum(
            1 for e in encs if e.status == EncounterStatus.DISCHARGED and
            (lambda xs: xs and all(iv.status in (IS.COMPLETED, IS.CANCELLED) for iv in xs))(
                [iv for iv in ivs if iv.encounter_id == e.id and iv.status in
                 APPROVED_FAMILY | {IS.CANCELLED}]))},
        {"step": "30-day outcome verified", "count": sum(
            1 for o in outcomes.values() if o.status != OutcomeStatus.UNKNOWN)},
    ]
    doctors = [u for u in db.scalars(select(User).where(User.role == Role.CLINICIAN)
                                     .order_by(User.full_name))]
    coords = [u for u in db.scalars(select(User).where(User.role == Role.COORDINATOR)
                                    .order_by(User.full_name))]
    plans = [p for p in db.scalars(select(CarePlan)) if p.approved_with_changes is not None]
    ai_plans = [p for p in db.scalars(select(CarePlan).where(CarePlan.llm_model.is_not(None)))]
    preds = db.scalar(select(func.count(RiskPrediction.id)).join(
        Encounter, Encounter.id == RiskPrediction.encounter_id).where(
        Encounter.evaluated_at.is_not(None)))
    verified = [o for o in outcomes.values() if o.status != OutcomeStatus.UNKNOWN]
    return {
        "funnel": funnel,
        "kpis": {
            "patients_admitted": len(encs),
            "inpatients_now": sum(1 for e in encs if e.status == EncounterStatus.ADMITTED),
            "ai_evaluations": preds, "ai_drafted_plans": len(ai_plans),
            "clinician_agreement_rate": _rate(sum(1 for p in plans if not p.approved_with_changes),
                                              len(plans)),
            "follow_up_completion": _rate(sum(iv.status == IS.COMPLETED for iv in work), len(work)),
            "overdue_now": sum(workflow.is_overdue(iv, now) for iv in work),
            "verified_readmission_rate": _rate(
                sum(o.status == OutcomeStatus.READMITTED_30D for o in verified), len(verified)),
            "open_escalations": db.scalar(select(func.count(Escalation.id)).where(
                Escalation.status != EscalationStatus.RESOLVED)),
        },
        "doctors": [_doctor_stats(db, d, encs, outcomes) for d in doctors],
        "coordinators": [_coordinator_stats(db, c, now) for c in coords],
        "labels": {
            "agreement": "Share of approved plans the doctor accepted without changing the "
                         "suggested actions.",
            "on_time": "Completed by the due date, out of completed plus currently overdue.",
            "readmission": "Verified 30-day readmissions among the doctor's discharges with a "
                           "recorded outcome. Small numbers are unstable.",
        },
    }


@router.get("/api/admin/predictions")
def prediction_log(page: int = Query(1, ge=1), page_size: int = Query(50, ge=1, le=200),
                   db: Session = Depends(get_db), _: User = Depends(require_role(Role.ADMIN))):
    # Only predictions from a doctor's evaluation (earlier unevaluated scores stay hidden)
    q = select(RiskPrediction).join(Encounter, Encounter.id == RiskPrediction.encounter_id) \
        .where(Encounter.evaluated_at.is_not(None))
    total = db.scalar(select(func.count()).select_from(q.subquery()))
    rows = db.scalars(q.order_by(RiskPrediction.id.desc())
                      .offset((page - 1) * page_size).limit(page_size))
    items = []
    for p in rows:
        enc = db.get(Encounter, p.encounter_id)
        ev = db.scalar(select(AuditLog).where(AuditLog.action.in_(
            ["encounter.evaluate", "prediction.score"]), AuditLog.entity_id == str(enc.id))
            .order_by(AuditLog.id.desc()).limit(1))
        items.append({"id": p.id, "at": present.iso(p.created_at), "encounter_id": enc.id,
                      "encounter_code": enc.encounter_code, "patient": enc.patient.full_name,
                      "department": enc.department.name, "probability": p.probability,
                      "band": p.band, "stage": p.prediction_stage,
                      "model_version": p.model_version, "explainer": p.explainer,
                      "is_latest": p.is_latest,
                      "triggered_by": present.user_name(db, ev.actor_id) if ev else None})
    return {"page": page, "page_size": page_size, "total": total, "items": items}


# ------------------------------------------------------------------ Leadership extras
@router.get("/api/analytics/leadership/extras")
def leadership_extras(db: Session = Depends(get_db),
                      _: User = Depends(require_role(Role.LEADER, Role.ADMIN))):
    now = clock.now()
    ops = bands.operations(db)
    encs = list(db.scalars(select(Encounter)))
    latest = {e.id: workflow.latest_prediction(db, e.id) for e in encs}
    outcomes = {o.encounter_id: o for o in db.scalars(select(Outcome))}
    ivs = list(db.scalars(select(Intervention)))

    # Department charts
    depts = []
    for d in db.scalars(select(Department).order_by(Department.name)):
        de = [e for e in encs if e.department_id == d.id]
        scored = [latest[e.id] for e in de if latest[e.id]]
        ver = [outcomes[e.id] for e in de if e.id in outcomes
               and outcomes[e.id].status != OutcomeStatus.UNKNOWN]
        r = sum(o.status == OutcomeStatus.READMITTED_30D for o in ver)
        depts.append({
            "department": d.name, "encounters": len(de),
            "high_risk_volume": sum(1 for p in scored if p.band == "HIGH"),
            "avg_risk": (sum(p.probability for p in scored) / len(scored)) if scored else None,
            "verified_total": len(ver), "verified_readmissions": r, "rate": _rate(r, len(ver)),
            "beds": d.bed_count,
            "occupied": sum(1 for e in de if e.status == EncounterStatus.ADMITTED)})

    # Overdue follow-up feed (high-risk first); escalate to leadership after the timer
    feed = []
    for iv in ivs:
        if not workflow.is_overdue(iv, now):
            continue
        enc = db.get(Encounter, iv.encounter_id)
        p = latest.get(enc.id)
        hours = (now - iv.due_at).total_seconds() / 3600
        feed.append({"intervention_id": iv.id, "encounter_id": enc.id,
                     "encounter_code": enc.encounter_code, "patient": enc.patient.full_name,
                     "department": enc.department.name, "activity": iv.description,
                     "band": p.band if p else None, "probability": p.probability if p else None,
                     "due_at": present.iso(iv.due_at), "hours_overdue": round(hours, 1),
                     "coordinator": present.user_name(db, iv.assigned_coordinator_id),
                     "escalated_to_leadership": hours >= ops["overdue_alert_hours"]})
    feed.sort(key=lambda f: (f["band"] != "HIGH", -f["hours_overdue"]))

    # Bed & cost estimate from completed high-risk follow-up bundles (assumption-based)
    impact_rows, avoided = [], 0.0
    beds_saved = cost_saved = 0.0
    for e in encs:
        p = latest.get(e.id)
        if e.status != EncounterStatus.DISCHARGED or not p or p.band != "HIGH":
            continue
        bundle = [iv for iv in ivs if iv.encounter_id == e.id and iv.status in APPROVED_FAMILY]
        if not bundle or not all(iv.status == IS.COMPLETED for iv in bundle):
            continue
        a = p.probability * ops["assumed_risk_reduction"]
        los = e.department.avg_readmission_los or ops["default_readmission_los"]
        cost = e.department.readmission_cost or ops["default_readmission_cost"]
        avoided += a
        beds_saved += a * los
        cost_saved += a * cost
        impact_rows.append({"encounter_code": e.encounter_code, "department": e.department.name,
                            "probability": p.probability, "expected_avoided": a})

    # Quality & AI adoption
    plans = [p for p in db.scalars(select(CarePlan)) if p.approved_with_changes is not None]
    work = [iv for iv in ivs if iv.status in APPROVED_FAMILY]
    done = [iv for iv in work if iv.status == IS.COMPLETED]
    on_time = [iv for iv in done if iv.due_at and iv.completed_at and iv.completed_at <= iv.due_at]
    overdue_now = [iv for iv in work if workflow.is_overdue(iv, now)]
    return {
        "departments": depts,
        "overdue_feed": feed[:50],
        "alert_hours": ops["overdue_alert_hours"],
        "impact": {
            "completed_high_risk_bundles": len(impact_rows),
            "expected_readmissions_avoided": avoided, "bed_days_saved": beds_saved,
            "cost_avoided": cost_saved, "assumed_risk_reduction": ops["assumed_risk_reduction"],
            "label": "Scenario estimate, not a measured effect: completed high-risk follow-up "
                     "bundles x predicted risk x the assumed relative reduction set by Admin, "
                     "using each department's readmission stay and cost.",
            "rows": impact_rows[:20],
        },
        "quality": {
            "clinician_agreement_rate": _rate(sum(1 for p in plans if not p.approved_with_changes),
                                              len(plans)),
            "plans_decided": len(plans),
            "coordinator_sla_compliance": _rate(len(on_time), len(done) + len(overdue_now)),
            "completed": len(done), "completed_on_time": len(on_time),
            "overdue_now": len(overdue_now),
        },
    }
