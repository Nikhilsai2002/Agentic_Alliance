"""Seed a realistic synthetic demo (spec §7.7).

- Real held-out UCI rows across risk deciles, attached to synthetic names.
- Every score comes from the model at seed time; nothing is typed in.
- Every state is produced by the same workflow functions the app uses, with the clock
  moved back so discharge dates, overdue activities and 30-day outcomes are realistic.
- Verified outcomes for older discharges are the historical UCI labels ("simulated").

Run from backend/:  python -m app.demo_seed [--reset]
"""
from __future__ import annotations

import argparse
import datetime as dt
import math
import random

import pandas as pd
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.db import Base, SessionLocal, engine
from app.ml import paths
from app.ml.features import MEDICATION_COLUMNS, RAW_COLUMNS, department_for_diag
from app.models import (
    Appointment,
    Consent,
    Department,
    Encounter,
    InterventionStatus,
    ItemStatus,
    MessageEvent,
    MessageStatus,
    OutcomeStatus,
    Patient,
    Readiness,
    Role,
    ScheduledMessage,
    TriageColour,
    User,
)
from app.seed import seed_reference
from app.services import audit_chain, scoring, workflow

NAMES = [
    "Asha Verma", "Ramesh Kumar", "Lakshmi Iyer", "Mohammed Rafiq", "Sunita Patil",
    "Arjun Reddy", "Meena Joshi", "Prakash Nair", "Kavita Sharma", "Imran Sheikh",
    "Geeta Menon", "Vijay Singh", "Anjali Desai", "Suresh Pillai", "Farida Khan",
    "Ravi Shankar", "Deepa Rao", "Harish Gupta", "Nirmala Das", "Sanjay Mehta",
    "Pooja Kulkarni", "Abdul Karim", "Revathi Subramanian", "Manoj Tiwari", "Shalini Bose",
    "Gopal Krishnan", "Usha Bhatt", "Rajesh Yadav", "Fatima Begum", "Kiran Hegde",
    "Latha Raman", "Dinesh Chauhan", "Seema Agarwal", "Thomas Mathew", "Bhavna Shah",
    "Naveen Prasad", "Rekha Pandey", "Ashok Banerjee", "Zainab Ali", "Mahesh Gowda",
    "Sarala Devi", "Vikram Malhotra", "Preeti Saxena", "Joseph D'Souza", "Hema Varghese",
    "Anil Kapoor", "Radha Krishnamurthy", "Sameer Qureshi", "Vasanthi Murugan", "Ganesh Rao",
]

# (scenario, count, deciles to draw from)
PLAN = [
    ("pending_review", 6, [9, 9, 8, 7, 4, 2]),  # P1024, P1025 are top-decile cases
    ("approved_fit", 4, [8, 6, 4, 2]),
    ("postponed", 1, [7]),
    ("not_fit", 1, [9]),
    ("new_admission", 2, [6, 2]),
    ("recent_discharge", 14, [9, 9, 8, 8, 7, 7, 6, 5, 5, 4, 3, 2, 1, 0]),
    ("old_discharge", 20, [9, 9, 9, 8, 8, 8, 7, 7, 6, 6, 5, 5, 4, 4, 3, 3, 2, 1, 1, 0]),
]

DEMO_TABLES_ORDER = None  # computed from metadata


def _clean(v):
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return None
    return v.item() if hasattr(v, "item") else v


class Seeder:
    def __init__(self, db: Session):
        self.db = db
        self.rng = random.Random(42)
        self.pool = pd.read_csv(paths.SEED_POOL_PATH)
        self.used: set[int] = set()
        self.depts = {d.name: d for d in db.scalars(select(Department))}
        users = list(db.scalars(select(User)))
        self.clinicians = [u for u in users if u.role == Role.CLINICIAN]
        self.default_clin = next(u for u in self.clinicians if u.email == "dr.rao@careguard.demo")
        self.coordinator = next(u for u in users if u.email == "coord.anita@careguard.demo")
        self.admin = next(u for u in users if u.role == Role.ADMIN)
        self.real_now = clock.real_now()
        self.names = iter(NAMES)
        self.recent_i = 0

    # ---------------------------------------------------------------- helpers
    def at(self, when: dt.datetime):
        clock.set_offset_seconds((when - clock.real_now()).total_seconds())

    def row(self, decile: int, prefer_dept: str | None = None) -> dict:
        cands = self.pool[(self.pool["decile"] == decile) & (~self.pool.index.isin(self.used))]
        if prefer_dept and prefer_dept != "Cardiology":
            # Widen to neighbouring deciles so smaller departments get patients
            near = self.pool[(self.pool["decile"].between(decile - 2, decile + 2))
                             & (~self.pool.index.isin(self.used))]
            match = near[near["diag_1"].map(department_for_diag) == prefer_dept]
            if len(match):
                cands = match
        elif prefer_dept:
            match = cands[cands["diag_1"].map(department_for_diag) == prefer_dept]
            if len(match):
                cands = match
        idx = cands.index[self.rng.randrange(len(cands))]
        self.used.add(idx)
        return {k: _clean(v) for k, v in self.pool.loc[idx].to_dict().items()}

    def clinician_for(self, dept: Department) -> User:
        return next((u for u in self.clinicians if u.department_id == dept.id), self.default_clin)

    def admit(self, mrn: str, r: dict) -> Encounter:
        dept = self.depts[department_for_diag(r.get("diag_1"))]
        phone = f"+9198{self.rng.randint(10000000, 99999999)}"
        p = Patient(mrn=mrn, full_name=next(self.names), sex=r.get("gender"),
                    age_band=r.get("age"), phone_e164=phone,
                    preferred_language=self.rng.choice(["en", "en", "hi"]),
                    is_synthetic=True)
        self.db.add(p)
        self.db.flush()
        # Synthetic consent records (granted / pending / revoked mix)
        roll_c = self.rng.random()
        if roll_c < 0.78:
            self.db.add(Consent(
                patient_id=p.id, channel="whatsapp", language=p.preferred_language,
                purposes=["reminders", "checkins"], method="verbal_witnessed",
                granted_at=clock.now(), granted_by=self.admin.id,
                revoked_at=(clock.now() if roll_c < 0.08 else None),
            ))
        fields = {c: r.get(c) for c in RAW_COLUMNS}
        for c in ("diag_1",):
            fields[c] = None if fields[c] is None else str(fields[c])
        enc = Encounter(
            patient_id=p.id, department_id=dept.id, encounter_code="ENC" + mrn[1:],
            attending_clinician_id=self.clinician_for(dept).id,
            source_encounter_ref=f"UCI:{r.get('encounter_id')}", is_synthetic=True,
            diag_2=None if r.get("diag_2") is None else str(r.get("diag_2")),
            diag_3=None if r.get("diag_3") is None else str(r.get("diag_3")),
            medications_json={m: r.get(m) for m in MEDICATION_COLUMNS}, **fields)
        self.db.add(enc)
        self.db.flush()
        return enc

    def tick_checklist(self, enc: Encounter, clin: User, leave_open: int = 0):
        # Synthetic history: set items directly (the live API enforces item ownership)
        items = workflow.ensure_readiness_items(self.db, enc)
        for item in items[: len(items) - leave_open]:
            item.status, item.done_by, item.done_at = ItemStatus.DONE, clin.id, clock.now()

    # ---------------------------------------------------------------- scenarios
    def run(self):
        seq = 1024
        for scenario, count, deciles in PLAN:
            for i in range(count):
                prefer = {1024: "Cardiology", 1027: "Neurology", 1040: "Neurology",
                          1055: "Neurology", 1060: "Pulmonology"}.get(seq)
                r = self.row(deciles[i % len(deciles)], prefer)
                getattr(self, scenario)(f"P{seq}", r)
                seq += 1
        self.at(self.real_now)
        clock.reset()
        audit_chain.record(self.db, self.admin, "demo.seed", "demo", None,
                           {"encounters": seq - 1024})

    def _inpatient(self, mrn, r, days_in: int):
        self.at(self.real_now - dt.timedelta(days=days_in, hours=self.rng.randint(1, 8)))
        enc = self.admit(mrn, r)
        clin = db_user(self.db, enc.attending_clinician_id)
        self.at(self.real_now - dt.timedelta(hours=self.rng.randint(2, 20)))
        scoring.score_encounter(self.db, enc)
        return enc, clin

    def new_admission(self, mrn, r):
        self.at(self.real_now - dt.timedelta(hours=self.rng.randint(1, 6)))
        self.admit(mrn, r)

    def pending_review(self, mrn, r):
        enc, clin = self._inpatient(mrn, r, min(r.get("time_in_hospital") or 3, 4))
        workflow.generate_plan(self.db, enc, clin)
        self.tick_checklist(enc, clin, leave_open=self.rng.randint(3, 6))

    def approved_fit(self, mrn, r):
        enc, clin = self._inpatient(mrn, r, min(r.get("time_in_hospital") or 3, 5))
        plan = workflow.generate_plan(self.db, enc, clin)
        workflow.approve_plan(self.db, plan, clin, "Plan reviewed; proceed after discharge.")
        self.tick_checklist(enc, clin)
        workflow.set_readiness(self.db, enc, Readiness.FIT_FOR_DISCHARGE, None, clin)

    def postponed(self, mrn, r):
        enc, clin = self._inpatient(mrn, r, 3)
        workflow.generate_plan(self.db, enc, clin)
        workflow.set_readiness(self.db, enc, Readiness.DISCHARGE_POSTPONED,
                               "Awaiting repeat electrolytes tomorrow morning.", clin)

    def not_fit(self, mrn, r):
        enc, clin = self._inpatient(mrn, r, 4)
        workflow.generate_plan(self.db, enc, clin)
        workflow.set_readiness(self.db, enc, Readiness.NOT_FIT_FOR_DISCHARGE,
                               "Requires continued inpatient observation.", clin)

    def _discharge(self, mrn, r, days_ago: float, modify: bool = False) -> Encounter:
        los = int(r.get("time_in_hospital") or 3)
        discharge_at = self.real_now - dt.timedelta(days=days_ago)
        self.at(discharge_at - dt.timedelta(days=los))
        enc = self.admit(mrn, r)
        clin = db_user(self.db, enc.attending_clinician_id)
        self.at(discharge_at - dt.timedelta(hours=20))
        scoring.score_encounter(self.db, enc)
        plan = workflow.generate_plan(self.db, enc, clin)
        self.at(discharge_at - dt.timedelta(hours=6))
        if modify:
            ivs = workflow.plan_interventions(self.db, plan.id)
            actions = [{"id": iv.id, "description": iv.description,
                        "due_offset_days": iv.due_offset_days} for iv in ivs[:-1]]
            actions.append({"intervention_type": "custom", "due_offset_days": 3,
                            "description": "Dietitian phone consult"})
            workflow.modify_plan(self.db, plan, clin, actions, "Replaced last item with "
                                 "dietitian consult.")
        else:
            workflow.approve_plan(self.db, plan, clin, None)
        self.tick_checklist(enc, clin)
        workflow.set_readiness(self.db, enc, Readiness.FIT_FOR_DISCHARGE, None, clin)
        self.at(discharge_at)
        workflow.discharge(self.db, enc, clin)
        # Seed synthetic appointment & messaging funnel events
        appt_at = discharge_at + dt.timedelta(days=7)
        appt_status = (
            "COMPLETED" if appt_at < self.real_now and self.rng.random() < 0.72
            else "MISSED" if appt_at < self.real_now
            else "BOOKED"
        )
        self.db.add(Appointment(
            encounter_id=enc.id, starts_at=appt_at,
            location=f"{enc.department.name} OPD", status=appt_status, is_synthetic=True,
        ))
        msg_status = self.rng.choice([
            MessageStatus.READ, MessageStatus.DELIVERED, MessageStatus.SENT,
            MessageStatus.PENDING, MessageStatus.FAILED,
        ])
        self.db.add(ScheduledMessage(
            encounter_id=enc.id, patient_id=enc.patient_id, channel="whatsapp",
            template_key="post_discharge_checkin", language=enc.patient.preferred_language,
            send_at=discharge_at + dt.timedelta(days=2), status=msg_status,
            idempotency_key=f"demo-{enc.id}-d2",
            sent_at=(discharge_at + dt.timedelta(days=2) if msg_status != MessageStatus.PENDING else None),
        ))
        if msg_status in (MessageStatus.READ, MessageStatus.DELIVERED) and self.rng.random() < 0.6:
            self.db.add(MessageEvent(
                provider_message_id=f"sim-in-{enc.id}", channel="simulator",
                direction="inbound", type="checkin_reply", patient_id=enc.patient_id,
                encounter_id=enc.id, body="BETTER", status="SIMULATED",
                received_at=discharge_at + dt.timedelta(days=2, hours=2),
            ))
        return enc

    def _coordinator_for(self, iv) -> User:
        return db_user(self.db, iv.assigned_coordinator_id) or self.coordinator

    def recent_discharge(self, mrn, r):
        days_ago = self.rng.uniform(1, 12)
        enc = self._discharge(mrn, r, days_ago, modify=self.rng.random() < 0.2)
        plan = workflow.current_plan(self.db, enc.id)
        for iv in workflow.plan_interventions(self.db, plan.id):
            if iv.status != InterventionStatus.ASSIGNED or not iv.due_at:
                continue
            coord = self._coordinator_for(iv)
            roll = self.rng.random()
            if iv.due_at < self.real_now and roll < 0.55:
                self.at(min(iv.due_at - dt.timedelta(hours=3), self.real_now))
                if "call" in iv.intervention_type:
                    workflow.record_follow_up(self.db, enc, coord, {
                        "intervention_id": iv.id, "contact_successful": True,
                        "patient_feedback": "Feeling better, taking medicines.",
                        "next_action": "None", "complete_activity": True})
                else:
                    workflow.change_intervention_status(self.db, iv, InterventionStatus.COMPLETED,
                                                        coord, "Done.")
            elif roll < 0.75:
                self.at(self.real_now - dt.timedelta(hours=self.rng.randint(2, 30)))
                workflow.change_intervention_status(self.db, iv, InterventionStatus.IN_PROGRESS,
                                                    coord, None)
            # else: left ASSIGNED -> overdue if past due
        self.recent_i += 1
        if self.recent_i == 1:
            self.escalation(enc, "I am experiencing difficulty breathing.", TriageColour.AMBER,
                            resolve=False)
        elif self.recent_i == 4:
            self.escalation(enc, "Ankle swelling since yesterday.", TriageColour.AMBER,
                            resolve=True)

    def escalation(self, enc, concern, severity, resolve: bool):
        plan = workflow.current_plan(self.db, enc.id)
        call = next((iv for iv in workflow.plan_interventions(self.db, plan.id)
                     if "call" in iv.intervention_type and iv.status in
                     workflow.ACTIVE_STATUSES), None)
        coord = self._coordinator_for(call) if call else self.coordinator
        self.at(self.real_now - dt.timedelta(minutes=self.rng.randint(25, 50)))
        workflow.record_follow_up(self.db, enc, coord, {
            "intervention_id": call.id if call else None, "contact_successful": True,
            "patient_feedback": concern, "symptoms": ["breathless"] if "breath" in concern
            else ["swelling"], "next_action": "Escalated to clinical team",
            "escalate": True, "concern": concern, "severity": severity.value})
        if resolve:
            from app.models import Escalation
            esc = self.db.scalar(select(Escalation).where(Escalation.encounter_id == enc.id))
            clin = db_user(self.db, enc.attending_clinician_id)
            self.at(self.real_now - dt.timedelta(minutes=15))
            workflow.resolve_escalation(self.db, esc, clin, "bring_forward_appointment",
                                        "Appointment moved to tomorrow; advised leg elevation.")

    def old_discharge(self, mrn, r):
        days_ago = self.rng.uniform(32, 75)
        enc = self._discharge(mrn, r, days_ago)
        plan = workflow.current_plan(self.db, enc.id)
        for iv in workflow.plan_interventions(self.db, plan.id):
            if iv.status == InterventionStatus.ASSIGNED and iv.due_at:
                self.at(iv.due_at - dt.timedelta(hours=4))
                status = (InterventionStatus.COMPLETED if self.rng.random() < 0.85
                          else InterventionStatus.CANCELLED)
                workflow.change_intervention_status(
                    self.db, iv, status, self._coordinator_for(iv),
                    "Patient unreachable after 3 attempts." if status ==
                    InterventionStatus.CANCELLED else None)
        self.at(enc.discharged_at + dt.timedelta(days=31))
        outcome = (OutcomeStatus.READMITTED_30D if int(r.get("target") or 0) == 1
                   else OutcomeStatus.NOT_READMITTED_30D)
        workflow.record_outcome(self.db, enc, outcome, db_user(self.db,
                                                               enc.attending_clinician_id))


def db_user(db: Session, uid: int | None) -> User | None:
    return db.get(User, uid) if uid else None


def reset_demo_data(db: Session) -> None:
    s = get_settings()
    if not s.demo_mode or "demo" not in (engine.url.database or ""):
        raise RuntimeError("Refusing to reset: DEMO_MODE must be true and the database name "
                           "must contain 'demo'.")
    keep = {"departments", "users", "alembic_version", "app_settings"}
    for table in reversed(Base.metadata.sorted_tables):
        if table.name not in keep:
            db.execute(delete(table))
    db.commit()


def seed_demo(db: Session) -> dict:
    seed_reference(db)
    db.flush()
    if db.scalar(select(Patient).where(Patient.mrn == "P1024")):
        return {"seeded": False, "reason": "demo data already present"}
    try:
        Seeder(db).run()
    finally:
        clock.reset()
    db.commit()
    return {"seeded": True, "encounters": sum(c for _, c, _ in PLAN)}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--reset", action="store_true", help="wipe demo data first (demo DB only)")
    args = ap.parse_args()
    with SessionLocal() as session:
        if args.reset:
            reset_demo_data(session)
        print(seed_demo(session))
