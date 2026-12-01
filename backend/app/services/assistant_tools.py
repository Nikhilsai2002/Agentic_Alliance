"""Read-only, role-scoped tools the staff assistant may run.

The LLM never writes SQL. It may only name one of these tools; the server checks the
user's role, validates the arguments, and runs fixed ORM queries on the read-only session
(app.db.ReadOnlySession) with department scoping and row caps. Patients appear in results
only as [[PTn]] tokens; real names stay in `Refs` on the server.
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass

from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import clock
from app.ml import predict
from app.models import (
    Department,
    Encounter,
    EncounterStatus,
    Escalation,
    EscalationStatus,
    Intervention,
    Patient,
    RiskPrediction,
    Role,
    User,
)
from app.services import bands, beds, knowledge, present, scoping, workflow
from app.services.assistant_guard import Refs, untrusted

MAX_ROWS = 10
DOCTOR_STATUS = {
    "AWAITING_EVALUATION": "waiting for the doctor's evaluation",
    "READY_FOR_REVIEW": "doctor reviewing discharge plan", "HELD": "discharge on hold",
    "AWAITING_COORDINATOR": "discharge approved, coordinator completing checklist",
    "APPROVED": "discharged", "PLAN_DECIDED": "plan decided",
}

F, C, CO, A, L = Role.FRONT_DESK, Role.CLINICIAN, Role.COORDINATOR, Role.ADMIN, Role.LEADER
RISK_ROLES = {C, CO}


@dataclass
class Ctx:
    user: User
    ro: Session
    refs: Refs


def _d(x: dt.datetime | None) -> str | None:
    return x.strftime("%d %b %Y") if x else None


def _pct(p: float | None) -> float | None:
    return None if p is None else round(p * 100, 1)


def _scoped(ctx: Ctx, stmt):
    return scoping.scope_encounters(stmt, ctx.user)


def _risk(ctx: Ctx, enc: Encounter) -> dict:
    pred = workflow.latest_prediction(ctx.ro, enc.id)
    if not pred:
        return {"risk": "not scored yet"}
    return {"risk_band": pred.band, "risk_probability_pct": _pct(pred.probability),
            "times_baseline": round(pred.times_baseline, 2),
            "confidence": (pred.confidence_json or {}).get("level")}


def patient_link(user: User, enc_id: int) -> str | None:
    """Only roles whose UI can open the patient record get a link."""
    return f"/patients/{enc_id}" if user.role in (F, C, CO) else None


# ------------------------------------------------------------------ argument schemas
class NoArgs(BaseModel):
    pass


class PatientArgs(BaseModel):
    patient: str = Field(pattern=r"^PT\d{1,3}$")


class ListArgs(BaseModel):
    limit: int = Field(5, ge=1, le=MAX_ROWS)
    status: str = Field("admitted", pattern=r"^(admitted|discharged)$")


class SearchArgs(BaseModel):
    query: str = Field(min_length=2, max_length=200)


# ------------------------------------------------------------------ tools
def census(ctx: Ctx, _: NoArgs) -> dict:
    now = clock.now()
    since = now - dt.timedelta(days=30)
    q = _scoped(ctx, select(Encounter))
    encs = list(ctx.ro.scalars(q.limit(5000)))
    admitted = [e for e in encs if e.status == EncounterStatus.ADMITTED]
    disch = [e for e in encs if e.discharged_at and e.discharged_at >= since]
    depts: dict[str, dict] = {}
    for e in admitted:
        depts.setdefault(e.department.name, {"admitted": 0, "discharged_30d": 0})["admitted"] += 1
    for e in disch:
        depts.setdefault(e.department.name, {"admitted": 0, "discharged_30d": 0})[
            "discharged_30d"] += 1
    out = {"scope": ctx.user.department.name if scoping.department_filter(ctx.user)
           else "all departments",
           "currently_admitted": len(admitted), "discharged_last_30_days": len(disch),
           "admitted_30_day_readmissions": sum(e.is_readmission for e in admitted),
           "by_department": [{"department": k, **v} for k, v in sorted(depts.items())]}
    if ctx.user.role != F:
        statuses = [present.doctor_status(e, workflow.current_plan(ctx.ro, e.id))
                    for e in admitted]
        out["waiting_for_doctor_evaluation"] = statuses.count("AWAITING_EVALUATION")
        out["plans_waiting_for_doctor_review"] = statuses.count("READY_FOR_REVIEW")
        out["discharges_on_hold"] = statuses.count("HELD")
        evaluated = [e.id for e in admitted if workflow.is_evaluated(e)]
        latest = {p.encounter_id: p.band for p in ctx.ro.scalars(
            select(RiskPrediction).where(RiskPrediction.is_latest.is_(True),
                                         RiskPrediction.encounter_id.in_(evaluated)))}
        out["admitted_by_risk_band"] = {b: list(latest.values()).count(b)
                                        for b in ("HIGH", "MEDIUM", "LOW")}
        out["admitted_awaiting_doctor_evaluation"] = len(admitted) - len(latest)
        out["open_escalations"] = len(_open_escalations(ctx))
    return out


def bed_occupancy(ctx: Ctx, _: NoArgs) -> dict:
    dept_id = scoping.department_filter(ctx.user)
    q = select(Department).where(Department.is_active.is_(True)).order_by(Department.name)
    if dept_id:
        q = q.where(Department.id == dept_id)
    rows = []
    for d in ctx.ro.scalars(q):
        s = beds.summary(ctx.ro, d)
        rows.append({"department": d.name, "occupied": s["occupied_count"],
                     "bed_count": s["bed_count"] or "no fixed limit",
                     "free": s["free_count"] if s["bed_count"]
                     else "always available (no fixed bed limit; next bed allocated "
                          "automatically)",
                     "next_bed": f"{s['next']['ward']}, bed {s['next']['bed']}" if s["next"]
                     else "none free"})
    return {"departments": rows}


def _resolve(ctx: Ctx, tok: str) -> Encounter | None:
    d = ctx.refs.data.get(tok)
    if not d:
        return None
    enc = ctx.ro.get(Encounter, d["encounter_id"])
    return enc if enc and scoping.can_see(ctx.user, enc) else None


def patient_lookup(ctx: Ctx, a: PatientArgs) -> dict:
    enc = _resolve(ctx, a.patient)
    if not enc:
        return {"error": "patient not found in your scope"}
    plan = workflow.current_plan(ctx.ro, enc.id)
    out = {"patient": f"[[{a.patient}]]", "sex": enc.patient.sex, "age_band": enc.patient.age_band,
           "status": enc.status.value.lower(), "department": enc.department.name,
           "ward": enc.ward, "bed": enc.bed_number, "admitted": _d(enc.admitted_at),
           "discharged": _d(enc.discharged_at), "length_of_stay_days": present.length_of_stay(enc),
           "attending_doctor": present.user_name(ctx.ro, enc.attending_clinician_id),
           "care_coordinator": present.user_name(ctx.ro, enc.assigned_coordinator_id),
           "is_30_day_readmission": enc.is_readmission,
           "discharge_progress": DOCTOR_STATUS.get(present.doctor_status(enc, plan)),
           "discharge_disposition": enc.discharge_disposition,
           "stays_on_record": len(enc.patient.encounters)}
    if ctx.user.role in RISK_ROLES:
        out.update(_risk(ctx, enc))
        out["readiness"] = present.READINESS_LABELS[enc.readiness]
        out["care_plan_status"] = plan.status.value.lower() if plan else "no plan yet"
        if plan:
            ivs = workflow.plan_interventions(ctx.ro, plan.id)
            out["open_activities"] = sum(i.status in workflow.ACTIVE_STATUSES for i in ivs)
            out["overdue_activities"] = sum(workflow.is_overdue(i) for i in ivs)
    return out


def risk_explanation(ctx: Ctx, a: PatientArgs) -> dict:
    enc = _resolve(ctx, a.patient)
    if not enc:
        return {"error": "patient not found in your scope"}
    pred = workflow.latest_prediction(ctx.ro, enc.id)
    if not pred:
        return {"patient": f"[[{a.patient}]]", "risk": "not scored yet: the doctor's evaluation "
                "runs the model"}
    drivers = sorted(pred.drivers_json or [], key=lambda d: -abs(d.get("contribution", 0)))[:5]
    return {
        "patient": f"[[{a.patient}]]", **_risk(ctx, enc), "model_version": pred.model_version,
        "scored": _d(pred.created_at),
        "top_drivers": [{"factor": d.get("label") or d.get("feature"), "value": d.get("value"),
                         "effect": "raises risk" if d.get("contribution", 0) > 0
                         else "lowers risk"} for d in drivers],
        "medication_flags": [untrusted(f.get("text"), 160)
                             for f in (pred.medication_flags_json or [])[:3]],
        "note": "Model drivers explain the score; they are not causes. The doctor decides.",
    }


def high_risk_patients(ctx: Ctx, a: ListArgs) -> dict:
    status = EncounterStatus.ADMITTED if a.status == "admitted" else EncounterStatus.DISCHARGED
    q = _scoped(ctx, select(Encounter, RiskPrediction)
                .join(RiskPrediction, (RiskPrediction.encounter_id == Encounter.id)
                      & RiskPrediction.is_latest.is_(True))
                .where(Encounter.status == status, Encounter.evaluated_at.is_not(None)))
    if status == EncounterStatus.DISCHARGED:
        q = q.where(Encounter.discharged_at >= clock.now() - dt.timedelta(days=30))
    rows = ctx.ro.execute(q.order_by(RiskPrediction.probability.desc()).limit(a.limit)).all()
    return {"status": a.status + (" (last 30 days)" if a.status == "discharged" else ""),
            "patients": [{
                "patient": f"[[{ctx.refs.token(e)}]]", "risk_band": p.band,
                "risk_probability_pct": _pct(p.probability),
                "times_baseline": round(p.times_baseline, 2), "department": e.department.name,
                "ward": e.ward, "bed": e.bed_number, "is_30_day_readmission": e.is_readmission,
                "discharge_progress": DOCTOR_STATUS.get(
                    present.doctor_status(e, workflow.current_plan(ctx.ro, e.id)))}
                for e, p in rows]}


def pending_reviews(ctx: Ctx, _: NoArgs) -> dict:
    q = _scoped(ctx, select(Encounter).where(Encounter.status == EncounterStatus.ADMITTED))
    mine = q.where(Encounter.attending_clinician_id == ctx.user.id)
    encs = list(ctx.ro.scalars(mine.limit(500))) or list(ctx.ro.scalars(q.limit(500)))
    items = []
    for e in encs:
        st = present.doctor_status(e, workflow.current_plan(ctx.ro, e.id))
        if st in ("AWAITING_EVALUATION", "READY_FOR_REVIEW"):
            pred = workflow.latest_prediction(ctx.ro, e.id)
            items.append((pred.probability if pred else -1, e, st, pred))
    items.sort(key=lambda x: -x[0])
    return {"count": len(items), "showing": min(len(items), MAX_ROWS),
            "patients": [{"patient": f"[[{ctx.refs.token(e)}]]", "step": DOCTOR_STATUS[st],
                          "risk_band": p.band if p else "not scored",
                          "admitted": _d(e.admitted_at), "department": e.department.name}
                         for _, e, st, p in items[:MAX_ROWS]]}


def my_activities(ctx: Ctx, _: NoArgs) -> dict:
    now = clock.now()
    base = (select(Intervention).join(Encounter, Encounter.id == Intervention.encounter_id)
            .where(Intervention.status.in_(workflow.ACTIVE_STATUSES),
                   Intervention.due_at.is_not(None)))
    base = _scoped(ctx, base)
    mine = base.where(Intervention.assigned_coordinator_id == ctx.user.id)
    ivs = list(ctx.ro.scalars(mine.order_by(Intervention.due_at).limit(300)))
    if not ivs:
        ivs = list(ctx.ro.scalars(base.order_by(Intervention.due_at).limit(300)))

    def row(iv):
        enc = ctx.ro.get(Encounter, iv.encounter_id)
        return {"patient": f"[[{ctx.refs.token(enc)}]]", "activity": iv.description,
                "due": _d(iv.due_at), "status": present.INTERVENTION_LABELS[
                    workflow.display_status(iv, now)]}
    overdue = [iv for iv in ivs if workflow.is_overdue(iv, now)]
    soon = [iv for iv in ivs if not workflow.is_overdue(iv, now)
            and iv.due_at <= now + dt.timedelta(hours=48)]
    return {"overdue_count": len(overdue), "due_next_48h_count": len(soon),
            "overdue": [row(i) for i in overdue[:6]], "due_next_48h": [row(i) for i in soon[:6]]}


def _open_escalations(ctx: Ctx) -> list[Escalation]:
    q = (select(Escalation).join(Encounter, Encounter.id == Escalation.encounter_id)
         .where(Escalation.status.in_([EscalationStatus.OPEN, EscalationStatus.ACKNOWLEDGED,
                                       EscalationStatus.ASSESSED])))
    return list(ctx.ro.scalars(_scoped(ctx, q).order_by(Escalation.opened_at).limit(200)))


def open_escalations(ctx: Ctx, _: NoArgs) -> dict:
    escs = _open_escalations(ctx)
    out = {"open_count": len(escs),
           "by_severity": {s: sum(e.severity.value == s for e in escs)
                           for s in ("RED", "AMBER", "GREEN")}}
    if ctx.user.role in RISK_ROLES:
        now = clock.now()
        out["escalations"] = [{
            "patient": f"[[{ctx.refs.token(ctx.ro.get(Encounter, e.encounter_id))}]]",
            "severity": e.severity.value, "status": e.status.value.lower(),
            "open_for_minutes": int((now - e.opened_at).total_seconds() // 60),
            "reported_concern": untrusted(e.reported_concern)} for e in escs[:MAX_ROWS]]
    return out


def model_performance(ctx: Ctx, _: NoArgs) -> dict:
    try:
        md = predict.load().metadata
    except predict.ModelUnavailable:
        return {"error": "model artifact not loaded"}
    rf = md["metrics"]["random_forest"]
    top = rf["top_10pct"]
    base = md["metrics"]["test_base_rate"]
    b = bands.current(ctx.ro)
    return {
        "model_version": md["model_version"], "algorithm": "random forest, calibrated",
        "dataset": md["dataset"], "test_encounters": md["metrics"]["test_rows"],
        "roc_auc": round(rf["roc_auc"], 3), "pr_auc": round(rf["pr_auc"], 3),
        "base_readmission_rate_pct": _pct(base),
        "top_10pct_flagged": {"precision_pct": _pct(top["precision"]),
                              "recall_pct": _pct(top["recall"]),
                              "lift_vs_base_rate": round(top["precision"] / base, 1)},
        "band_thresholds": b,
        "label": "Offline test metrics on UCI historical data, not live performance. "
                 "Decision support only; not clinically validated.",
    }


def guideline_search(ctx: Ctx, a: SearchArgs) -> dict:
    hits = knowledge.search(ctx.ro, a.query, "guideline", k=3)
    if not hits:
        return {"passages": [], "note": "No hospital guideline passage matches. An admin can "
                                        "upload guidelines in Admin → AI Governance."}
    return {"passages": [{"tag": f"G{i + 1}", "document": h["title"],
                          "text": untrusted(h["text"], 600)} for i, h in enumerate(hits)]}


class ReminderArgs(BaseModel):
    band: str | None = Field(None, pattern=r"^(HIGH|MEDIUM|LOW)$")


def prepare_follow_up_reminders(ctx: Ctx, a: ReminderArgs) -> dict:
    """Read-only preview. Sending happens only after the coordinator confirms."""
    from app.config import get_settings
    from app.services import channels, reminders

    batch = reminders.build(ctx.ro, ctx.user, a.band)
    try:
        channels.check_ready()
        ready, problem = True, None
    except channels.ChannelNotReady as exc:
        ready, problem = False, str(exc)
    cap = get_settings().reminder_batch_max

    def tok(c):
        return f"[[{ctx.refs.token(c.enc)}]]"
    out = {
        "scope": ctx.user.department.name if ctx.user.department_id else "all departments",
        "filter": f"{a.band} risk only" if a.band else "all risk bands",
        "channel": channels.LABELS[channels.mode()], "channel_ready": ready,
        "channel_problem": problem,
        "will_receive_count": min(len(batch.eligible), cap),
        "will_receive": [{"patient": tok(c), "risk_band": c.band or "not scored",
                          "risk_probability_pct": _pct(c.probability), "about": c.what}
                         for c in batch.eligible[:8]],
        "skipped_count": len(batch.skipped),
        "skipped": [{"patient": tok(c), "reason": c.reason} for c in batch.skipped[:6]],
    }
    if batch.eligible and ready:
        out["_action"] = {"type": "send_follow_up_reminders",
                          "encounter_ids": [c.enc.id for c in batch.eligible[:cap]]}
    return out


HELP = {
    Role.FRONT_DESK: [
        "Admit a patient: Front desk → New admission. Search by MRN or Aadhaar first; a "
        "returning patient within 30 days is flagged as a readmission automatically.",
        "Ward and bed are allocated automatically from department occupancy.",
        "Open a patient to update phone, preferred language, discharge disposition, "
        "routing (doctor/coordinator) and to upload clinical reports.",
        "Front desk does not see risk scores or care plans."],
    Role.CLINICIAN: [
        "Doctor queue lists your admitted patients. Evaluate for discharge runs the risk "
        "model and drafts a care plan.",
        "Approve, modify or reject the plan; mark readiness (fit, postponed, not fit).",
        "Escalations from coordinators appear under Escalations; resolve them there.",
        "Risk bands are prototype thresholds; you make every clinical decision."],
    Role.COORDINATOR: [
        "Handovers lists discharges waiting for your checklist.",
        "Worklist shows activities by due date; overdue ones are flagged red.",
        "Record follow-up calls on the care page; escalate concerns to the doctor.",
        "Send WhatsApp follow-up reminders from the dashboard, or ask me: 'send follow-up "
        "reminders to my patients'. You confirm before anything is sent; only your own "
        "patients in your department are included.",
        "You carry out doctor-approved plans; no clinical approvals."],
    Role.ADMIN: [
        "Users and roles: create staff, reset passwords, set departments.",
        "AI Governance: switch AI features on/off per role, upload guidelines, tune risk "
        "band thresholds.", "Audit history is hash-chained and verifiable.",
        "Time Machine (demo) moves the clock to test overdue work and 30-day outcomes."],
    Role.LEADER: [
        "Leadership overview: readmission trends, risk mix, follow-up completion.",
        "Model performance: offline UCI test metrics and the calibration curve.",
        "Leadership sees aggregates, not individual patient records."],
}


def app_help(ctx: Ctx, _: NoArgs) -> dict:
    return {"role": ctx.user.role.value, "how_to": HELP[ctx.user.role],
            "assistant_can": [TOOLS[k].title for k in tools_for(ctx.user)]}


# ------------------------------------------------------------------ registry
@dataclass
class Tool:
    fn: object
    args: type[BaseModel]
    roles: set
    title: str
    hint: str


TOOLS: dict[str, Tool] = {
    "census": Tool(census, NoArgs, {F, C, CO, A, L}, "Patient census and counts",
                   "how many patients are admitted/discharged, by department, readmissions, "
                   "pending reviews, risk mix"),
    "bed_occupancy": Tool(bed_occupancy, NoArgs, {F, C, CO, A, L}, "Bed occupancy",
                          "occupied/free beds per department, next free bed"),
    "patient_lookup": Tool(patient_lookup, PatientArgs, {F, C, CO}, "Look up a patient",
                           "status, ward/bed, doctor, discharge progress of one patient "
                           "(args: patient token)"),
    "risk_explanation": Tool(risk_explanation, PatientArgs, {C, CO}, "Explain a risk score",
                             "ML readmission risk and the drivers behind it for one patient "
                             "(args: patient token)"),
    "high_risk_patients": Tool(high_risk_patients, ListArgs, {C, CO}, "Highest-risk patients",
                               "patients ranked by ML readmission risk (args: limit 1-10, "
                               "status admitted|discharged)"),
    "pending_reviews": Tool(pending_reviews, NoArgs, {C}, "My pending reviews",
                            "patients waiting for my evaluation or plan review"),
    "my_activities": Tool(my_activities, NoArgs, {CO}, "My overdue and due activities",
                          "coordinator follow-up activities overdue or due in 48 hours"),
    "prepare_follow_up_reminders": Tool(
        prepare_follow_up_reminders, ReminderArgs, {CO}, "Prepare WhatsApp follow-up reminders",
        "prepare (never send) WhatsApp follow-up reminders for my discharged patients; the "
        "coordinator confirms before anything is sent (args: band HIGH|MEDIUM|LOW, optional)"),
    "open_escalations": Tool(open_escalations, NoArgs, {C, CO, A, L}, "Open escalations",
                             "open escalations by severity"),
    "model_performance": Tool(model_performance, NoArgs, {C, CO, A, L}, "Model performance",
                              "ML model accuracy: ROC-AUC, precision/recall, lift, thresholds"),
    "guideline_search": Tool(guideline_search, SearchArgs, {C, CO}, "Search guidelines",
                             "passages from the hospital guideline library (args: query)"),
    "app_help": Tool(app_help, NoArgs, {F, C, CO, A, L}, "How to use CareGuard",
                     "how to do something in the app for my role"),
}


def tools_for(user: User) -> list[str]:
    return [k for k, t in TOOLS.items() if user.role in t.roles]


class ToolError(Exception):
    pass


def run(ctx: Ctx, name: str, args: dict | None) -> dict:
    tool = TOOLS.get(name)
    if tool is None or ctx.user.role not in tool.roles:
        raise ToolError("not_allowed")
    try:
        parsed = tool.args.model_validate(args or {})
    except ValidationError:
        raise ToolError("bad_arguments") from None
    return tool.fn(ctx, parsed)


def all_patient_names(ctx: Ctx) -> list[str]:
    """Every patient name, used only to mask names the user may not see."""
    return list(ctx.ro.scalars(select(Patient.full_name).limit(20000)))


def candidates(ctx: Ctx) -> list[tuple]:
    """In-scope patients (latest stay each) for resolving names/MRNs in questions."""
    if ctx.user.role not in (F, C, CO):
        return []
    q = _scoped(ctx, select(Encounter).join(Patient, Patient.id == Encounter.patient_id)
                .order_by(Encounter.admitted_at.desc()).limit(3000))
    seen, out = set(), []
    for e in ctx.ro.scalars(q):
        if e.patient_id in seen:
            continue
        seen.add(e.patient_id)
        out.append((e, e.patient.full_name, e.patient.mrn, e.encounter_code))
    return out
