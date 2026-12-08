"""SQLAlchemy models: PRD core tables + Tier-1 tables from spec §9.3.

Conventions
- All timestamps are UTC, timezone-aware (UTCDateTime) and default to clock.now().
- Spec arrays (purposes[], symptoms[] ...) are JSON so models run on SQLite and Postgres.
- Every patient/encounter row carries `is_synthetic` (F02).
"""
from __future__ import annotations

import datetime as dt
import enum

from sqlalchemy import (
    DDL,
    JSON,
    Boolean,
    CheckConstraint,
    DateTime,
    Enum,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    String,
    Text,
    TypeDecorator,
    UniqueConstraint,
    event,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app import clock
from app.db import Base


class UTCDateTime(TypeDecorator):
    """Stores UTC; always returns timezone-aware UTC (SQLite drops tzinfo)."""

    impl = DateTime(timezone=True)
    cache_ok = True

    def process_bind_param(self, value, dialect):
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("naive datetime; use app.clock.now()")
        return value.astimezone(dt.UTC)

    def process_result_value(self, value, dialect):
        if value is None:
            return None
        return value.replace(tzinfo=dt.UTC) if value.tzinfo is None else value.astimezone(dt.UTC)


def _now() -> dt.datetime:
    return clock.now()


def _enum(e: type[enum.Enum]) -> Enum:
    return Enum(e, native_enum=False, length=40, validate_strings=True)


# ------------------------------------------------------------------ enums
class Role(enum.StrEnum):
    """Five roles. "clinician" is shown as Doctor in the UI."""

    ADMIN = "admin"
    FRONT_DESK = "front_desk"
    CLINICIAN = "clinician"
    COORDINATOR = "coordinator"
    LEADER = "leader"


class Readiness(enum.StrEnum):
    NOT_ASSESSED = "NOT_ASSESSED"  # shown as "Pending assessment"
    FIT_FOR_DISCHARGE = "FIT_FOR_DISCHARGE"
    DISCHARGE_POSTPONED = "DISCHARGE_POSTPONED"
    NOT_FIT_FOR_DISCHARGE = "NOT_FIT_FOR_DISCHARGE"


class InterventionStatus(enum.StrEnum):
    RECOMMENDED = "RECOMMENDED"
    AWAITING_APPROVAL = "AWAITING_APPROVAL"
    APPROVED = "APPROVED"
    ASSIGNED = "ASSIGNED"
    IN_PROGRESS = "IN_PROGRESS"
    COMPLETED = "COMPLETED"
    CANCELLED = "CANCELLED"
    REJECTED = "REJECTED"
    ESCALATED = "ESCALATED"
    # "Overdue" is derived (due_at passed, not terminal); never stored as completed.


class EncounterStatus(enum.StrEnum):
    ADMITTED = "ADMITTED"
    DISCHARGED = "DISCHARGED"


class ReviewStatus(enum.StrEnum):
    PENDING = "PENDING"
    APPROVED = "APPROVED"
    REJECTED = "REJECTED"
    MODIFIED = "MODIFIED"


class MessageStatus(enum.StrEnum):
    PENDING = "PENDING"
    SENDING = "SENDING"
    SENT = "SENT"
    DELIVERED = "DELIVERED"
    READ = "READ"
    FAILED = "FAILED"
    CANCELLED_CONSENT = "CANCELLED_CONSENT"
    CANCELLED_OTHER = "CANCELLED_OTHER"


class TriageColour(enum.StrEnum):
    GREEN = "GREEN"
    AMBER = "AMBER"
    RED = "RED"


class EscalationStatus(enum.StrEnum):
    OPEN = "OPEN"
    ACKNOWLEDGED = "ACKNOWLEDGED"
    ASSESSED = "ASSESSED"
    RESOLVED = "RESOLVED"
    TIMED_OUT = "TIMED_OUT"


class ItemStatus(enum.StrEnum):
    NOT_STARTED = "NOT_STARTED"
    DONE = "DONE"
    NA = "NA"
    BLOCKED = "BLOCKED"


class TaskStatus(enum.StrEnum):
    OPEN = "OPEN"
    DONE = "DONE"
    SKIPPED = "SKIPPED"
    CANCELLED = "CANCELLED"


class OutcomeStatus(enum.StrEnum):
    UNKNOWN = "UNKNOWN"
    READMITTED_30D = "READMITTED_30D"
    NOT_READMITTED_30D = "NOT_READMITTED_30D"


# ------------------------------------------------------------------ PRD core
class Department(Base):
    __tablename__ = "departments"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(80), unique=True)
    description: Mapped[str | None] = mapped_column(String(300))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    # Capacity and cost assumptions used by Leadership's bed/cost estimator
    bed_count: Mapped[int | None] = mapped_column(Integer)
    readmission_cost: Mapped[float | None] = mapped_column(Float)  # per readmission, INR
    avg_readmission_los: Mapped[float | None] = mapped_column(Float)  # days


class User(Base):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(200), unique=True, index=True)
    username: Mapped[str] = mapped_column(String(40), unique=True, index=True)
    first_name: Mapped[str | None] = mapped_column(String(60))
    last_name: Mapped[str | None] = mapped_column(String(60))
    full_name: Mapped[str] = mapped_column(String(120))
    password_hash: Mapped[str] = mapped_column(String(200))
    # Set when an admin issues a temporary password; cleared when the user sets their own.
    must_change_password: Mapped[bool] = mapped_column(Boolean, default=False)
    temp_password_expires_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    password_changed_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    role: Mapped[Role] = mapped_column(_enum(Role))
    department_id: Mapped[int | None] = mapped_column(ForeignKey("departments.id"))
    is_senior: Mapped[bool] = mapped_column(Boolean, default=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    # First-login guided tour: set when the user finishes or skips it (per user, any device)
    tour_completed_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)
    department: Mapped[Department | None] = relationship()


class Patient(Base):
    __tablename__ = "patients"
    id: Mapped[int] = mapped_column(primary_key=True)
    mrn: Mapped[str] = mapped_column(String(40), unique=True, index=True)  # e.g. P1024
    full_name: Mapped[str] = mapped_column(String(120))
    sex: Mapped[str | None] = mapped_column(String(20))
    age_band: Mapped[str | None] = mapped_column(String(20))
    phone_e164: Mapped[str | None] = mapped_column(String(20))
    preferred_language: Mapped[str] = mapped_column(String(8), default="en")
    is_synthetic: Mapped[bool] = mapped_column(Boolean, default=True)
    # Aadhaar is never stored: a keyed one-way fingerprint for matching + last 4 to display
    aadhaar_hash: Mapped[str | None] = mapped_column(String(64), unique=True, index=True)
    aadhaar_last4: Mapped[str | None] = mapped_column(String(4))
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)
    encounters: Mapped[list[Encounter]] = relationship(back_populates="patient")


class Encounter(Base):
    """One admission. Raw UCI-style clinical inputs live here so scoring uses one path."""

    __tablename__ = "encounters"
    id: Mapped[int] = mapped_column(primary_key=True)
    patient_id: Mapped[int] = mapped_column(ForeignKey("patients.id"), index=True)
    department_id: Mapped[int] = mapped_column(ForeignKey("departments.id"), index=True)
    encounter_code: Mapped[str | None] = mapped_column(String(20), unique=True)  # ENC1024
    attending_clinician_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    assigned_coordinator_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    # When the coordinator was (last) assigned: orders the coordinator's patient list
    coordinator_assigned_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    # Day-30 close of the follow-up plan: completed | lost_to_follow_up (readmission closes
    # it automatically as "readmitted")
    follow_up_closed_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    follow_up_closed_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    follow_up_closure: Mapped[str | None] = mapped_column(String(30))
    follow_up_closure_note: Mapped[str | None] = mapped_column(Text)
    ward: Mapped[str | None] = mapped_column(String(40))
    bed_number: Mapped[str | None] = mapped_column(String(20))
    discharge_disposition: Mapped[str | None] = mapped_column(String(60))
    # 30-day readmission intake (Front Desk)
    is_readmission: Mapped[bool] = mapped_column(Boolean, default=False)
    readmission_of_id: Mapped[int | None] = mapped_column(ForeignKey("encounters.id"))
    high_priority: Mapped[bool] = mapped_column(Boolean, default=False)
    # Doctor's on-demand "Evaluate for discharge"
    evaluated_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    evaluated_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    source_encounter_ref: Mapped[str | None] = mapped_column(String(40))
    status: Mapped[EncounterStatus] = mapped_column(
        _enum(EncounterStatus), default=EncounterStatus.ADMITTED)
    readiness: Mapped[Readiness] = mapped_column(_enum(Readiness), default=Readiness.NOT_ASSESSED)
    readiness_reason: Mapped[str | None] = mapped_column(Text)
    admitted_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)
    discharged_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    # Raw model inputs (spec §7.2); None = not yet known at this stage
    age: Mapped[str | None] = mapped_column(String(20))
    gender: Mapped[str | None] = mapped_column(String(20))
    admission_type_id: Mapped[int | None] = mapped_column(Integer)
    admission_source_id: Mapped[int | None] = mapped_column(Integer)
    time_in_hospital: Mapped[int | None] = mapped_column(Integer)
    num_lab_procedures: Mapped[int | None] = mapped_column(Integer)
    num_procedures: Mapped[int | None] = mapped_column(Integer)
    num_medications: Mapped[int | None] = mapped_column(Integer)
    number_outpatient: Mapped[int | None] = mapped_column(Integer)
    number_emergency: Mapped[int | None] = mapped_column(Integer)
    number_inpatient: Mapped[int | None] = mapped_column(Integer)
    diag_1: Mapped[str | None] = mapped_column(String(10))
    diag_2: Mapped[str | None] = mapped_column(String(10))
    diag_3: Mapped[str | None] = mapped_column(String(10))
    number_diagnoses: Mapped[int | None] = mapped_column(Integer)
    max_glu_serum: Mapped[str | None] = mapped_column(String(10))
    A1Cresult: Mapped[str | None] = mapped_column(String(10))
    change: Mapped[str | None] = mapped_column(String(4))
    diabetesMed: Mapped[str | None] = mapped_column(String(4))
    insulin: Mapped[str | None] = mapped_column(String(10))
    medications_json: Mapped[dict | None] = mapped_column(JSON)  # 23 UCI med columns (U05)
    # Prior-year visit counts came (partly) from ABHA records under this consent
    abha_consent_id: Mapped[int | None] = mapped_column(ForeignKey("abha_consents.id"))
    is_synthetic: Mapped[bool] = mapped_column(Boolean, default=True)
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)
    patient: Mapped[Patient] = relationship(back_populates="encounters")
    department: Mapped[Department] = relationship()


class RiskPrediction(Base):
    __tablename__ = "risk_predictions"
    id: Mapped[int] = mapped_column(primary_key=True)
    encounter_id: Mapped[int] = mapped_column(ForeignKey("encounters.id"), index=True)
    prediction_stage: Mapped[str] = mapped_column(String(30), default="PRE_DISCHARGE")
    probability: Mapped[float] = mapped_column(Float)
    raw_score: Mapped[float] = mapped_column(Float)
    times_baseline: Mapped[float] = mapped_column(Float)
    band: Mapped[str] = mapped_column(String(10))
    model_version: Mapped[str] = mapped_column(String(40))
    explainer: Mapped[str | None] = mapped_column(String(10))
    drivers_json: Mapped[list | None] = mapped_column(JSON)
    confidence_json: Mapped[dict | None] = mapped_column(JSON)
    medication_flags_json: Mapped[list | None] = mapped_column(JSON)
    is_latest: Mapped[bool] = mapped_column(Boolean, default=True, index=True)
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)


class CarePlan(Base):
    """PRD `intervention_plans`."""

    __tablename__ = "care_plans"
    id: Mapped[int] = mapped_column(primary_key=True)
    encounter_id: Mapped[int] = mapped_column(ForeignKey("encounters.id"), index=True)
    prediction_id: Mapped[int | None] = mapped_column(ForeignKey("risk_predictions.id"))
    version: Mapped[int] = mapped_column(Integer, default=1)
    actions_json: Mapped[list] = mapped_column(JSON)  # snapshot of actions at this version
    status: Mapped[ReviewStatus] = mapped_column(_enum(ReviewStatus), default=ReviewStatus.PENDING)
    is_current: Mapped[bool] = mapped_column(Boolean, default=True)
    clinician_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    clinician_comments: Mapped[str | None] = mapped_column(Text)
    approved_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    # What the rules/AI suggested (for the clinician agreement metric)
    suggested_actions_json: Mapped[list | None] = mapped_column(JSON)
    approved_with_changes: Mapped[bool | None] = mapped_column(Boolean)
    # Plain-language discharge guide: AI draft, then the doctor's approved text
    guide_text: Mapped[str | None] = mapped_column(Text)
    guide_language: Mapped[str] = mapped_column(String(8), default="en")
    guide_ai_drafted: Mapped[bool] = mapped_column(Boolean, default=False)
    translations_json: Mapped[dict | None] = mapped_column(JSON)  # {lang: text}
    report_summary: Mapped[str | None] = mapped_column(Text)  # AI summary of uploaded reports
    citations_json: Mapped[list | None] = mapped_column(JSON)  # guideline passages used
    llm_model: Mapped[str | None] = mapped_column(String(60))  # None = rules only
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)


class Intervention(Base):
    """PRD `interventions`: one care activity in a plan."""

    __tablename__ = "interventions"
    id: Mapped[int] = mapped_column(primary_key=True)
    plan_id: Mapped[int] = mapped_column(ForeignKey("care_plans.id"), index=True)
    encounter_id: Mapped[int] = mapped_column(ForeignKey("encounters.id"), index=True)
    intervention_type: Mapped[str] = mapped_column(String(40))
    description: Mapped[str] = mapped_column(String(300))
    rationale: Mapped[str | None] = mapped_column(String(300))  # driver / rule that produced it
    due_offset_days: Mapped[int] = mapped_column(Integer, default=2)  # days after discharge
    assigned_coordinator_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    due_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, index=True)
    scheduled_for: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)  # "Scheduled" step
    status: Mapped[InterventionStatus] = mapped_column(
        _enum(InterventionStatus), default=InterventionStatus.AWAITING_APPROVAL, index=True)
    completed_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    coordinator_comments: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)
    updated_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)


class ClinicalReview(Base):
    __tablename__ = "clinical_reviews"
    id: Mapped[int] = mapped_column(primary_key=True)
    encounter_id: Mapped[int] = mapped_column(ForeignKey("encounters.id"), index=True)
    plan_id: Mapped[int | None] = mapped_column(ForeignKey("care_plans.id"))
    status: Mapped[ReviewStatus] = mapped_column(_enum(ReviewStatus), default=ReviewStatus.PENDING)
    reason_code: Mapped[str | None] = mapped_column(String(40))
    comment: Mapped[str | None] = mapped_column(Text)
    reviewer_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    brief_opened_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    decided_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)


class FollowUpRecord(Base):
    __tablename__ = "follow_up_records"
    id: Mapped[int] = mapped_column(primary_key=True)
    encounter_id: Mapped[int] = mapped_column(ForeignKey("encounters.id"), index=True)
    task_id: Mapped[int | None] = mapped_column(ForeignKey("tasks.id"))
    intervention_id: Mapped[int | None] = mapped_column(ForeignKey("interventions.id"))
    call_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    attempt_number: Mapped[int] = mapped_column(Integer, default=1)
    contact_successful: Mapped[bool] = mapped_column(Boolean, default=False)
    patient_feedback: Mapped[str | None] = mapped_column(Text)
    symptoms: Mapped[list | None] = mapped_column(JSON)
    next_action: Mapped[str | None] = mapped_column(String(200))
    next_follow_up_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    escalation_id: Mapped[int | None] = mapped_column(ForeignKey("escalations.id"))
    outcome: Mapped[str] = mapped_column(String(40))
    fields_json: Mapped[dict | None] = mapped_column(JSON)
    note: Mapped[str | None] = mapped_column(Text)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)


class Outcome(Base):
    __tablename__ = "outcomes"
    id: Mapped[int] = mapped_column(primary_key=True)
    encounter_id: Mapped[int] = mapped_column(ForeignKey("encounters.id"), unique=True)
    status: Mapped[OutcomeStatus] = mapped_column(
        _enum(OutcomeStatus), default=OutcomeStatus.UNKNOWN)
    verified_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    verified_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    is_simulated: Mapped[bool] = mapped_column(Boolean, default=True)


class AuditLog(Base):
    """Hash-chained (U11): hash = SHA-256(prev_hash + canonical_json(event))."""

    __tablename__ = "audit_logs"
    id: Mapped[int] = mapped_column(primary_key=True)
    at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)
    actor_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    actor_role: Mapped[str | None] = mapped_column(String(20))
    action: Mapped[str] = mapped_column(String(60), index=True)
    entity: Mapped[str] = mapped_column(String(40))
    entity_id: Mapped[str | None] = mapped_column(String(40))
    data_json: Mapped[dict | None] = mapped_column(JSON)
    prev_hash: Mapped[str] = mapped_column(String(64))
    hash: Mapped[str] = mapped_column(String(64), unique=True)


# ------------------------------------------------------------------ Tier-1 additions (§9.3)
class Consent(Base):
    __tablename__ = "consents"
    id: Mapped[int] = mapped_column(primary_key=True)
    patient_id: Mapped[int] = mapped_column(ForeignKey("patients.id"), index=True)
    channel: Mapped[str] = mapped_column(String(20))
    language: Mapped[str] = mapped_column(String(8), default="en")
    purposes: Mapped[list] = mapped_column(JSON)  # reminders, checkins, medicine_image
    caregiver_contact_id: Mapped[int | None] = mapped_column(Integer)
    # signed_form | verbal_witnessed | patient_initiated
    method: Mapped[str] = mapped_column(String(30))
    granted_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)
    granted_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    revoked_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)


class MessageTemplate(Base):
    __tablename__ = "message_templates"
    __table_args__ = (UniqueConstraint("key", "language"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(String(40))
    language: Mapped[str] = mapped_column(String(8))
    category: Mapped[str] = mapped_column(String(20), default="utility")
    body: Mapped[str] = mapped_column(Text)
    buttons_json: Mapped[list | None] = mapped_column(JSON)
    reviewed_by: Mapped[str | None] = mapped_column(String(120))
    reviewed_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)


class ScheduledMessage(Base):
    __tablename__ = "scheduled_messages"
    id: Mapped[int] = mapped_column(primary_key=True)
    encounter_id: Mapped[int] = mapped_column(ForeignKey("encounters.id"), index=True)
    patient_id: Mapped[int] = mapped_column(ForeignKey("patients.id"), index=True)
    channel: Mapped[str] = mapped_column(String(20))
    template_key: Mapped[str] = mapped_column(String(40))
    language: Mapped[str] = mapped_column(String(8))
    params_json: Mapped[dict | None] = mapped_column(JSON)
    send_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, index=True)
    status: Mapped[MessageStatus] = mapped_column(
        _enum(MessageStatus), default=MessageStatus.PENDING, index=True)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    idempotency_key: Mapped[str] = mapped_column(String(120), unique=True)
    provider_message_id: Mapped[str | None] = mapped_column(String(120), index=True)
    last_error: Mapped[str | None] = mapped_column(Text)
    sent_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)


class MessageEvent(Base):
    __tablename__ = "message_events"
    id: Mapped[int] = mapped_column(primary_key=True)
    provider_message_id: Mapped[str] = mapped_column(String(120), unique=True)
    channel: Mapped[str] = mapped_column(String(20))
    direction: Mapped[str] = mapped_column(String(10))  # inbound | outbound | status
    type: Mapped[str] = mapped_column(String(30))
    patient_id: Mapped[int | None] = mapped_column(ForeignKey("patients.id"), index=True)
    encounter_id: Mapped[int | None] = mapped_column(ForeignKey("encounters.id"), index=True)
    body: Mapped[str | None] = mapped_column(Text)
    payload_json: Mapped[dict | None] = mapped_column(JSON)
    status: Mapped[str | None] = mapped_column(String(20))
    received_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)


class TriageRuleSet(Base):
    __tablename__ = "triage_rules"
    id: Mapped[int] = mapped_column(primary_key=True)
    version: Mapped[str] = mapped_column(String(20), unique=True)
    rule_json: Mapped[dict] = mapped_column(JSON)
    approved_by: Mapped[str | None] = mapped_column(String(120))
    approved_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    status: Mapped[str] = mapped_column(String(20), default="ACTIVE")


class CheckIn(Base):
    __tablename__ = "checkins"
    id: Mapped[int] = mapped_column(primary_key=True)
    encounter_id: Mapped[int] = mapped_column(ForeignKey("encounters.id"), index=True)
    outbound_message_id: Mapped[int | None] = mapped_column(ForeignKey("scheduled_messages.id"))
    inbound_event_id: Mapped[int | None] = mapped_column(ForeignKey("message_events.id"))
    answer: Mapped[str | None] = mapped_column(String(20))  # BETTER | SAME | WORSE | TEXT
    symptoms: Mapped[list | None] = mapped_column(JSON)
    colour: Mapped[TriageColour | None] = mapped_column(_enum(TriageColour))
    rule_version: Mapped[str | None] = mapped_column(String(20))
    stage: Mapped[str] = mapped_column(String(20), default="AWAIT_ANSWER")
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)
    completed_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)


class Escalation(Base):
    __tablename__ = "escalations"
    id: Mapped[int] = mapped_column(primary_key=True)
    encounter_id: Mapped[int] = mapped_column(ForeignKey("encounters.id"), index=True)
    source: Mapped[str] = mapped_column(String(30))  # checkin | coordinator | system
    source_ref: Mapped[str | None] = mapped_column(String(40))
    reported_concern: Mapped[str | None] = mapped_column(Text)  # original report, never edited
    raised_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    resolution_note: Mapped[str | None] = mapped_column(Text)
    severity: Mapped[TriageColour] = mapped_column(_enum(TriageColour))
    status: Mapped[EscalationStatus] = mapped_column(
        _enum(EscalationStatus), default=EscalationStatus.OPEN, index=True)
    opened_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)
    ack_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    ack_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    sla_ack_minutes: Mapped[int] = mapped_column(Integer)
    level: Mapped[int] = mapped_column(Integer, default=1)
    assessment_json: Mapped[dict | None] = mapped_column(JSON)
    resolved_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)


class Notification(Base):
    __tablename__ = "notifications"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True)
    role: Mapped[str | None] = mapped_column(String(20))
    department_id: Mapped[int | None] = mapped_column(ForeignKey("departments.id"))
    kind: Mapped[str] = mapped_column(String(40))
    title: Mapped[str] = mapped_column(String(200))
    ref: Mapped[str | None] = mapped_column(String(60))
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)
    read_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)


class ReadinessItem(Base):
    __tablename__ = "readiness_items"
    __table_args__ = (UniqueConstraint("encounter_id", "item_key"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    encounter_id: Mapped[int] = mapped_column(ForeignKey("encounters.id"), index=True)
    item_key: Mapped[str] = mapped_column(String(40))
    mandatory: Mapped[bool] = mapped_column(Boolean, default=True)
    status: Mapped[ItemStatus] = mapped_column(_enum(ItemStatus), default=ItemStatus.NOT_STARTED)
    owner_role: Mapped[str] = mapped_column(String(20))
    done_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    done_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    auto: Mapped[bool] = mapped_column(Boolean, default=False)
    note: Mapped[str | None] = mapped_column(Text)


class Task(Base):
    __tablename__ = "tasks"
    id: Mapped[int] = mapped_column(primary_key=True)
    encounter_id: Mapped[int] = mapped_column(ForeignKey("encounters.id"), index=True)
    type: Mapped[str] = mapped_column(String(40))  # call, medicine_support, phone_follow_up ...
    title: Mapped[str] = mapped_column(String(200))
    due_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, index=True)
    minutes: Mapped[int] = mapped_column(Integer, default=10)
    priority_points: Mapped[float] = mapped_column(Float, default=0)
    status: Mapped[TaskStatus] = mapped_column(
        _enum(TaskStatus), default=TaskStatus.OPEN, index=True)
    assigned_to: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    source_ref: Mapped[str | None] = mapped_column(String(60))
    skip_reason: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)
    completed_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)


class Touchpoint(Base):
    __tablename__ = "touchpoints"
    __table_args__ = (UniqueConstraint("encounter_id", "day_offset", "kind"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    encounter_id: Mapped[int] = mapped_column(ForeignKey("encounters.id"), index=True)
    day_offset: Mapped[int] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(String(20))  # checkin | call
    status: Mapped[str] = mapped_column(String(20), default="PLANNED")


class Appointment(Base):
    """Either a post-discharge follow-up for an admitted patient (encounter_id set, booked
    by the care team) or a check-up booked by the Front Desk for a caller who is not yet a
    patient (source "phone_booking": caller name, phone and department instead)."""

    __tablename__ = "appointments"
    id: Mapped[int] = mapped_column(primary_key=True)
    encounter_id: Mapped[int | None] = mapped_column(ForeignKey("encounters.id"), index=True)
    starts_at: Mapped[dt.datetime] = mapped_column(UTCDateTime)
    location: Mapped[str | None] = mapped_column(String(120))
    # BOOKED | COMPLETED | MISSED | CANCELLED
    status: Mapped[str] = mapped_column(String(20), default="BOOKED")
    is_synthetic: Mapped[bool] = mapped_column(Boolean, default=True)
    source: Mapped[str] = mapped_column(String(20), default="follow_up")  # | phone_booking
    caller_name: Mapped[str | None] = mapped_column(String(120))
    caller_phone: Mapped[str | None] = mapped_column(String(20))
    department_id: Mapped[int | None] = mapped_column(ForeignKey("departments.id"))
    reason: Mapped[str | None] = mapped_column(String(200))
    booked_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True)
    created_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime, default=_now)


class SimClock(Base):
    __tablename__ = "sim_clock"
    id: Mapped[int] = mapped_column(primary_key=True)
    offset_seconds: Mapped[float] = mapped_column(Float, default=0)
    updated_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    updated_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)


class ClinicalReport(Base):
    """Lab report or clinical note uploaded by Front Desk (PDF or text). Text is extracted
    and split into passages for retrieval."""

    __tablename__ = "clinical_reports"
    id: Mapped[int] = mapped_column(primary_key=True)
    patient_id: Mapped[int] = mapped_column(ForeignKey("patients.id"), index=True)
    encounter_id: Mapped[int | None] = mapped_column(ForeignKey("encounters.id"), index=True)
    kind: Mapped[str] = mapped_column(String(20), default="lab")  # lab | clinical_note | other
    filename: Mapped[str] = mapped_column(String(200))
    content_type: Mapped[str] = mapped_column(String(80))
    size_bytes: Mapped[int] = mapped_column(Integer)
    data: Mapped[bytes] = mapped_column(LargeBinary)
    text: Mapped[str | None] = mapped_column(Text)
    chunk_count: Mapped[int] = mapped_column(Integer, default=0)
    uploaded_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)


class GuidelineDoc(Base):
    """Hospital protocol/guideline uploaded by Admin; the AI may only cite these."""

    __tablename__ = "guideline_docs"
    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(200))
    filename: Mapped[str] = mapped_column(String(200))
    content_type: Mapped[str] = mapped_column(String(80))
    size_bytes: Mapped[int] = mapped_column(Integer)
    data: Mapped[bytes] = mapped_column(LargeBinary)
    text: Mapped[str | None] = mapped_column(Text)
    chunk_count: Mapped[int] = mapped_column(Integer, default=0)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    uploaded_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)


class KnowledgeChunk(Base):
    """Searchable passage from a guideline or a patient's report."""

    __tablename__ = "knowledge_chunks"
    id: Mapped[int] = mapped_column(primary_key=True)
    source_type: Mapped[str] = mapped_column(String(20), index=True)  # guideline | report
    source_id: Mapped[int] = mapped_column(Integer, index=True)
    patient_id: Mapped[int | None] = mapped_column(Integer, index=True)  # reports only
    idx: Mapped[int] = mapped_column(Integer)
    text: Mapped[str] = mapped_column(Text)


class EmailLog(Base):
    """Delivery record for outgoing email. The message body is never stored
    (it can contain a temporary password)."""

    __tablename__ = "email_log"
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), index=True)
    to_addr: Mapped[str] = mapped_column(String(200))
    kind: Mapped[str] = mapped_column(String(40))  # account_created | credentials_resent
    subject: Mapped[str] = mapped_column(String(200))
    status: Mapped[str] = mapped_column(String(20))  # SENT | FAILED | LOGGED
    error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)


class AppSetting(Base):
    """Key-value settings, e.g. saved band thresholds (U07) and plan weights (U25)."""

    __tablename__ = "app_settings"
    key: Mapped[str] = mapped_column(String(60), primary_key=True)
    value_json: Mapped[dict] = mapped_column(JSON)
    updated_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    updated_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)


# ------------------------------------------------------------------ staff assistant (chatbot)
ASSISTANT_NO_UPDATE_SQLITE = (
    "CREATE TRIGGER IF NOT EXISTS assistant_messages_append_only "
    "BEFORE UPDATE ON assistant_messages "
    "BEGIN SELECT RAISE(ABORT, 'assistant_messages is append-only'); END")
ASSISTANT_NO_UPDATE_PG = [
    "CREATE OR REPLACE FUNCTION assistant_messages_append_only() RETURNS trigger AS $$ "
    "BEGIN RAISE EXCEPTION 'assistant_messages is append-only'; END; $$ LANGUAGE plpgsql",
    "DROP TRIGGER IF EXISTS assistant_messages_append_only ON assistant_messages",
    "CREATE TRIGGER assistant_messages_append_only BEFORE UPDATE ON assistant_messages "
    "FOR EACH ROW EXECUTE FUNCTION assistant_messages_append_only()",
]


class AssistantMessage(Base):
    """One chat turn with the staff assistant. Append-only at database level (trigger).

    `content` is stored with phone numbers, Aadhaar numbers and emails masked.
    CHECK constraints keep sender/mode to known values and cap content length.
    """

    __tablename__ = "assistant_messages"
    __table_args__ = (
        CheckConstraint("sender IN ('user', 'assistant')", name="ck_assistant_sender"),
        CheckConstraint("mode IN ('ai', 'rules', 'blocked')", name="ck_assistant_mode"),
        CheckConstraint("length(content) BETWEEN 1 AND 4000", name="ck_assistant_content_len"),
        Index("ix_assistant_user_time", "user_id", "created_at"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    conversation_id: Mapped[str] = mapped_column(String(36), index=True)
    sender: Mapped[str] = mapped_column(String(10))
    content: Mapped[str] = mapped_column(Text)
    mode: Mapped[str] = mapped_column(String(10))
    tools_json: Mapped[list | None] = mapped_column(JSON)  # tools run + encounter ids referenced
    guardrails_json: Mapped[list | None] = mapped_column(JSON)  # guardrails that fired
    links_json: Mapped[list | None] = mapped_column(JSON)
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)


# ------------------------------------------------------------------ ABHA (ABDM)
class AbhaProfile(Base):
    """A verified ABHA account (linked by OTP, or created with Aadhaar OTP).

    Created before the admission is saved (patient_id empty) and attached on admit.
    The Aadhaar number is never stored here either.
    """

    __tablename__ = "abha_profiles"
    id: Mapped[int] = mapped_column(primary_key=True)
    patient_id: Mapped[int | None] = mapped_column(ForeignKey("patients.id"), unique=True)
    abha_number: Mapped[str] = mapped_column(String(17), unique=True)  # 91-1234-5678-9012
    abha_address: Mapped[str | None] = mapped_column(String(80), unique=True)  # name@sbx
    full_name: Mapped[str] = mapped_column(String(120))
    gender: Mapped[str | None] = mapped_column(String(20))
    year_of_birth: Mapped[int | None] = mapped_column(Integer)
    mobile_masked: Mapped[str | None] = mapped_column(String(20))
    source: Mapped[str] = mapped_column(String(10))  # linked | created
    kyc_verified: Mapped[bool] = mapped_column(Boolean, default=False)
    # Simulator only: which Aadhaar fingerprint owns this ABHA (one ABHA per Aadhaar)
    sim_aadhaar_hash: Mapped[str | None] = mapped_column(String(64), index=True)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)


class AbhaTxn(Base):
    """One OTP transaction (link, create or consent approval). Single use, 10 minutes."""

    __tablename__ = "abha_txns"
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    kind: Mapped[str] = mapped_column(String(10))  # link | create | consent
    ref: Mapped[str | None] = mapped_column(String(80))
    otp_hash: Mapped[str] = mapped_column(String(64))
    payload_json: Mapped[dict | None] = mapped_column(JSON)
    attempts: Mapped[int] = mapped_column(Integer, default=0)
    expires_at: Mapped[dt.datetime] = mapped_column(UTCDateTime)
    used_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    created_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))


class AbhaConsent(Base):
    """Health-information consent (ABDM consent artefact): purpose, record types, period,
    expiry and the date fetched records are erased."""

    __tablename__ = "abha_consents"
    id: Mapped[int] = mapped_column(primary_key=True)
    profile_id: Mapped[int] = mapped_column(ForeignKey("abha_profiles.id"), index=True)
    patient_id: Mapped[int | None] = mapped_column(ForeignKey("patients.id"), index=True)
    purpose: Mapped[str] = mapped_column(String(20), default="CAREMGT")
    hi_types: Mapped[list] = mapped_column(JSON)
    date_from: Mapped[dt.datetime] = mapped_column(UTCDateTime)
    date_to: Mapped[dt.datetime] = mapped_column(UTCDateTime)
    expires_at: Mapped[dt.datetime] = mapped_column(UTCDateTime)
    erase_at: Mapped[dt.datetime] = mapped_column(UTCDateTime)
    status: Mapped[str] = mapped_column(String(12), default="REQUESTED")
    requested_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"))
    requested_at: Mapped[dt.datetime] = mapped_column(UTCDateTime, default=_now)
    decided_at: Mapped[dt.datetime | None] = mapped_column(UTCDateTime)
    # Derived counts for the model; kept after the raw records are erased
    summary_json: Mapped[dict | None] = mapped_column(JSON)


class AbhaRecord(Base):
    """One health record received under a consent. Erased at the consent's erase_at."""

    __tablename__ = "abha_records"
    id: Mapped[int] = mapped_column(primary_key=True)
    consent_id: Mapped[int] = mapped_column(ForeignKey("abha_consents.id"), index=True)
    profile_id: Mapped[int] = mapped_column(ForeignKey("abha_profiles.id"), index=True)
    hi_type: Mapped[str] = mapped_column(String(30))  # DischargeSummary, OPConsultation, ...
    encounter_class: Mapped[str | None] = mapped_column(String(10))  # IMP | EMER | AMB
    facility: Mapped[str | None] = mapped_column(String(120))
    record_date: Mapped[dt.datetime] = mapped_column(UTCDateTime)
    title: Mapped[str] = mapped_column(String(200))
    codes: Mapped[list | None] = mapped_column(JSON)  # ICD-9 codes
    data_json: Mapped[dict | None] = mapped_column(JSON)
    erase_at: Mapped[dt.datetime] = mapped_column(UTCDateTime)


event.listen(AssistantMessage.__table__, "after_create",
             DDL(ASSISTANT_NO_UPDATE_SQLITE).execute_if(dialect="sqlite"))
for _stmt in ASSISTANT_NO_UPDATE_PG:
    event.listen(AssistantMessage.__table__, "after_create",
                 DDL(_stmt.replace("%", "%%")).execute_if(dialect="postgresql"))
