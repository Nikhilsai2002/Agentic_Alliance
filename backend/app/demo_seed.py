"""Seed a realistic demo from the hackathon dataset (UCI Diabetes 130-US Hospitals).

- Real UCI encounters from the model's patient-level held-out TEST split
  (app/data/uci_cohort.csv.gz, built by `python -m app.uci_cohort` from diabetic_data.csv),
  drawn across risk deciles and attached to synthetic names and phone numbers.
- One UCI patient_nbr = one patient. Patients with several UCI encounters come back as
  returning patients, so admission history and 30-day readmission flags are real.
- Discharge disposition comes from the row's discharge_disposition_id (IDS_mapping.csv).
- Every score comes from the model at seed time; nothing is typed in.
- Every state is produced by the same workflow functions the app uses, with the clock
  moved back so discharge dates, overdue activities and 30-day outcomes are realistic.
- Verified outcomes for older discharges are the historical UCI labels ("simulated").

Run from backend/:  python -m app.demo_seed [--reset] [--confirm-db NAME]
"""
from __future__ import annotations

import argparse
import datetime as dt
import math
import random

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app import clock, uci_cohort
from app.config import get_settings
from app.db import Base, SessionLocal, engine
from app.ml.features import MEDICATION_COLUMNS, RAW_COLUMNS, department_for_diag
from app.models import (
    Appointment,
    CarePlan,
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
    ReviewStatus,
    Role,
    ScheduledMessage,
    TriageColour,
    User,
)
from app.seed import seed_reference
from app.services import audit_chain, beds, scoring, workflow

# Synthetic identities only: UCI is de-identified and has no names.
FEMALE = ["Asha", "Lakshmi", "Sunita", "Meena", "Kavita", "Geeta", "Anjali", "Farida", "Deepa",
          "Nirmala", "Pooja", "Revathi", "Shalini", "Usha", "Fatima", "Latha", "Seema", "Bhavna",
          "Rekha", "Zainab", "Sarala", "Preeti", "Hema", "Radha", "Vasanthi", "Kamala", "Priya",
          "Saroja", "Leela", "Indira", "Nandini", "Shobha", "Mary", "Ayesha", "Gowri", "Uma"]
MALE = ["Ramesh", "Mohammed", "Arjun", "Prakash", "Imran", "Vijay", "Suresh", "Ravi", "Harish",
        "Sanjay", "Abdul", "Manoj", "Gopal", "Rajesh", "Kiran", "Dinesh", "Thomas", "Naveen",
        "Ashok", "Mahesh", "Vikram", "Joseph", "Anil", "Sameer", "Ganesh", "Srinivas", "Venkat",
        "Murali", "Balaji", "Rahul", "Farhan", "Peter", "Raghu", "Mohan", "Kumar", "Shankar"]
SURNAMES = ["Verma", "Kumar", "Iyer", "Rafiq", "Patil", "Reddy", "Joshi", "Nair", "Sharma",
            "Sheikh", "Menon", "Singh", "Desai", "Pillai", "Khan", "Rao", "Gupta", "Das", "Mehta",
            "Kulkarni", "Subramanian", "Tiwari", "Bose", "Krishnan", "Bhatt", "Yadav", "Begum",
            "Hegde", "Raman", "Chauhan", "Agarwal", "Mathew", "Shah", "Prasad", "Pandey",
            "Banerjee", "Ali", "Gowda", "Malhotra", "Saxena", "D'Souza", "Varghese", "Kapoor",
            "Qureshi", "Murugan", "Naidu", "Chatterjee", "Fernandes", "Rajan", "Sethi"]
LANGUAGES = ["en", "en", "en", "hi", "hi", "ta", "te", "kn", "ml", "mr", "bn"]

# (scenario, count, deciles to draw from). P1024 and P1025 are top-decile cases.
PLAN = [
    ("pending_review", 14, [9, 9, 8, 8, 7, 7, 6, 5, 4, 3, 2, 1, 9, 0]),
    ("approved_fit", 8, [8, 7, 6, 5, 4, 3, 2, 1]),
    ("postponed", 3, [7, 5, 8]),
    ("not_fit", 2, [9, 8]),
    ("new_admission", 6, [9, 6, 4, 2, 7, 0]),
    ("recent_discharge", 32, [9, 9, 9, 8, 8, 8, 7, 7, 7, 6, 6, 6, 5, 5, 5, 4,
                              4, 4, 3, 3, 3, 2, 2, 2, 1, 1, 1, 0, 0, 0, 9, 8]),
    ("old_discharge", 45, [9, 9, 9, 9, 9, 8, 8, 8, 8, 8, 7, 7, 7, 7, 6, 6, 6, 6, 5, 5, 5, 5, 4,
                           4, 4, 4, 3, 3, 3, 3, 2, 2, 2, 2, 1, 1, 1, 1, 0, 0, 0, 0, 9, 8, 7]),
]
# Returning patients: two real UCI encounters of the same patient_nbr.
RETURNING_READMITTED = 8   # earlier stay readmitted <30 days -> current stay is a readmission
RETURNING_LATER = 6        # earlier stay not readmitted <30 days -> return after 30+ days

# One care coordinator per specialty department, so follow-up work and WhatsApp reminders
# are bifurcated: each coordinator is dedicated to their own department's patients.
# General Medicine patients go to Anita (the all-departments coordinator).
# (username, email, first, last, department)
DEPT_COORDINATORS = [
    ("coordcardio", "coord.cardiology@careguard.demo", "Priya", "Menon", "Cardiology"),
    ("coordendo", "coord.endocrinology@careguard.demo", "Rahul", "Iyer", "Endocrinology"),
    ("coordpulmo", "coord.pulmonology@careguard.demo", "Fatima", "Sheikh", "Pulmonology"),
    ("coordneuro", "coord.neurology@careguard.demo", "Kiran", "Rao", "Neurology"),
]


# One doctor per specialty department (created only where a department has no doctor), so
# each doctor's dashboard holds their own department's patients. Dr. Rao covers General
# Medicine, like Anita for coordination. (username, email, first, last, department)
DEPT_DOCTORS = [
    ("drmehta", "dr.mehta@careguard.demo", "Arjun", "Mehta", "Cardiology"),
    ("drsen", "dr.sen@careguard.demo", "Nandini", "Sen", "Endocrinology"),
    ("drkhan", "dr.khan@careguard.demo", "Imran", "Khan", "Pulmonology"),
    ("drnair", "dr.nair@careguard.demo", "Lakshmi", "Nair", "Neurology"),
]
GENERAL = "General Medicine"


def ensure_dept_doctors(db: Session) -> int:
    from app.security import hash_password
    from app.seed import DEMO_DEFAULT_PASSWORD

    depts = {d.name: d for d in db.scalars(select(Department))}
    clinicians = list(db.scalars(select(User).where(User.role == Role.CLINICIAN,
                                                    User.is_active.is_(True))))
    rao = next((u for u in clinicians if u.username == "drrao"), None)
    if rao and rao.department_id is None and GENERAL in depts:
        rao.department_id = depts[GENERAL].id
    made = 0
    for username, email, first, last, dept in DEPT_DOCTORS:
        if dept not in depts or db.scalar(select(User).where(User.username == username)):
            continue
        if any(u.department_id == depts[dept].id for u in clinicians):
            continue  # the department already has a doctor
        db.add(User(email=email, username=username, first_name=f"Dr. {first}", last_name=last,
                    full_name=f"Dr. {first} {last}", role=Role.CLINICIAN,
                    department_id=depts[dept].id,
                    password_hash=hash_password(DEMO_DEFAULT_PASSWORD)))
        made += 1
    db.flush()
    return made


def assign_department_doctors(db: Session) -> int:
    """Move each stay to a doctor of its own department (round robin) when its attending
    doctor works elsewhere or covers no department. Departments without a doctor keep theirs."""
    by_dept: dict[int, list[User]] = {}
    for u in db.scalars(select(User).where(User.role == Role.CLINICIAN, User.is_active.is_(True))
                        .order_by(User.id)):
        if u.department_id:
            by_dept.setdefault(u.department_id, []).append(u)
    moved, turn = 0, 0
    for enc in db.scalars(select(Encounter).order_by(Encounter.id)):
        doc = db.get(User, enc.attending_clinician_id) if enc.attending_clinician_id else None
        own = by_dept.get(enc.department_id)
        if not own or (doc and doc.department_id == enc.department_id):
            continue
        enc.attending_clinician_id = own[turn % len(own)].id
        turn += 1
        moved += 1
    db.flush()
    return moved


def fill_missing_guides(db: Session) -> int:
    """Give every approved care plan plain-language discharge instructions (the standard
    template) when it has none. Older demo data approved plans without one."""
    n = 0
    for plan in db.scalars(select(CarePlan).where(
            CarePlan.status.in_([ReviewStatus.APPROVED, ReviewStatus.MODIFIED]))):
        n += workflow.ensure_guide(db, plan)
    db.flush()
    return n


def ensure_dept_coordinators(db: Session) -> int:
    from app.security import hash_password
    from app.seed import DEMO_DEFAULT_PASSWORD

    depts = {d.name: d for d in db.scalars(select(Department))}
    made = 0
    for username, email, first, last, dept in DEPT_COORDINATORS:
        if dept not in depts or db.scalar(select(User).where(User.username == username)):
            continue
        db.add(User(email=email, username=username, first_name=first, last_name=last,
                    full_name=f"{first} {last}", role=Role.COORDINATOR,
                    department_id=depts[dept].id,
                    password_hash=hash_password(DEMO_DEFAULT_PASSWORD)))
        made += 1
    db.flush()
    return made


# Data tables a reset never touches: accounts, departments, AI/app configuration.
KEEP_TABLES = {"alembic_version", "users", "departments", "app_settings", "email_log",
               "guideline_docs", "knowledge_chunks", "message_templates", "triage_rules"}


def _clean(v):
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return None
    return v.item() if hasattr(v, "item") else v


class Seeder:
    def __init__(self, db: Session):
        self.db = db
        self.rng = random.Random(42)
        self.pool = uci_cohort.load()
        self.pool["dept"] = self.pool["diag_1"].map(department_for_diag)
        self.used: set[int] = set()
        self.used_patients: set = set()
        self.depts = {d.name: d for d in db.scalars(select(Department))}
        users = list(db.scalars(select(User).order_by(User.id)))
        self.clinicians = [u for u in users if u.role == Role.CLINICIAN and u.is_active]
        self.default_clin = next(u for u in self.clinicians if u.email == "dr.rao@careguard.demo")
        self.coordinator = next(u for u in users if u.email == "coord.anita@careguard.demo")
        self.admin = next(u for u in users if u.role == Role.ADMIN)
        self.real_now = clock.real_now()
        self.names_used: set[str] = set()
        self.recent_i = 0
        self.clin_i = 0
        self.enc_seq = 1024
        # Set by `returning` so the next admit() reuses the patient and links the prior stay
        self.returning_patient: Patient | None = None
        self.returning_prior: Encounter | None = None

    # ---------------------------------------------------------------- helpers
    def at(self, when: dt.datetime):
        clock.set_offset_seconds((when - clock.real_now()).total_seconds())

    def _take(self, idx) -> dict:
        self.used.add(idx)
        self.used_patients.add(self.pool.at[idx, "patient_nbr"])
        return {k: _clean(v) for k, v in self.pool.loc[idx].to_dict().items()}

    def row(self, decile: int, prefer_dept: str | None = None) -> dict:
        free = self.pool[~self.pool.index.isin(self.used)
                         & ~self.pool["patient_nbr"].isin(self.used_patients)]
        cands = free[free["decile"] == decile]
        if prefer_dept:
            # Widen to neighbouring deciles so smaller departments get patients
            near = free[free["decile"].between(decile - 2, decile + 2)]
            match = near[near["dept"] == prefer_dept]
            if len(match):
                cands = match
        return self._take(cands.index[self.rng.randrange(len(cands))])

    def patient_pairs(self, readmitted: bool, n: int) -> list[tuple[dict, dict]]:
        """Patients with 2+ UCI encounters: (earlier stay, later stay), by encounter_id."""
        multi = self.pool[self.pool.duplicated("patient_nbr", keep=False)]
        pairs = []
        for _pid, g in multi.sort_values("encounter_id").groupby("patient_nbr", sort=False):
            prior, current = g.index[-2], g.index[-1]
            if bool(self.pool.at[prior, "target"]) == readmitted:
                pairs.append((prior, current))
        self.rng.shuffle(pairs)
        out = []
        for prior, current in pairs:
            if len(out) == n:
                break
            if self.pool.at[prior, "patient_nbr"] in self.used_patients:
                continue
            out.append((self._take(prior), self._take(current)))
        return out

    def clinician_for(self, dept: Department) -> User:
        own = [u for u in self.clinicians if u.department_id == dept.id]
        pool = own or [u for u in self.clinicians if u.department_id is None] or [self.default_clin]
        self.clin_i += 1
        return pool[self.clin_i % len(pool)]

    def name_for(self, gender: str | None) -> str:
        firsts = FEMALE if gender == "Female" else MALE
        while True:
            name = f"{self.rng.choice(firsts)} {self.rng.choice(SURNAMES)}"
            if name not in self.names_used:
                self.names_used.add(name)
                return name

    def admit(self, mrn: str, r: dict, admitted: bool = True) -> Encounter:
        dept = self.depts[department_for_diag(r.get("diag_1"))]
        p, prior = self.returning_patient, self.returning_prior
        self.returning_patient = self.returning_prior = None
        if p is None:
            p = Patient(mrn=mrn, full_name=self.name_for(r.get("gender")), sex=r.get("gender"),
                        age_band=r.get("age"),
                        phone_e164=f"+9198{self.rng.randint(10000000, 99999999)}",
                        preferred_language=self.rng.choice(LANGUAGES), is_synthetic=True)
            # Synthetic email (example.com never delivers); ~12% have none on file so the
            # Outreach agent shows "skipped: no email address"
            erng = random.Random(f"email-{mrn}")  # own RNG: the demo stays identical
            if erng.random() < 0.88:
                local = ".".join(p.full_name.lower().split()[:2])
                p.email = f"{local}.{mrn.lower()}@example.com"
            self.db.add(p)
            self.db.flush()
            if p.email and erng.random() < 0.9:
                self.db.add(Consent(
                    patient_id=p.id, channel="email", language=p.preferred_language,
                    purposes=["reminders"], method="verbal_witnessed",
                    granted_at=clock.now(), granted_by=self.admin.id))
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
        fields["diag_1"] = None if fields["diag_1"] is None else str(fields["diag_1"])
        readmit = bool(prior and prior.discharged_at
                       and (clock.now() - prior.discharged_at).days < 30)
        ward, bed = beds.allocate(self.db, dept, None) if admitted else (None, None)
        enc = Encounter(
            patient_id=p.id, department_id=dept.id, encounter_code=f"ENC{self.enc_seq}",
            attending_clinician_id=self.clinician_for(dept).id,
            ward=ward, bed_number=bed,
            is_readmission=readmit, readmission_of_id=prior.id if readmit else None,
            high_priority=readmit,
            source_encounter_ref=f"UCI:{r.get('encounter_id')}", is_synthetic=True,
            diag_2=None if r.get("diag_2") is None else str(r.get("diag_2")),
            diag_3=None if r.get("diag_3") is None else str(r.get("diag_3")),
            medications_json={m: r.get(m) for m in MEDICATION_COLUMNS}, **fields)
        self.enc_seq += 1
        self.db.add(enc)
        self.db.flush()
        # Front desk routing: the department's coordinator owns this patient's follow-up
        coord = workflow.pick_coordinator(self.db, enc)
        enc.assigned_coordinator_id = coord.id if coord else None
        enc.coordinator_assigned_at = enc.admitted_at if coord else None
        return enc

    def tick_checklist(self, enc: Encounter, clin: User, leave_open: int = 0):
        # Synthetic history: set items directly (the live API enforces item ownership)
        items = workflow.ensure_readiness_items(self.db, enc)
        for item in items[: len(items) - leave_open]:
            item.status, item.done_by, item.done_at = ItemStatus.DONE, clin.id, clock.now()

    # ---------------------------------------------------------------- scenarios
    def run(self) -> dict:
        seq = 1024
        # Every 4th patient is steered to the smaller departments so each has a caseload
        rotate = ["Neurology", "Pulmonology", "Endocrinology", "Cardiology"]
        for scenario, count, deciles in PLAN:
            for i in range(count):
                prefer = "Cardiology" if seq == 1024 else (
                    rotate[(seq // 4) % len(rotate)] if seq % 4 == 0 else None)
                r = self.row(deciles[i % len(deciles)], prefer)
                getattr(self, scenario)(f"P{seq}", r)
                seq += 1
        returning = 0
        for readmitted, n in ((True, RETURNING_READMITTED), (False, RETURNING_LATER)):
            for prior, current in self.patient_pairs(readmitted, n):
                self.returning(f"P{seq}", prior, current, readmitted)
                seq += 1
                returning += 1
        self.at(self.real_now)
        clock.reset()
        stats = {"patients": seq - 1024, "encounters": self.enc_seq - 1024,
                 "returning_patients": returning, "source": uci_cohort.COHORT_PATH.name
                 if uci_cohort.COHORT_PATH.exists() else "seed_pool.csv.gz"}
        audit_chain.record(self.db, self.admin, "demo.seed", "demo", None, stats)
        return stats

    def returning(self, mrn, prior_r: dict, current_r: dict, readmitted: bool):
        """Seed the earlier UCI stay as a completed discharge, then the later one."""
        # Readmitted: earlier discharge 8-26 days ago and the patient is back in a bed now.
        # Not readmitted: earlier discharge 70-150 days ago, the later stay is a recent one.
        days_ago = self.rng.uniform(8, 26) if readmitted else self.rng.uniform(70, 150)
        prior = self._discharge(mrn, prior_r, days_ago)
        if not readmitted:
            self._close_out(prior, prior_r)
        self.returning_patient, self.returning_prior = prior.patient, prior
        if readmitted:
            current = self.pending_review(mrn, current_r)
            self._close_out(prior, prior_r, readmitted_at=current.admitted_at)
        else:
            self.recent_discharge(mrn, current_r)

    def _inpatient(self, mrn, r, days_in: int):
        self.at(self.real_now - dt.timedelta(days=days_in, hours=self.rng.randint(1, 8)))
        enc = self.admit(mrn, r)
        clin = db_user(self.db, enc.attending_clinician_id)
        self.at(self.real_now - dt.timedelta(hours=self.rng.randint(2, 20)))
        self._evaluate(enc, clin)
        return enc, clin

    def _evaluate(self, enc: Encounter, clin: User):
        """The doctor's 'Evaluate for discharge': risk is visible from this moment on."""
        enc.evaluated_at, enc.evaluated_by = clock.now(), clin.id
        scoring.score_encounter(self.db, enc)

    def new_admission(self, mrn, r):
        self.at(self.real_now - dt.timedelta(hours=self.rng.randint(1, 6)))
        self.admit(mrn, r)

    def pending_review(self, mrn, r) -> Encounter:
        enc, clin = self._inpatient(mrn, r, min(r.get("time_in_hospital") or 3, 4))
        workflow.generate_plan(self.db, enc, clin)
        self.tick_checklist(enc, clin, leave_open=self.rng.randint(3, 6))
        return enc

    def approved_fit(self, mrn, r):
        enc, clin = self._inpatient(mrn, r, min(r.get("time_in_hospital") or 3, 5))
        plan = workflow.generate_plan(self.db, enc, clin)
        workflow.approve_plan(self.db, plan, clin, "Plan reviewed; proceed after discharge.")
        self.tick_checklist(enc, clin)
        workflow.set_readiness(self.db, enc, Readiness.FIT_FOR_DISCHARGE, None, clin)
        enc.discharge_disposition = uci_cohort.disposition_for(r.get("discharge_disposition_id"))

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
        self._evaluate(enc, clin)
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
        enc.discharge_disposition = uci_cohort.disposition_for(r.get("discharge_disposition_id"))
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
        return enc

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
        days_ago = self.rng.uniform(32, 90)
        enc = self._discharge(mrn, r, days_ago)
        self._close_out(enc, r)

    def _close_out(self, enc: Encounter, r: dict, readmitted_at: dt.datetime | None = None):
        """Finish follow-up work and record the historical UCI 30-day outcome.

        readmitted_at: the patient came back on that date, so work still open then is
        cancelled and the outcome is recorded once the readmission is known.
        """
        plan = workflow.current_plan(self.db, enc.id)
        for iv in workflow.plan_interventions(self.db, plan.id):
            if iv.status not in (InterventionStatus.ASSIGNED, InterventionStatus.IN_PROGRESS) \
                    or not iv.due_at:
                continue
            if readmitted_at and iv.due_at >= readmitted_at:
                self.at(readmitted_at + dt.timedelta(hours=2))
                workflow.change_intervention_status(
                    self.db, iv, InterventionStatus.CANCELLED, self._coordinator_for(iv),
                    "Patient readmitted; follow-up superseded by the new admission.")
                continue
            self.at(iv.due_at - dt.timedelta(hours=4))
            status = (InterventionStatus.COMPLETED if self.rng.random() < 0.85
                      else InterventionStatus.CANCELLED)
            workflow.change_intervention_status(
                self.db, iv, status, self._coordinator_for(iv),
                "Patient unreachable after 3 attempts." if status ==
                InterventionStatus.CANCELLED else None)
        when = (min(readmitted_at + dt.timedelta(hours=3), self.real_now) if readmitted_at
                else enc.discharged_at + dt.timedelta(days=31))
        self.at(when)
        outcome = (OutcomeStatus.READMITTED_30D if int(r.get("target") or 0) == 1
                   else OutcomeStatus.NOT_READMITTED_30D)
        workflow.record_outcome(self.db, enc, outcome, db_user(self.db,
                                                               enc.attending_clinician_id))


def db_user(db: Session, uid: int | None) -> User | None:
    return db.get(User, uid) if uid else None


def reset_demo_data(db: Session, confirm_db: str | None = None) -> dict:
    """Delete patient and clinical data; keep accounts, departments and configuration.

    Allowed only with DEMO_MODE=true, and on a database whose name contains 'demo' or
    whose exact name is passed as confirm_db (for the hosted demo database).
    """
    s = get_settings()
    name = engine.url.database or ""
    if not s.demo_mode or not ("demo" in name or (confirm_db and confirm_db == name)):
        raise RuntimeError(f"Refusing to reset database '{name}': DEMO_MODE must be true and "
                           "the name must contain 'demo' or be passed with --confirm-db.")
    counts = {}
    for table in reversed(Base.metadata.sorted_tables):  # children first
        if table.name not in KEEP_TABLES:
            counts[table.name] = db.execute(delete(table)).rowcount or 0
    clock.reset()
    db.commit()
    return {k: v for k, v in counts.items() if v}


def seed_demo(db: Session) -> dict:
    seed_reference(db)
    ensure_dept_coordinators(db)
    ensure_dept_doctors(db)
    db.flush()
    if db.scalar(select(Patient).where(Patient.mrn == "P1024")):
        return {"seeded": False, "reason": "demo data already present"}
    try:
        stats = Seeder(db).run()
    finally:
        clock.reset()
    db.commit()
    return {"seeded": True, **stats}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--reset", action="store_true",
                    help="delete patient/clinical data first (keeps users, departments, settings)")
    ap.add_argument("--confirm-db", help="exact database name, to allow --reset on a database "
                                         "whose name does not contain 'demo'")
    ap.add_argument("--assign-doctors", action="store_true",
                    help="without reseeding: create department doctors, put Dr. Rao in General "
                         "Medicine and move each stay to a doctor of its own department")
    ap.add_argument("--fill-guides", action="store_true",
                    help="without reseeding: add the standard plain-language discharge guide "
                         "to approved care plans that have none (also done by --assign-doctors)")
    args = ap.parse_args()
    print("database:", engine.url.render_as_string(hide_password=True).split("@")[-1])
    with SessionLocal() as session:
        if args.assign_doctors or args.fill_guides:
            out = {}
            if args.assign_doctors:
                out["doctors_created"] = ensure_dept_doctors(session)
                out["stays_reassigned"] = assign_department_doctors(session)
            out["guides_added"] = fill_missing_guides(session)
            session.commit()
            print(out)
            raise SystemExit(0)
        if args.reset:
            print("cleared:", reset_demo_data(session, args.confirm_db))
        print(seed_demo(session))
