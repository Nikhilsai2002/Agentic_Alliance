"""Clinical workflow rules (F04, U09, PRD modules 6-11).

Invariants enforced here (tested):
- Discharge readiness and risk score are separate; a score never changes readiness.
- Only a FIT_FOR_DISCHARGE patient can be discharged, and only a discharged patient with
  an approved plan gets coordinator activities. NOT_FIT / POSTPONED never create tasks.
- Reject needs a reason; NOT_FIT / POSTPONED need a reason; FIT with open mandatory
  checklist items needs a typed reason.
- Overdue is derived from due date and status; it is never stored as completed.
"""
from __future__ import annotations

import datetime as dt

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import clock
from app.models import (
    CarePlan,
    ClinicalReview,
    Encounter,
    EncounterStatus,
    Escalation,
    EscalationStatus,
    FollowUpRecord,
    Intervention,
    InterventionStatus,
    ItemStatus,
    Notification,
    Outcome,
    OutcomeStatus,
    Readiness,
    ReadinessItem,
    ReviewStatus,
    RiskPrediction,
    Role,
    TriageColour,
    User,
)
from app.services import audit_chain, recommend, scoring

IS = InterventionStatus
ACTIVE_STATUSES = {IS.APPROVED, IS.ASSIGNED, IS.IN_PROGRESS}
TERMINAL_STATUSES = {IS.COMPLETED, IS.CANCELLED, IS.REJECTED}
REJECT_REASONS = {"already_arranged", "patient_declined", "clinical_judgement", "data_wrong",
                  "other"}

# Coordinator transitions (PRD: Assigned -> In progress -> Completed; terminal Cancelled)
COORDINATOR_TRANSITIONS = {
    # Before discharge the coordinator sets up each approved activity: schedule it, mark an
    # in-hospital item (e.g. medication reconciliation) done, or cancel it with a reason.
    IS.APPROVED: {IS.ASSIGNED, IS.CANCELLED, IS.COMPLETED},
    IS.ASSIGNED: {IS.IN_PROGRESS, IS.COMPLETED, IS.CANCELLED},
    IS.IN_PROGRESS: {IS.COMPLETED, IS.CANCELLED},
    IS.ESCALATED: {IS.IN_PROGRESS, IS.COMPLETED},
}

READINESS_ITEMS = [
    ("med_reconciliation", "Medication reconciliation reviewed", "clinician"),
    ("follow_up_booked", "Follow-up appointment booked within 7 days", "coordinator"),
    ("transport", "Transport home arranged", "coordinator"),
    ("caregiver", "Caregiver identified (name and phone)", "coordinator"),
    ("teach_back", "Teach-back completed", "coordinator"),
    ("pending_results", "Pending test results reviewed", "clinician"),
    ("messaging_consent", "Messaging consent recorded", "coordinator"),
    ("emergency_instructions", "Emergency instructions given in preferred language",
     "coordinator"),
]
READINESS_LABELS = {k: label for k, label, _ in READINESS_ITEMS}
READINESS_OWNERS = {k: owner for k, _, owner in READINESS_ITEMS}
OWNER_LABEL = {"clinician": "doctor", "coordinator": "care coordinator"}


def bad_request(code: str, message: str, status: int = 422) -> HTTPException:
    return HTTPException(status, {"code": code, "message": message})


def is_overdue(iv: Intervention, now: dt.datetime | None = None) -> bool:
    now = now or clock.now()
    return bool(iv.due_at and iv.status in ACTIVE_STATUSES and iv.due_at < now)


def display_status(iv: Intervention, now: dt.datetime | None = None) -> str:
    return "OVERDUE" if is_overdue(iv, now) else iv.status.value


def is_evaluated(enc: Encounter | None) -> bool:
    """Risk (score, band, drivers) exists for the rest of the app only once the doctor has
    selected "Evaluate for discharge": admission work-up and tests come first."""
    return bool(enc and enc.evaluated_at)


def latest_prediction(db: Session, enc_id: int) -> RiskPrediction | None:
    """The risk shown anywhere in the app: None until the doctor has evaluated the stay."""
    if not is_evaluated(db.get(Encounter, enc_id)):
        return None
    return db.scalar(select(RiskPrediction).where(
        RiskPrediction.encounter_id == enc_id, RiskPrediction.is_latest.is_(True)))


def current_plan(db: Session, enc_id: int) -> CarePlan | None:
    return db.scalar(select(CarePlan).where(
        CarePlan.encounter_id == enc_id, CarePlan.is_current.is_(True)))


# The patient-facing close-out steps always end the plan, in this order: education on warning
# signs and medicines second to last, appointment confirmation last.
CLOSING_STEPS = ("patient_education", "appointment_confirmation")


def plan_interventions(db: Session, plan_id: int) -> list[Intervention]:
    ivs = db.scalars(select(Intervention).where(Intervention.plan_id == plan_id)
                     .order_by(Intervention.id))
    return sorted(ivs, key=lambda iv: (CLOSING_STEPS.index(iv.intervention_type) + 1
                                       if iv.intervention_type in CLOSING_STEPS else 0))


def _snapshot(ivs: list[Intervention]) -> list[dict]:
    return [{"id": i.id, "intervention_type": i.intervention_type, "description": i.description,
             "due_offset_days": i.due_offset_days, "status": i.status.value}
            for i in ivs if i.status not in (IS.CANCELLED,)]


# ------------------------------------------------------------------ readiness checklist (U09)
def ensure_readiness_items(db: Session, enc: Encounter) -> list[ReadinessItem]:
    existing = {r.item_key: r for r in db.scalars(
        select(ReadinessItem).where(ReadinessItem.encounter_id == enc.id))}
    for key, _label, owner in READINESS_ITEMS:
        if key not in existing:
            existing[key] = ReadinessItem(encounter_id=enc.id, item_key=key, owner_role=owner)
            db.add(existing[key])
    db.flush()
    order = [k for k, _, _ in READINESS_ITEMS]
    return sorted(existing.values(), key=lambda r: order.index(r.item_key)
                  if r.item_key in order else 99)


def open_mandatory_items(db: Session, enc: Encounter,
                         owner: str | None = None) -> list[ReadinessItem]:
    return [r for r in ensure_readiness_items(db, enc)
            if r.mandatory and r.status not in (ItemStatus.DONE, ItemStatus.NA)
            and (owner is None or r.owner_role == owner)]


def handover_pending(db: Session, enc: Encounter) -> bool:
    """Doctor approved discharge; the coordinator's checklist + confirmation is outstanding."""
    if enc.status != EncounterStatus.ADMITTED or enc.readiness != Readiness.FIT_FOR_DISCHARGE:
        return False
    plan = current_plan(db, enc.id)
    return bool(plan and plan.status in (ReviewStatus.APPROVED, ReviewStatus.MODIFIED))


def set_readiness_item(db: Session, enc: Encounter, key: str, status: ItemStatus,
                       note: str | None, user: User) -> ReadinessItem:
    """Each item is completed only by its owner: the doctor's items before approving
    discharge, the coordinator's items after the doctor hands the patient over."""
    if key not in READINESS_LABELS:
        raise bad_request("unknown_item", "Unknown checklist item", 404)
    owner = READINESS_OWNERS[key]
    if user.role.value != owner:
        raise bad_request("not_item_owner",
                          f"Only the {OWNER_LABEL[owner]} completes "
                          f"\"{READINESS_LABELS[key]}\"", 403)
    if enc.status != EncounterStatus.ADMITTED:
        raise bad_request("already_discharged", "The checklist closes at discharge", 409)
    pending = handover_pending(db, enc)
    if owner == "clinician" and pending:
        raise bad_request("locked", "Your checklist items were locked when you approved "
                                    "discharge", 409)
    if owner == "coordinator" and not pending:
        raise bad_request("awaiting_doctor", "Coordinator items open after the doctor "
                                             "approves discharge", 409)
    item = next(r for r in ensure_readiness_items(db, enc) if r.item_key == key)
    item.status = status
    item.note = note
    item.done_by = user.id if status == ItemStatus.DONE else None
    item.done_at = clock.now() if status == ItemStatus.DONE else None
    audit_chain.record(db, user, "readiness_item.update", "encounter", enc.id,
                       {"item": key, "status": status.value, "note": note})
    return item


# ------------------------------------------------------------------ discharge readiness
def set_readiness(db: Session, enc: Encounter, readiness: Readiness, reason: str | None,
                  user: User) -> Encounter:
    if enc.status != EncounterStatus.ADMITTED:
        raise bad_request("already_discharged", "Readiness can only change before discharge")
    reason = (reason or "").strip() or None
    if readiness in (Readiness.NOT_FIT_FOR_DISCHARGE, Readiness.DISCHARGE_POSTPONED) and not reason:
        raise bad_request("reason_required", "A reason is required for this readiness state")
    # The doctor answers for the doctor's items; coordinator items are checked at handover
    open_items = (open_mandatory_items(db, enc, "clinician")
                  if readiness == Readiness.FIT_FOR_DISCHARGE else [])
    if open_items and not reason:
        names = ", ".join(READINESS_LABELS[i.item_key] for i in open_items)
        raise bad_request("open_checklist_items",
                          f"{len(open_items)} of your checklist items are open ({names}). "
                          "Type a reason to mark fit anyway.")
    before = enc.readiness.value
    enc.readiness = readiness
    enc.readiness_reason = reason
    audit_chain.record(db, user, "encounter.readiness", "encounter", enc.id, {
        "before": before, "after": readiness.value, "reason": reason,
        "open_items": [i.item_key for i in open_items]})
    return enc


# ------------------------------------------------------------------ plans
def generate_plan(db: Session, enc: Encounter, user: User | None) -> CarePlan:
    if enc.status != EncounterStatus.ADMITTED:
        raise bad_request("already_discharged", "Plans are generated before discharge")
    pred = latest_prediction(db, enc.id) or scoring.score_encounter(db, enc)
    old = current_plan(db, enc.id)
    version = 1
    if old:
        old.is_current = False
        version = old.version + 1
        for iv in plan_interventions(db, old.id):
            if iv.status not in TERMINAL_STATUSES:
                iv.status = IS.CANCELLED
                iv.updated_at = clock.now()
    plan = CarePlan(encounter_id=enc.id, prediction_id=pred.id, version=version, actions_json=[],
                    status=ReviewStatus.PENDING, is_current=True,
                    created_by=user.id if user else None)
    db.add(plan)
    db.flush()
    ivs = [Intervention(plan_id=plan.id, encounter_id=enc.id, status=IS.AWAITING_APPROVAL, **a)
           for a in recommend.recommend(pred)]
    db.add_all(ivs)
    db.flush()
    plan.actions_json = _snapshot(ivs)
    audit_chain.record(db, user, "plan.generate", "care_plan", plan.id, {
        "encounter_id": enc.id, "version": version, "band": pred.band,
        "actions": [a["intervention_type"] for a in plan.actions_json]})
    return plan


def _review(db, plan, user, status, reason_code=None, comment=None) -> ClinicalReview:
    rv = ClinicalReview(encounter_id=plan.encounter_id, plan_id=plan.id, status=status,
                        reason_code=reason_code, comment=comment, reviewer_id=user.id,
                        decided_at=clock.now())
    db.add(rv)
    return rv


def _require_pending(plan: CarePlan):
    if not plan.is_current:
        raise bad_request("stale_plan", "This plan has been replaced by a newer version", 409)
    if plan.status != ReviewStatus.PENDING:
        raise bad_request("already_reviewed", f"Plan already {plan.status.value.lower()}", 409)


def approve_plan(db: Session, plan: CarePlan, user: User, comment: str | None) -> CarePlan:
    _require_pending(plan)
    plan.status = ReviewStatus.APPROVED
    plan.clinician_id, plan.clinician_comments, plan.approved_at = user.id, comment, clock.now()
    for iv in plan_interventions(db, plan.id):
        if iv.status == IS.AWAITING_APPROVAL:
            iv.status = IS.APPROVED
            iv.updated_at = clock.now()
    _review(db, plan, user, ReviewStatus.APPROVED, comment=comment)
    audit_chain.record(db, user, "plan.approve", "care_plan", plan.id,
                       {"encounter_id": plan.encounter_id, "comment": comment})
    ensure_guide(db, plan)
    activate_if_ready(db, db.get(Encounter, plan.encounter_id), user)
    return plan


def ensure_guide(db: Session, plan: CarePlan) -> bool:
    """Every approved plan carries plain-language discharge instructions for the patient:
    when none was drafted (AI off, or a plan approved outside Evaluate), the standard
    template is used. Returns True when a guide was added."""
    if plan.guide_text:
        return False
    from app.services.evaluation import fallback_guide  # local: evaluation imports workflow
    ivs = [iv for iv in plan_interventions(db, plan.id)
           if iv.status not in (IS.CANCELLED, IS.REJECTED)]
    plan.guide_text = fallback_guide(db.get(Encounter, plan.encounter_id), ivs)
    plan.guide_language, plan.guide_ai_drafted = "en", False
    return True


def reject_plan(db: Session, plan: CarePlan, user: User, reason_code: str,
                comment: str | None) -> CarePlan:
    _require_pending(plan)
    if reason_code not in REJECT_REASONS:
        raise bad_request("reason_required", "Choose a reason for rejecting the plan")
    if reason_code == "other" and not (comment or "").strip():
        raise bad_request("comment_required", "Add a comment when the reason is 'other'")
    plan.status = ReviewStatus.REJECTED
    plan.clinician_id, plan.clinician_comments = user.id, comment
    for iv in plan_interventions(db, plan.id):
        if iv.status == IS.AWAITING_APPROVAL:
            iv.status = IS.REJECTED
            iv.updated_at = clock.now()
    _review(db, plan, user, ReviewStatus.REJECTED, reason_code, comment)
    audit_chain.record(db, user, "plan.reject", "care_plan", plan.id, {
        "encounter_id": plan.encounter_id, "reason": reason_code, "comment": comment})
    return plan


def modify_plan(db: Session, plan: CarePlan, user: User, actions: list[dict],
                comment: str | None) -> CarePlan:
    """Clinician edits and approves in one decision. Records a diff (U11)."""
    _require_pending(plan)
    if not actions:
        raise bad_request("empty_plan", "A modified plan needs at least one action")
    ivs = {iv.id: iv for iv in plan_interventions(db, plan.id)}
    before = _snapshot(list(ivs.values()))
    keep_ids = set()
    for a in actions:
        iid = a.get("id")
        if iid and iid in ivs:
            iv = ivs[iid]
            iv.description = a.get("description", iv.description).strip()[:300]
            iv.due_offset_days = int(a.get("due_offset_days", iv.due_offset_days))
            keep_ids.add(iid)
        else:
            iv = Intervention(plan_id=plan.id, encounter_id=plan.encounter_id,
                              intervention_type=a.get("intervention_type") or "custom",
                              description=(a.get("description") or "").strip()[:300],
                              due_offset_days=int(a.get("due_offset_days", 3)),
                              rationale="Added by clinician", status=IS.AWAITING_APPROVAL)
            if not iv.description:
                raise bad_request("description_required", "Each action needs a description")
            db.add(iv)
            db.flush()
            ivs[iv.id] = iv
            keep_ids.add(iv.id)
    for iid, iv in ivs.items():
        iv.status = IS.APPROVED if iid in keep_ids else IS.CANCELLED
        iv.updated_at = clock.now()
    after = _snapshot([ivs[i] for i in sorted(keep_ids)])
    plan.status = ReviewStatus.MODIFIED
    plan.actions_json = after
    plan.clinician_id, plan.clinician_comments, plan.approved_at = user.id, comment, clock.now()
    _review(db, plan, user, ReviewStatus.MODIFIED, comment=comment)
    ensure_guide(db, plan)
    diff = plan_diff(before, after)
    audit_chain.record(db, user, "plan.modify", "care_plan", plan.id,
                       {"encounter_id": plan.encounter_id, "diff": diff, "comment": comment})
    activate_if_ready(db, db.get(Encounter, plan.encounter_id), user)
    return plan


def plan_diff(before: list[dict], after: list[dict]) -> dict:
    b = {x["id"]: x for x in before}
    a = {x["id"]: x for x in after}
    changed = []
    for i in set(b) & set(a):
        fields = {k: [b[i][k], a[i][k]] for k in ("description", "due_offset_days")
                  if b[i][k] != a[i][k]}
        if fields:
            changed.append({"id": i, "changes": fields})
    return {"added": [a[i] for i in set(a) - set(b)], "removed": [b[i] for i in set(b) - set(a)],
            "changed": changed}


# ------------------------------------------------------------------ discharge + activation
def discharge(db: Session, enc: Encounter, user: User) -> Encounter:
    if enc.status != EncounterStatus.ADMITTED:
        raise bad_request("already_discharged", "Encounter already discharged", 409)
    if enc.readiness != Readiness.FIT_FOR_DISCHARGE:
        raise bad_request("not_fit", "Only a patient marked fit for discharge can be discharged")
    plan = current_plan(db, enc.id)
    if not plan or plan.status not in (ReviewStatus.APPROVED, ReviewStatus.MODIFIED):
        raise bad_request("plan_not_approved",
                          "Approve the care plan first (Discharge review → Approve discharge)")
    enc.status = EncounterStatus.DISCHARGED
    enc.discharged_at = clock.now()
    # Record the stay's derived inputs (length of stay, diagnoses) now that they are final
    from app.services import scoring  # noqa: PLC0415 - scoring imports this module's peers
    for k, v in scoring.derived_inputs(db, enc).items():
        setattr(enc, k, v)
    if not db.scalar(select(Outcome).where(Outcome.encounter_id == enc.id)):
        db.add(Outcome(encounter_id=enc.id, status=OutcomeStatus.UNKNOWN,
                       is_simulated=enc.is_synthetic))
    audit_chain.record(db, user, "encounter.discharge", "encounter", enc.id, {})
    activate_if_ready(db, enc, user)
    return enc


def pick_coordinator(db: Session, enc: Encounter) -> User | None:
    """Front Desk's chosen coordinator first; else one in the department; else any."""
    if enc.assigned_coordinator_id:
        chosen = db.get(User, enc.assigned_coordinator_id)
        if chosen and chosen.is_active:
            return chosen
    q = select(User).where(User.role == Role.COORDINATOR, User.is_active.is_(True))
    return (db.scalar(q.where(User.department_id == enc.department_id).order_by(User.id))
            or db.scalar(q.where(User.department_id.is_(None)).order_by(User.id)))


def activate_if_ready(db: Session, enc: Encounter, user: User | None) -> int:
    """Create coordinator work only for discharged, fit patients with an approved plan."""
    if enc.status != EncounterStatus.DISCHARGED or enc.readiness != Readiness.FIT_FOR_DISCHARGE:
        return 0
    plan = current_plan(db, enc.id)
    if not plan or plan.status not in (ReviewStatus.APPROVED, ReviewStatus.MODIFIED):
        return 0
    coord = pick_coordinator(db, enc)
    n = 0
    for iv in plan_interventions(db, plan.id):
        if iv.status == IS.APPROVED:
            iv.status = IS.ASSIGNED
            iv.assigned_coordinator_id = coord.id if coord else None
            # At least one day: a "day 0" item must not be overdue the moment of discharge
            iv.due_at = enc.discharged_at + dt.timedelta(days=max(iv.due_offset_days, 1))
            iv.updated_at = clock.now()
            n += 1
    if n:
        audit_chain.record(db, user, "plan.activate", "encounter", enc.id,
                           {"activated": n, "coordinator_id": coord.id if coord else None})
    return n


# ------------------------------------------------------------------ doctor decisions
def _same_actions(suggested: list[dict] | None, final: list[dict]) -> bool:
    if suggested is None:
        return True
    def norm(xs):  # new actions have no id yet
        return sorted((x.get("id") or 0, x["description"].strip(), int(x["due_offset_days"]))
                      for x in xs)
    return norm(suggested) == norm(final)


def approve_discharge(db: Session, enc: Encounter, user: User, actions: list[dict],
                      guide_text: str | None, comment: str | None,
                      readiness_reason: str | None) -> CarePlan:
    """Doctor's decision: lock the plan, mark fit and hand over to the care coordinator,
    who completes their checklist items and confirms the discharge."""
    if enc.status != EncounterStatus.ADMITTED:
        raise bad_request("not_admitted", "This patient has already been discharged", 409)
    plan = current_plan(db, enc.id)
    if not plan or not enc.evaluated_at:
        raise bad_request("not_evaluated", "Evaluate the patient for discharge first")
    _require_pending(plan)
    if not actions:
        raise bad_request("empty_plan", "Keep at least one follow-up action")
    if guide_text is not None:
        if not guide_text.strip():
            raise bad_request("guide_required", "The discharge guide cannot be empty")
        plan.guide_text = guide_text.strip()[:6000]
    final = [{"id": a.get("id"), "description": a["description"],
              "due_offset_days": int(a.get("due_offset_days", 3))} for a in actions]
    unchanged = _same_actions(plan.suggested_actions_json, final)
    plan.approved_with_changes = not unchanged
    if unchanged:
        approve_plan(db, plan, user, comment)
    else:
        modify_plan(db, plan, user, actions, comment)
    set_readiness(db, enc, Readiness.FIT_FOR_DISCHARGE, readiness_reason, user)
    hand_over(db, enc, user)
    return plan


def hand_over(db: Session, enc: Encounter, user: User) -> User | None:
    """Notify the coordinator that the doctor approved discharge (checklist is theirs now)."""
    coord = pick_coordinator(db, enc)
    if coord and not enc.assigned_coordinator_id:
        enc.assigned_coordinator_id = coord.id
        enc.coordinator_assigned_at = clock.now()
    open_items = open_mandatory_items(db, enc, "coordinator")
    title = (f"Discharge approved by {user.full_name}: complete the discharge checklist "
             f"({len(open_items)} items) for {enc.patient.full_name} ({enc.encounter_code})")
    if coord:
        db.add(Notification(user_id=coord.id, kind="discharge_handover", title=title,
                            ref=f"handover:{enc.id}"))
    else:
        db.add(Notification(role=Role.COORDINATOR.value, department_id=enc.department_id,
                            kind="discharge_handover", title=title, ref=f"handover:{enc.id}"))
    audit_chain.record(db, user, "discharge.handover", "encounter", enc.id, {
        "coordinator_id": coord.id if coord else None,
        "open_coordinator_items": [i.item_key for i in open_items]})
    return coord


def activities_to_set_up(db: Session, enc: Encounter) -> list[Intervention]:
    """Approved care activities the coordinator has not yet scheduled, completed or
    cancelled. Every one must be set up before the patient can be discharged."""
    plan = current_plan(db, enc.id)
    if not plan:
        return []
    return [iv for iv in plan_interventions(db, plan.id)
            if iv.status in ACTIVE_STATUSES and iv.scheduled_for is None]


def confirm_discharge(db: Session, enc: Encounter, user: User, reason: str | None) -> Encounter:
    """Coordinator: after setting up every care activity and their checklist items,
    discharge and start the follow-up plan."""
    if enc.status != EncounterStatus.ADMITTED:
        raise bad_request("already_discharged", "Encounter already discharged", 409)
    if not handover_pending(db, enc):
        raise bad_request("awaiting_doctor",
                          "The doctor has not approved discharge for this patient")
    pending = activities_to_set_up(db, enc)
    if pending:
        names = ", ".join(iv.description for iv in pending)
        raise bad_request("activities_not_set_up",
                          f"Set up every care activity before discharge: schedule it, mark it "
                          f"done or cancel it with a reason. Still to set up: {names}")
    reason = (reason or "").strip() or None
    open_items = open_mandatory_items(db, enc, "coordinator")
    if open_items and not reason:
        names = ", ".join(READINESS_LABELS[i.item_key] for i in open_items)
        raise bad_request("open_checklist_items",
                          f"{len(open_items)} of your checklist items are open ({names}). "
                          "Type a reason to discharge anyway.")
    audit_chain.record(db, user, "discharge.confirm", "encounter", enc.id, {
        "open_items": [i.item_key for i in open_items], "reason": reason})
    discharge(db, enc, user)
    if enc.attending_clinician_id:
        db.add(Notification(user_id=enc.attending_clinician_id, kind="discharged",
                            ref=f"encounter:{enc.id}",
                            title=f"{enc.patient.full_name} ({enc.encounter_code}) discharged by "
                                  f"{user.full_name}; follow-up plan started"))
    return enc


def hold_discharge(db: Session, enc: Encounter, user: User, readiness: Readiness,
                   reason: str) -> Encounter:
    if readiness not in (Readiness.DISCHARGE_POSTPONED, Readiness.NOT_FIT_FOR_DISCHARGE):
        raise bad_request("bad_hold", "Hold as 'Discharge postponed' or 'Not fit for discharge'")
    return set_readiness(db, enc, readiness, reason, user)


def schedule_intervention(db: Session, iv: Intervention, when: dt.datetime, user: User,
                          comment: str | None) -> Intervention:
    """Pending -> Scheduled (a call/visit booked for a time). Before discharge (handover) the
    booked time becomes the activity's due time and the coordinator owns it."""
    if iv.status not in (IS.APPROVED, IS.ASSIGNED, IS.IN_PROGRESS, IS.ESCALATED):
        raise bad_request("invalid_transition", "Only pending activities can be scheduled", 409)
    enc = db.get(Encounter, iv.encounter_id)
    if enc.status == EncounterStatus.ADMITTED:
        if not handover_pending(db, enc):
            raise bad_request("awaiting_doctor",
                              "Activities are set up after the doctor approves discharge", 409)
        if when <= clock.now():
            raise bad_request("past_time", "Choose a date and time in the future")
        iv.due_at = when
        if not iv.assigned_coordinator_id:
            coord = user if user.role == Role.COORDINATOR else pick_coordinator(db, enc)
            iv.assigned_coordinator_id = coord.id if coord else None
    iv.status, iv.scheduled_for, iv.updated_at = IS.IN_PROGRESS, when, clock.now()
    if comment:
        iv.coordinator_comments = comment
    sync_checklist(db, iv, user)
    audit_chain.record(db, user, "intervention.schedule", "intervention", iv.id, {
        "encounter_id": iv.encounter_id, "scheduled_for": when.isoformat()})
    return iv


# Care activities that answer a discharge-checklist item: recorded once, ticked in both.
# Booking the follow-up appointment ticks "follow-up booked"; completing patient education
# in hospital ticks "teach-back".
CHECKLIST_FROM_ACTIVITY = {
    "appointment_confirmation": ("follow_up_booked", {IS.IN_PROGRESS, IS.COMPLETED}),
    "patient_education": ("teach_back", {IS.COMPLETED}),
}


def sync_checklist(db: Session, iv: Intervention, user: User) -> None:
    link = CHECKLIST_FROM_ACTIVITY.get(iv.intervention_type)
    if not link or iv.status not in link[1]:
        return
    enc = db.get(Encounter, iv.encounter_id)
    if enc.status != EncounterStatus.ADMITTED or not handover_pending(db, enc):
        return
    item = next((r for r in ensure_readiness_items(db, enc) if r.item_key == link[0]), None)
    if not item or item.status in (ItemStatus.DONE, ItemStatus.NA):
        return
    item.status, item.done_by, item.done_at = ItemStatus.DONE, user.id, clock.now()
    when = (f" ({iv.scheduled_for:%d %b %Y %H:%M})"
            if iv.scheduled_for and iv.status == IS.IN_PROGRESS else "")
    item.note = f"From care activity: {iv.description}{when}"
    audit_chain.record(db, user, "readiness_item.update", "encounter", enc.id,
                       {"item": link[0], "status": "DONE", "from_activity": iv.id})


# ------------------------------------------------------------------ coordinator actions
def change_intervention_status(db: Session, iv: Intervention, new: IS, user: User,
                               comment: str | None) -> Intervention:
    allowed = COORDINATOR_TRANSITIONS.get(iv.status, set())
    if new not in allowed:
        raise bad_request("invalid_transition",
                          f"Cannot move from {iv.status.value} to {new.value}", 409)
    if new == IS.CANCELLED and not (comment or "").strip():
        raise bad_request("comment_required", "Add a reason when cancelling an activity")
    before = iv.status.value
    iv.status = new
    iv.updated_at = clock.now()
    if comment:
        iv.coordinator_comments = comment
    if new == IS.COMPLETED:
        iv.completed_at = clock.now()
    if before == IS.APPROVED.value and not iv.assigned_coordinator_id and \
            user.role == Role.COORDINATOR:
        iv.assigned_coordinator_id = user.id  # set up during the discharge handover
    sync_checklist(db, iv, user)
    audit_chain.record(db, user, "intervention.status", "intervention", iv.id, {
        "encounter_id": iv.encounter_id, "before": before, "after": new.value,
        "comment": comment})
    return iv


def notify_clinicians(db: Session, enc: Encounter, kind: str, title: str, ref: str) -> None:
    db.add(Notification(role=Role.CLINICIAN.value, department_id=enc.department_id, kind=kind,
                        title=title, ref=ref))


def raise_escalation(db: Session, enc: Encounter, user: User | None, concern: str,
                     severity: TriageColour, source: str = "coordinator",
                     source_ref: str | None = None) -> Escalation:
    if not concern.strip():
        raise bad_request("concern_required", "Describe the reported concern")
    sla = 10 if severity == TriageColour.RED else 120
    esc = Escalation(encounter_id=enc.id, source=source, source_ref=source_ref,
                     severity=severity, status=EscalationStatus.OPEN, sla_ack_minutes=sla,
                     reported_concern=concern.strip(), raised_by=user.id if user else None)
    db.add(esc)
    db.flush()
    notify_clinicians(db, enc, "escalation", f"{severity.value} escalation: {concern[:80]}",
                      f"escalation:{esc.id}")
    audit_chain.record(db, user, "escalation.raise", "escalation", esc.id, {
        "encounter_id": enc.id, "severity": severity.value, "concern": concern})
    return esc


def record_follow_up(db: Session, enc: Encounter, user: User, data: dict) -> FollowUpRecord:
    if enc.status != EncounterStatus.DISCHARGED:
        raise bad_request("not_discharged", "Follow-ups are recorded after discharge")
    iv = None
    if data.get("intervention_id"):
        iv = db.get(Intervention, data["intervention_id"])
        if not iv or iv.encounter_id != enc.id:
            raise bad_request("bad_intervention", "Activity does not belong to this patient")
    prior = db.scalars(select(FollowUpRecord).where(FollowUpRecord.encounter_id == enc.id)).all()
    rec = FollowUpRecord(
        encounter_id=enc.id, intervention_id=iv.id if iv else None,
        call_at=data.get("call_at") or clock.now(), attempt_number=len(prior) + 1,
        contact_successful=bool(data.get("contact_successful")),
        patient_feedback=data.get("patient_feedback"), symptoms=data.get("symptoms") or [],
        next_action=data.get("next_action"), next_follow_up_at=data.get("next_follow_up_at"),
        outcome="contacted" if data.get("contact_successful") else "no_contact",
        note=data.get("comments"), user_id=user.id,
    )
    db.add(rec)
    db.flush()
    if data.get("escalate"):
        esc = raise_escalation(
            db, enc, user, data.get("concern") or data.get("patient_feedback") or "",
            TriageColour(data.get("severity") or "AMBER"), "coordinator", f"followup:{rec.id}")
        rec.escalation_id = esc.id
        if iv and iv.status in ACTIVE_STATUSES:
            iv.status = IS.ESCALATED
            iv.updated_at = clock.now()
    elif iv and data.get("complete_activity") and rec.contact_successful:
        change_intervention_status(db, iv, IS.COMPLETED, user, data.get("comments"))
    elif iv and iv.status == IS.ASSIGNED:
        change_intervention_status(db, iv, IS.IN_PROGRESS, user, None)
    if iv and not rec.contact_successful and not rec.escalation_id \
            and iv.status in ACTIVE_STATUSES:
        _retry_or_escalate(db, enc, iv, rec, user)
    audit_chain.record(db, user, "followup.record", "follow_up", rec.id, {
        "encounter_id": enc.id, "attempt": rec.attempt_number,
        "contact_successful": rec.contact_successful, "escalated": bool(rec.escalation_id)})
    return rec


MAX_CALL_ATTEMPTS = 3


def _retry_or_escalate(db: Session, enc: Encounter, iv: Intervention, rec: FollowUpRecord,
                       user: User) -> None:
    """The patient did not answer: book the next try (the time the coordinator chose, else
    tomorrow at the same hour). After MAX_CALL_ATTEMPTS unanswered calls for one activity,
    escalate to the doctor instead: a patient who cannot be reached is a risk."""
    missed = db.scalar(select(func.count(FollowUpRecord.id)).where(
        FollowUpRecord.intervention_id == iv.id,
        FollowUpRecord.contact_successful.is_(False))) or 0
    if missed >= MAX_CALL_ATTEMPTS:
        esc = raise_escalation(
            db, enc, user, f"Patient not reachable: {missed} unanswered calls for "
                           f"\"{iv.description}\"", TriageColour.AMBER, "coordinator",
            f"followup:{rec.id}")
        rec.escalation_id = esc.id
        rec.next_action = f"Escalated to the doctor after {missed} unanswered calls"
        iv.status, iv.updated_at = IS.ESCALATED, clock.now()
        return
    retry = rec.next_follow_up_at or clock.now() + dt.timedelta(days=1)
    iv.status, iv.scheduled_for, iv.due_at = IS.IN_PROGRESS, retry, retry
    iv.updated_at = clock.now()
    rec.next_follow_up_at = retry
    rec.next_action = rec.next_action or (
        f"Call again (attempt {missed + 1} of {MAX_CALL_ATTEMPTS})")


ESCALATION_DISPLAY = {
    EscalationStatus.OPEN: "Open", EscalationStatus.ACKNOWLEDGED: "Under review",
    EscalationStatus.ASSESSED: "Under review", EscalationStatus.RESOLVED: "Resolved",
    EscalationStatus.TIMED_OUT: "Open",
}
ASSESSMENT_CHOICES = {"advise_home_care", "change_medicine", "bring_forward_appointment",
                      "readmit", "recommend_emergency_department", "other"}
# What the coordinator does next for each doctor decision
ASSESSMENT_NEXT = {
    "advise_home_care": "Call the patient with the doctor's home-care advice",
    "change_medicine": "Tell the patient about the medicine change and check they understand",
    "bring_forward_appointment": "Re-book the follow-up appointment sooner",
    "readmit": "Call the patient, record their agreement, then readmit",
    "recommend_emergency_department": "Tell the patient to go to the emergency department now",
    "other": "Follow the doctor's note",
}


def acknowledge_escalation(db: Session, esc: Escalation, user: User) -> Escalation:
    if esc.status not in (EscalationStatus.OPEN, EscalationStatus.TIMED_OUT):
        raise bad_request("already_acknowledged", "Escalation already under review", 409)
    esc.status, esc.ack_at, esc.ack_by = EscalationStatus.ACKNOWLEDGED, clock.now(), user.id
    audit_chain.record(db, user, "escalation.acknowledge", "escalation", esc.id, {})
    return esc


def resolve_escalation(db: Session, esc: Escalation, user: User, assessment: str,
                       note: str | None) -> Escalation:
    if esc.status == EscalationStatus.RESOLVED:
        raise bad_request("already_resolved", "Escalation already resolved", 409)
    if assessment not in ASSESSMENT_CHOICES:
        raise bad_request("assessment_required", "Choose a clinical assessment")
    if assessment == "other" and not (note or "").strip():
        raise bad_request("comment_required", "Add a comment when the assessment is 'other'")
    if not esc.ack_at:
        esc.ack_at, esc.ack_by = clock.now(), user.id
    esc.status = EscalationStatus.RESOLVED
    esc.assessment_json = {"decision": assessment, "by": user.id}
    esc.resolution_note = note
    esc.resolved_at = clock.now()
    # The escalated activity returns to the coordinator's queue
    for iv in db.scalars(select(Intervention).where(
            Intervention.encounter_id == esc.encounter_id, Intervention.status == IS.ESCALATED)):
        iv.status = IS.IN_PROGRESS
        iv.updated_at = clock.now()
    audit_chain.record(db, user, "escalation.resolve", "escalation", esc.id,
                       {"assessment": assessment, "note": note})
    _notify_coordinator_of_decision(db, esc, assessment)
    return esc


def _notify_coordinator_of_decision(db: Session, esc: Escalation, assessment: str) -> None:
    enc = db.get(Encounter, esc.encounter_id)
    coord_id = enc.assigned_coordinator_id or db.scalar(
        select(Intervention.assigned_coordinator_id).where(
            Intervention.encounter_id == enc.id,
            Intervention.assigned_coordinator_id.is_not(None)).limit(1))
    title = (f"Doctor's decision for {enc.patient.full_name}: "
             f"{assessment.replace('_', ' ')}. {ASSESSMENT_NEXT[assessment]}")[:200]
    if coord_id:
        db.add(Notification(user_id=coord_id, kind="escalation_decision",
                            ref=f"encounter:{enc.id}", title=title))
    else:
        db.add(Notification(role=Role.COORDINATOR.value, department_id=enc.department_id,
                            kind="escalation_decision", ref=f"encounter:{enc.id}", title=title))


def readmit_recommendation(db: Session, enc: Encounter) -> Escalation | None:
    """The doctor's latest "readmit" decision on this stay's escalations."""
    for esc in db.scalars(select(Escalation).where(Escalation.encounter_id == enc.id)
                          .order_by(Escalation.id.desc())):
        if (esc.assessment_json or {}).get("decision") == "readmit":
            return esc
    return None


def record_readmit_consent(db: Session, enc: Encounter, user: User, agreed: bool,
                           note: str | None) -> Escalation:
    """Coordinator: the patient's answer to the doctor's readmission recommendation."""
    if enc.status != EncounterStatus.DISCHARGED:
        raise bad_request("not_discharged", "Only a discharged patient can be readmitted", 409)
    esc = readmit_recommendation(db, enc)
    if not esc:
        raise bad_request("no_recommendation",
                          "The doctor has not recommended readmission for this patient", 409)
    note = (note or "").strip() or None
    if not agreed and not note:
        raise bad_request("comment_required", "Note why the patient does not want to come in")
    esc.assessment_json = {**(esc.assessment_json or {}), "consent": {
        "agreed": agreed, "at": clock.now().isoformat(), "by": user.id, "note": note}}
    audit_chain.record(db, user, "readmission.consent", "encounter", enc.id,
                       {"escalation_id": esc.id, "agreed": agreed, "note": note})
    if not agreed:
        doctor = (esc.assessment_json or {}).get("by") or enc.attending_clinician_id
        if doctor:
            db.add(Notification(user_id=doctor, kind="readmission_declined",
                                ref=f"encounter:{enc.id}",
                                title=f"{enc.patient.full_name} declined readmission: "
                                      f"{note}"[:200]))
    return esc


CLOSURES = {"completed": "Follow-up completed", "lost_to_follow_up": "Lost to follow-up"}
FOLLOW_UP_DAYS = 30


def close_follow_up(db: Session, enc: Encounter, user: User, closure: str,
                    note: str | None) -> Encounter:
    """Coordinator closes the 30-day plan: "completed" once day 30 has passed (the 30-day
    outcome becomes NOT_READMITTED), "lost_to_follow_up" at any time with a note. Open
    activities are closed with the same note. A readmission closes the plan by itself."""
    if enc.status != EncounterStatus.DISCHARGED:
        raise bad_request("not_discharged", "Only a discharged patient's plan can be closed", 409)
    if enc.follow_up_closed_at:
        raise bad_request("already_closed", "This follow-up plan is already closed", 409)
    if db.scalar(select(Encounter.id).where(Encounter.readmission_of_id == enc.id)):
        raise bad_request("readmitted", "The patient was readmitted; the plan closed then", 409)
    if closure not in CLOSURES:
        raise bad_request("bad_closure", "Close as 'completed' or 'lost_to_follow_up'", 422)
    note = (note or "").strip() or None
    days = (clock.now() - enc.discharged_at).total_seconds() / 86400 if enc.discharged_at else 0
    if closure == "completed" and days < FOLLOW_UP_DAYS:
        raise bad_request("too_early", f"The follow-up runs until day {FOLLOW_UP_DAYS}: "
                                       f"this is day {int(days) + 1}", 409)
    if closure == "lost_to_follow_up" and not note:
        raise bad_request("comment_required", "Note the attempts made to reach the patient")
    if db.scalar(select(Escalation.id).where(Escalation.encounter_id == enc.id,
                                             Escalation.status != EscalationStatus.RESOLVED)):
        raise bad_request("open_escalation",
                          "Wait for the doctor to answer the open escalation first", 409)
    now = clock.now()
    text = CLOSURES[closure] + (f": {note}" if note else "")
    for iv in db.scalars(select(Intervention).where(
            Intervention.encounter_id == enc.id,
            Intervention.status.in_(ACTIVE_STATUSES | {IS.ESCALATED}))):
        iv.status, iv.updated_at = IS.CANCELLED, now
        iv.coordinator_comments = (f"{iv.coordinator_comments}\n" if iv.coordinator_comments
                                   else "") + text
    enc.follow_up_closed_at, enc.follow_up_closed_by = now, user.id
    enc.follow_up_closure, enc.follow_up_closure_note = closure, note
    if closure == "completed":
        record_outcome(db, enc, OutcomeStatus.NOT_READMITTED_30D, user)
    audit_chain.record(db, user, "followup.close", "encounter", enc.id,
                       {"closure": closure, "note": note})
    return enc


def record_outcome(db: Session, enc: Encounter, status: OutcomeStatus, user: User) -> Outcome:
    if enc.status != EncounterStatus.DISCHARGED:
        raise bad_request("not_discharged", "Outcomes are recorded after discharge")
    out = db.scalar(select(Outcome).where(Outcome.encounter_id == enc.id))
    if not out:
        out = Outcome(encounter_id=enc.id, is_simulated=enc.is_synthetic)
        db.add(out)
    before = out.status.value if out.status else None
    out.status = status
    verified = status != OutcomeStatus.UNKNOWN
    out.verified_by = user.id if verified else None
    out.verified_at = clock.now() if verified else None
    audit_chain.record(db, user, "outcome.record", "encounter", enc.id,
                       {"before": before, "after": status.value})
    return out
