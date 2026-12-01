"""Administrator: overview, departments, users, CSV import (F02), readable audit history."""
import csv
import io
import re

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import clock
from app.db import get_db
from app.models import (
    AuditLog,
    Department,
    EmailLog,
    Encounter,
    EncounterStatus,
    Intervention,
    Outcome,
    OutcomeStatus,
    Patient,
    Role,
    User,
)
from app.routes.auth import user_out
from app.security import STAFF, require_role
from app.services import accounts, audit_chain, beds, identity, present, scoring, workflow
from app.services.icd9 import CODE_RE as ICD9_RE
from app.services.icd9 import duplicate_diagnosis

router = APIRouter(tags=["admin"])
ADMIN = require_role(Role.ADMIN)


# ------------------------------------------------------------------ overview
@router.get("/api/admin/overview")
def overview(db: Session = Depends(get_db), _: User = Depends(ADMIN)):
    def count(stmt):
        return db.scalar(select(func.count()).select_from(stmt.subquery()))

    depts = []
    for d in db.scalars(select(Department).order_by(Department.name)):
        encs = select(Encounter).where(Encounter.department_id == d.id)
        depts.append({
            "id": d.id, "name": d.name, "is_active": d.is_active,
            "patients": db.scalar(select(func.count(func.distinct(Encounter.patient_id)))
                                  .where(Encounter.department_id == d.id)),
            "admitted": count(encs.where(Encounter.status == EncounterStatus.ADMITTED)),
            "discharged": count(encs.where(Encounter.status == EncounterStatus.DISCHARGED)),
        })
    outcomes = dict(db.execute(select(Outcome.status, func.count()).group_by(Outcome.status)).all())
    ivs = list(db.scalars(select(Intervention)))
    by_status: dict[str, int] = {}
    for iv in ivs:
        s = workflow.display_status(iv)
        by_status[s] = by_status.get(s, 0) + 1
    return {
        "total_patients": count(select(Patient)),
        "current_admissions": count(select(Encounter).where(
            Encounter.status == EncounterStatus.ADMITTED)),
        "discharges": count(select(Encounter).where(
            Encounter.status == EncounterStatus.DISCHARGED)),
        "departments": depts,
        "readmissions": {
            "verified_readmitted": outcomes.get(OutcomeStatus.READMITTED_30D, 0),
            "verified_not_readmitted": outcomes.get(OutcomeStatus.NOT_READMITTED_30D, 0),
            "unknown": outcomes.get(OutcomeStatus.UNKNOWN, 0),
            "note": "Verified outcomes only; predictions are never counted as readmissions.",
        },
        "interventions": {"total": len(ivs), "by_status": by_status},
        "users": {"total": count(select(User)),
                  "active": count(select(User).where(User.is_active.is_(True)))},
    }


# ------------------------------------------------------------------ departments
class DepartmentIn(BaseModel):
    name: str = Field(min_length=2, max_length=80)
    description: str | None = Field(None, max_length=300)
    is_active: bool = True
    bed_count: int | None = Field(None, ge=0, le=5000)
    readmission_cost: float | None = Field(None, ge=0, le=1e8)  # INR per readmission
    avg_readmission_los: float | None = Field(None, ge=0, le=60)  # days


def _dept_out(db: Session, d: Department) -> dict:
    occupied = db.scalar(select(func.count(Encounter.id)).where(
        Encounter.department_id == d.id, Encounter.status == EncounterStatus.ADMITTED))
    return {
        "id": d.id, "name": d.name, "description": d.description, "is_active": d.is_active,
        "bed_count": d.bed_count, "readmission_cost": d.readmission_cost,
        "avg_readmission_los": d.avg_readmission_los, "occupied_beds": occupied,
        "patients": db.scalar(select(func.count(func.distinct(Encounter.patient_id)))
                              .where(Encounter.department_id == d.id)),
        "staff": db.scalar(select(func.count(User.id)).where(User.department_id == d.id)),
    }


@router.get("/api/departments")
def list_departments(db: Session = Depends(get_db),
                     _: User = Depends(require_role(*STAFF, Role.FRONT_DESK))):
    return [_dept_out(db, d) for d in db.scalars(select(Department).order_by(Department.name))]


@router.post("/api/departments", status_code=201)
def create_department(body: DepartmentIn, db: Session = Depends(get_db),
                      user: User = Depends(ADMIN)):
    if db.scalar(select(Department).where(func.lower(Department.name) == body.name.lower())):
        raise HTTPException(409, {"code": "duplicate", "message": "Department already exists"})
    d = Department(name=body.name.strip(), description=body.description, is_active=body.is_active,
                   bed_count=body.bed_count, readmission_cost=body.readmission_cost,
                   avg_readmission_los=body.avg_readmission_los)
    db.add(d)
    db.flush()
    audit_chain.record(db, user, "department.create", "department", d.id, body.model_dump())
    db.commit()
    return _dept_out(db, d)


@router.put("/api/departments/{dept_id}")
def update_department(dept_id: int, body: DepartmentIn, db: Session = Depends(get_db),
                      user: User = Depends(ADMIN)):
    d = db.get(Department, dept_id)
    if not d:
        raise HTTPException(404, {"code": "not_found", "message": "Department not found"})
    clash = db.scalar(select(Department).where(func.lower(Department.name) == body.name.lower(),
                                               Department.id != dept_id))
    if clash:
        raise HTTPException(409, {"code": "duplicate", "message": "Department name in use"})
    before = {"name": d.name, "description": d.description, "is_active": d.is_active,
              "bed_count": d.bed_count, "readmission_cost": d.readmission_cost,
              "avg_readmission_los": d.avg_readmission_los}
    d.name, d.description, d.is_active = body.name.strip(), body.description, body.is_active
    d.bed_count, d.readmission_cost = body.bed_count, body.readmission_cost
    d.avg_readmission_los = body.avg_readmission_los
    audit_chain.record(db, user, "department.update", "department", d.id,
                       {"before": before, "after": body.model_dump()})
    db.commit()
    return _dept_out(db, d)


# ------------------------------------------------------------------ users
class UserCreate(BaseModel):
    """The admin provides only these; username and temporary password are generated."""

    email: str = Field(min_length=5, max_length=200)
    first_name: str = Field(min_length=1, max_length=60)
    last_name: str = Field(min_length=1, max_length=60)
    role: Role
    department_id: int | None = None
    # Manual delivery (deployed site): the admin may type the temporary password;
    # leave empty to generate one.
    temporary_password: str | None = Field(None, max_length=128)


class ResendIn(BaseModel):
    temporary_password: str | None = Field(None, max_length=128)


def _check_temp(temp: str | None, username: str) -> str | None:
    temp = (temp or "").strip() or None
    if temp:
        problems = accounts.temp_password_problems(temp, username)
        if problems:
            raise HTTPException(422, {"code": "weak_temporary_password",
                                      "message": "Temporary password: " + "; ".join(problems)})
    return temp


class UserUpdate(BaseModel):
    first_name: str = Field(min_length=1, max_length=60)
    last_name: str = Field("", max_length=60)  # optional on edit (some seeded accounts have none)
    role: Role
    department_id: int | None = None
    is_active: bool = True


def _names(first: str, last: str, require_last: bool = True) -> tuple[str, str | None, str]:
    f, last_ = " ".join(first.split()), " ".join(last.split())
    if not any(c.isalpha() for c in f) or (require_last and not any(c.isalpha() for c in last_)):
        raise HTTPException(422, {"code": "bad_name", "message": "Enter a first and last name"})
    return f, last_ or None, f"{f} {last_}".strip()


def _check_dept(db: Session, dept_id: int | None):
    if dept_id is not None and not db.get(Department, dept_id):
        raise HTTPException(422, {"code": "bad_department", "message": "Unknown department"})


def _user_row(u: User) -> dict:
    return {**user_out(u), "is_active": u.is_active,
            "department": u.department.name if u.department else "All departments",
            "password_status": "temporary" if u.must_change_password else "set",
            "temporary_password_expired": accounts.temp_password_expired(u)}


@router.get("/api/users")
def list_users(role: Role | None = None, db: Session = Depends(get_db),
               _: User = Depends(require_role(Role.ADMIN, Role.COORDINATOR, Role.CLINICIAN))):
    q = select(User).order_by(User.role, User.full_name)
    if role:
        q = q.where(User.role == role)
    return [_user_row(u) for u in db.scalars(q)]


@router.post("/api/users", status_code=201)
def create_user(body: UserCreate, db: Session = Depends(get_db), admin: User = Depends(ADMIN)):
    email = body.email.strip().lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise HTTPException(422, {"code": "bad_email", "message": "Enter a valid email"})
    if db.scalar(select(User).where(User.email == email)):
        raise HTTPException(409, {"code": "duplicate", "message": "Email already registered"})
    _check_dept(db, body.department_id)
    first, last, full = _names(body.first_name, body.last_name)
    username = accounts.unique_username(db, first, last)
    temp = _check_temp(body.temporary_password, username)
    u = User(email=email, first_name=first, last_name=last, full_name=full, role=body.role,
             department_id=body.department_id, username=username,
             password_hash="!")  # replaced by issue_credentials below
    db.add(u)
    db.flush()
    db.refresh(u)
    delivery = accounts.issue_credentials(db, u, temp=temp)
    audit_chain.record(db, admin, "user.create", "user", u.id, {
        "email": email, "username": u.username, "role": body.role.value,
        "department_id": body.department_id, "email_status": delivery["email_status"]})
    db.commit()
    return {**_user_row(u), "credentials": delivery}


@router.post("/api/users/{user_id}/resend-credentials")
def resend_credentials(user_id: int, body: ResendIn | None = None,
                       db: Session = Depends(get_db), admin: User = Depends(ADMIN)):
    """New temporary password (emailed, or handed over in manual mode).
    The user must set a new password at next sign-in."""
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(404, {"code": "not_found", "message": "User not found"})
    if u.id == admin.id:
        raise HTTPException(422, {"code": "self_reset",
                                  "message": "Use Change password for your own account"})
    temp = _check_temp(body.temporary_password if body else None, u.username)
    delivery = accounts.issue_credentials(db, u, resent=True, temp=temp)
    audit_chain.record(db, admin, "user.credentials_resent", "user", u.id,
                       {"email_status": delivery["email_status"]})
    db.commit()
    return {**_user_row(u), "credentials": delivery}


@router.put("/api/users/{user_id}")
def update_user(user_id: int, body: UserUpdate, db: Session = Depends(get_db),
                admin: User = Depends(ADMIN)):
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(404, {"code": "not_found", "message": "User not found"})
    if u.id == admin.id and (not body.is_active or body.role != Role.ADMIN):
        raise HTTPException(422, {"code": "self_lockout",
                                  "message": "You cannot deactivate or demote your own account"})
    _check_dept(db, body.department_id)
    first, last, full = _names(body.first_name, body.last_name, require_last=False)
    before = {"full_name": u.full_name, "role": u.role.value, "department_id": u.department_id,
              "is_active": u.is_active}
    u.first_name, u.last_name, u.full_name = first, last, full
    u.role, u.department_id, u.is_active = body.role, body.department_id, body.is_active
    after = {"full_name": full, "role": body.role.value, "department_id": body.department_id,
             "is_active": body.is_active}
    audit_chain.record(db, admin, "user.update", "user", u.id, {"before": before, "after": after})
    db.commit()
    return _user_row(u)


@router.get("/api/email-log")
def email_log(db: Session = Depends(get_db), _: User = Depends(ADMIN)):
    rows = db.scalars(select(EmailLog).order_by(EmailLog.id.desc()).limit(100))
    return [{"id": r.id, "user_id": r.user_id, "to": r.to_addr, "kind": r.kind,
             "subject": r.subject, "status": r.status, "error": r.error,
             "at": present.iso(r.created_at)} for r in rows]


# ------------------------------------------------------------------ CSV import (F02)
REQUIRED = ["mrn", "full_name", "department", "age", "gender", "admission_type_id",
            "admission_source_id", "time_in_hospital", "num_lab_procedures", "num_procedures",
            "num_medications", "number_outpatient", "number_emergency", "number_inpatient",
            "diag_1", "number_diagnoses"]
OPTIONAL = ["aadhaar", "preferred_language", "diag_2", "diag_3", "max_glu_serum", "A1Cresult",
            "change",
            "diabetesMed", "insulin", "is_synthetic", "doctor_username", "coordinator_username",
            "ward", "bed_number"]
FRONT_DESK = require_role(Role.FRONT_DESK)
INT_COLS = ["admission_type_id", "admission_source_id", "time_in_hospital",
            "num_lab_procedures", "num_procedures", "num_medications", "number_outpatient",
            "number_emergency", "number_inpatient", "number_diagnoses"]
TEMPLATE_ROW = {
    "mrn": "P2001", "full_name": "Sample Patient (synthetic)", "department": "Cardiology",
    "age": "[60-70)", "gender": "Female", "admission_type_id": "1", "admission_source_id": "7",
    "time_in_hospital": "5", "num_lab_procedures": "44", "num_procedures": "1",
    "num_medications": "16", "number_outpatient": "0", "number_emergency": "0",
    "number_inpatient": "1", "diag_1": "428", "number_diagnoses": "8",
    "aadhaar": "", "preferred_language": "en", "diag_2": "250.02", "diag_3": "401", "max_glu_serum": "",
    "A1Cresult": ">7", "change": "Ch", "diabetesMed": "Yes", "insulin": "Steady",
    "is_synthetic": "true", "doctor_username": "drrao", "coordinator_username": "coordanita",
    "ward": "", "bed_number": "",  # empty = first vacant bed in the department
}
AGE_RE = re.compile(r"^\[\d{1,2}0-\d{2,3}\)$")


@router.get("/api/patients/import/template", response_class=PlainTextResponse)
def import_template(_: User = Depends(FRONT_DESK)):
    buf = io.StringIO()
    w = csv.DictWriter(buf, fieldnames=REQUIRED + OPTIONAL)
    w.writeheader()
    w.writerow(TEMPLATE_ROW)
    return PlainTextResponse(buf.getvalue(), media_type="text/csv", headers={
        "Content-Disposition": "attachment; filename=careguard_import_template.csv"})


def _validate(row: dict, depts: dict, seen: set, db: Session) -> tuple[dict | None, list[str]]:
    errs = [f"missing {c}" for c in REQUIRED if not (row.get(c) or "").strip()]
    if errs:
        return None, errs
    clean = {k: (v or "").strip() for k, v in row.items() if k}
    for c in INT_COLS:
        try:
            clean[c] = int(clean[c])
            if clean[c] < 0:
                errs.append(f"{c} must be ≥ 0")
        except ValueError:
            errs.append(f"{c} must be a whole number")
    if not AGE_RE.match(clean["age"]):
        errs.append("age must look like [70-80)")
    if clean["gender"] not in ("Male", "Female"):
        errs.append("gender must be Male or Female")
    dept = depts.get(clean["department"].lower())
    if not dept:
        errs.append(f"unknown department '{clean['department']}'")
    elif not dept.is_active:
        errs.append(f"department '{dept.name}' is inactive")
    for c in ("diag_1", "diag_2", "diag_3"):
        v = clean.get(c) or ""
        if v and not ICD9_RE.match(v):
            errs.append(f"{c} '{v}' is not an ICD-9 code such as 428 or 250.02")
    dup = duplicate_diagnosis(clean.get("diag_1"), clean.get("diag_2"), clean.get("diag_3"))
    if dup:
        errs.append(dup)
    aadhaar = identity.clean_aadhaar(clean.get("aadhaar"))
    clean["aadhaar"] = aadhaar
    if aadhaar:
        if not identity.valid_aadhaar(aadhaar):
            errs.append("aadhaar must be 12 digits (never starting with 0 or 1)")
        elif ("aadhaar", aadhaar) in seen:
            errs.append("duplicate aadhaar in file")
        else:
            seen.add(("aadhaar", aadhaar))
            owner = db.scalar(select(Patient).where(
                Patient.aadhaar_hash == identity.fingerprint(aadhaar)))
            if owner:
                errs.append(f"aadhaar already registered to {owner.mrn} "
                            "(use Admit patient for a returning patient)")
    mrn = clean["mrn"]
    if mrn in seen:
        errs.append("duplicate mrn in file")
    elif db.scalar(select(Patient).where(Patient.mrn == mrn)):
        errs.append("mrn already exists (use Admit for a returning patient)")
    seen.add(mrn)
    clean["_dept"] = dept
    for col, role, label in (("doctor_username", Role.CLINICIAN, "doctor"),
                             ("coordinator_username", Role.COORDINATOR, "care coordinator")):
        uname = (clean.get(col) or "").lower()
        clean[f"_{col}"] = None
        if uname:
            u = db.scalar(select(User).where(func.lower(User.username) == uname))
            if not u or u.role != role or not u.is_active:
                errs.append(f"{col} '{uname}' is not an active {label}")
            elif dept and u.department_id and u.department_id != dept.id:
                errs.append(f"{label} '{uname}' works in another department")
            else:
                clean[f"_{col}"] = u
    return (None if errs else clean), errs


@router.post("/api/patients/import")
async def import_csv(file: UploadFile = File(...), score: bool = Query(False),
                     db: Session = Depends(get_db), admin: User = Depends(FRONT_DESK)):
    """Front Desk bulk intake. Risk is scored later by the doctor's Evaluate (score=false)."""
    raw = await file.read()
    if len(raw) > 2_000_000:
        raise HTTPException(413, {"code": "too_large", "message": "File larger than 2 MB"})
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        raise HTTPException(
            422, {"code": "bad_encoding", "message": "File must be UTF-8 CSV"}) from None
    reader = csv.DictReader(io.StringIO(text))
    missing_cols = [c for c in REQUIRED if c not in (reader.fieldnames or [])]
    if missing_cols:
        raise HTTPException(422, {"code": "missing_columns",
                                  "message": "Missing columns: " + ", ".join(missing_cols)})
    depts = {d.name.lower(): d for d in db.scalars(select(Department))}
    seen: set[str] = set()
    accepted, rejected, created = 0, [], []
    for i, row in enumerate(reader, start=2):  # row 1 is the header
        clean, errs = _validate(row, depts, seen, db)
        if errs:
            rejected.append({"row": i, "mrn": (row.get("mrn") or "").strip(), "reasons": errs})
            continue
        try:  # ward/bed from live vacancies; a given bed must be free
            ward, bed = beds.allocate(db, clean["_dept"], clean.get("bed_number"),
                                      clean.get("ward"))
        except HTTPException as exc:
            rejected.append({"row": i, "mrn": clean["mrn"], "reasons": [exc.detail["message"]]})
            continue
        synthetic = clean.get("is_synthetic", "true").lower() not in ("false", "0", "no")
        p = Patient(mrn=clean["mrn"], full_name=clean["full_name"], sex=clean["gender"],
                    age_band=clean["age"],
                    preferred_language=clean.get("preferred_language") or "en",
                    is_synthetic=synthetic)
        identity.attach(p, clean.get("aadhaar"))
        db.add(p)
        db.flush()
        doc, coord = clean["_doctor_username"], clean["_coordinator_username"]
        enc = Encounter(patient_id=p.id, department_id=clean["_dept"].id, is_synthetic=synthetic,
                        attending_clinician_id=doc.id if doc else None,
                        assigned_coordinator_id=coord.id if coord else None,
                        coordinator_assigned_at=clock.now() if coord else None,
                        ward=ward, bed_number=bed,
                        **{c: (clean.get(c) or None) for c in
                           ["age", "gender", "diag_1", "diag_2", "diag_3", "max_glu_serum",
                            "A1Cresult", "change", "diabetesMed", "insulin"]},
                        **{c: clean[c] for c in INT_COLS})
        db.add(enc)
        db.flush()
        enc.encounter_code = f"ENC-{enc.id:05d}"
        if score:
            scoring.score_encounter(db, enc)
        accepted += 1
        created.append(enc.id)
    audit_chain.record(db, admin, "patients.import", "import", None, {
        "filename": file.filename, "accepted": accepted, "rejected": len(rejected)})
    db.commit()
    return {"accepted": accepted, "rejected_count": len(rejected), "rejected": rejected,
            "created_encounter_ids": created, "scored": score}


# ------------------------------------------------------------------ audit history
ACTIVITY = {
    "auth.login": "Signed in", "prediction.score": "Scored readmission risk",
    "prediction.score_batch": "Scored encounters in bulk",
    "settings.bands.update": "Changed risk band thresholds",
    "plan.generate": "Generated intervention plan", "plan.approve": "Approved care plan",
    "plan.reject": "Rejected care plan", "plan.modify": "Modified and approved care plan",
    "plan.activate": "Activated post-discharge activities",
    "encounter.readiness": "Changed discharge readiness",
    "encounter.discharge": "Discharged patient",
    "readiness_item.update": "Updated discharge checklist",
    "intervention.status": "Updated activity status", "intervention.assign": "Assigned activity",
    "followup.record": "Recorded follow-up call", "escalation.raise": "Raised clinical escalation",
    "escalation.acknowledge": "Acknowledged escalation",
    "escalation.resolve": "Resolved escalation", "outcome.record": "Recorded verified outcome",
    "department.create": "Added department", "department.update": "Edited department",
    "user.create": "Added user", "user.update": "Edited user",
    "user.credentials_resent": "Resent sign-in details",
    "user.password_changed": "Changed own password",
    "patients.import": "Imported patients from CSV", "demo.seed": "Loaded demo data",
    "encounter.admit": "Admitted patient", "demo.clock_advance": "Moved Time Machine forward",
    "demo.clock_reset": "Reset Time Machine", "data.reset": "Cleared all data",
    "discharge.handover": "Doctor approved discharge; handed over to coordinator",
    "discharge.confirm": "Coordinator confirmed discharge",
    "ai.code_lookup": "AI suggested ICD-9 codes",
}


@router.get("/api/audit-history")
def audit_history(page: int = Query(1, ge=1), page_size: int = Query(50, ge=1, le=200),
                  action: str | None = None, user_id: int | None = None,
                  db: Session = Depends(get_db), _: User = Depends(ADMIN)):
    q = select(AuditLog)
    if action:
        q = q.where(AuditLog.action == action)
    if user_id:
        q = q.where(AuditLog.actor_id == user_id)
    total = db.scalar(select(func.count()).select_from(q.subquery()))
    rows = db.scalars(q.order_by(AuditLog.id.desc()).offset((page - 1) * page_size)
                      .limit(page_size))
    names = {u.id: u.full_name for u in db.scalars(select(User))}
    items = [{
        "id": r.id, "at": present.iso(r.at), "user": names.get(r.actor_id, "System"),
        "role": r.actor_role, "action": r.action,
        "activity": ACTIVITY.get(r.action, r.action), "entity": r.entity,
        "entity_id": r.entity_id, "details": r.data_json, "hash": r.hash[:12],
    } for r in rows]
    return {"page": page, "page_size": page_size, "total": total, "items": items,
            "actions": sorted(ACTIVITY)}
