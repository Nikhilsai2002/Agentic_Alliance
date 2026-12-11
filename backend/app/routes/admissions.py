"""Front Desk: registration, admissions, doctor/coordinator routing, 30-day readmission
intake, stay updates and clinical report uploads.

Risk is NOT scored here: the doctor triggers "Evaluate for discharge".
"""
import re
from urllib.parse import quote

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app import clock
from app.db import get_db
from app.models import (
    ClinicalReport,
    Consent,
    Department,
    Encounter,
    EncounterStatus,
    Notification,
    Patient,
    Role,
    User,
)
from app.routes.common import get_encounter
from app.security import STAFF, require_role
from app.services import (
    abha,
    audit_chain,
    beds,
    icd9,
    identity,
    knowledge,
    present,
    report_summary,
    scoping,
)
from app.services import lab_feed
from app.services import readmission as readmission_svc

router = APIRouter(tags=["front desk"])
FRONT = (Role.FRONT_DESK,)
ROUTERS = (Role.FRONT_DESK, Role.ADMIN)  # may change assignments
READMIT_WINDOW_DAYS = 30

AGE_BANDS = [f"[{a}-{a + 10})" for a in range(0, 100, 10)]
ICD9_RE = icd9.CODE_RE
CHOICES = {"A1Cresult": {"", "Norm", ">7", ">8"}, "max_glu_serum": {"", "Norm", ">200", ">300"},
           "change": {"Ch", "No"}, "diabetesMed": {"Yes", "No"},
           "insulin": {"No", "Steady", "Up", "Down"}, "gender": {"Male", "Female"},
           "preferred_language": {"en", "hi", "ta", "te", "mr", "bn", "kn", "ml", "gu", "es"}}


EMAIL_PATTERN = r"^$|^[^@\s]+@[^@\s]+\.[^@\s]+$"


def set_email(db: Session, patient: Patient, email: str | None, consent: bool | None,
              user: User) -> None:
    """Update the patient's email and (when stated) their consent to email reminders."""
    if email is not None:
        patient.email = email.strip().lower() or None
    if consent is None or not patient.email:
        return
    latest = db.scalar(select(Consent).where(Consent.patient_id == patient.id,
                                             Consent.channel == "email")
                       .order_by(Consent.granted_at.desc(), Consent.id.desc()).limit(1))
    active = bool(latest and latest.revoked_at is None)
    if consent and not active:
        db.add(Consent(patient_id=patient.id, channel="email", language=patient.preferred_language,
                       purposes=["reminders"], method="front_desk_recorded",
                       granted_at=clock.now(), granted_by=user.id))
    elif not consent and active:
        latest.revoked_at = clock.now()


class AdmissionIn(BaseModel):
    mrn: str | None = Field(None, max_length=40, description="Leave empty to generate")
    full_name: str = Field(min_length=2, max_length=120)
    aadhaar: str = Field(min_length=12, max_length=16, description="12 digits; never stored")
    gender: str
    age: str
    phone_e164: str | None = Field(None, max_length=20)
    email: str | None = Field(None, max_length=200, pattern=EMAIL_PATTERN)
    email_consent: bool = False  # patient agreed to email reminders
    preferred_language: str = "en"
    department_id: int
    ward: str | None = Field(None, max_length=40)
    bed_number: str | None = Field(None, max_length=20)
    attending_clinician_id: int
    assigned_coordinator_id: int | None = None
    admission_type_id: int = Field(ge=1, le=8)
    admission_source_id: int = Field(ge=1, le=26)
    # "This stay" counts are not known at the front desk. Left empty, length of stay and the
    # number of diagnoses are derived when the doctor evaluates; the rest stay missing and
    # the model uses its typical value (and reports lower input completeness).
    time_in_hospital: int | None = Field(None, ge=1, le=30)
    num_lab_procedures: int | None = Field(None, ge=0, le=200)
    num_procedures: int | None = Field(None, ge=0, le=10)
    num_medications: int | None = Field(None, ge=0, le=100)
    number_diagnoses: int | None = Field(None, ge=1, le=20)
    number_outpatient: int = Field(ge=0, le=50)
    number_emergency: int = Field(ge=0, le=50)
    number_inpatient: int = Field(ge=0, le=30)
    diag_1: str
    diag_2: str | None = None
    diag_3: str | None = None
    A1Cresult: str = ""
    max_glu_serum: str = ""
    change: str = "No"
    diabetesMed: str = "No"
    insulin: str = "No"
    is_synthetic: bool = True
    abha_profile_id: int | None = None  # a verified ABHA (link or create) to attach

    @field_validator("aadhaar")
    @classmethod
    def _aadhaar(cls, v):
        digits = identity.clean_aadhaar(v)
        if not identity.valid_aadhaar(digits):
            raise ValueError("Aadhaar number must be 12 digits (never starting with 0 or 1)")
        return digits

    @field_validator("age")
    @classmethod
    def _age(cls, v):
        if v not in AGE_BANDS:
            raise ValueError("choose an age band such as [70-80)")
        return v

    @field_validator("diag_1", "diag_2", "diag_3")
    @classmethod
    def _icd9(cls, v):
        if v is None or v == "":
            return None
        v = v.strip().upper()
        if not ICD9_RE.match(v):
            raise ValueError("must be an ICD-9 code such as 428, 250.02 or V57")
        return v

    @field_validator("gender", "preferred_language", "A1Cresult", "max_glu_serum", "change",
                     "diabetesMed", "insulin")
    @classmethod
    def _choice(cls, v, info):
        if v not in CHOICES[info.field_name]:
            raise ValueError(f"must be one of {sorted(CHOICES[info.field_name])}")
        return v

    @model_validator(mode="after")
    def _distinct_diagnoses(self):
        problem = icd9.duplicate_diagnosis(self.diag_1, self.diag_2, self.diag_3)
        if problem:
            raise ValueError(problem)
        return self


def next_mrn(db: Session) -> str:
    nums = [int(m[1:]) for m in db.scalars(select(Patient.mrn)) if re.fullmatch(r"P\d+", m)]
    return f"P{max(nums + [1000]) + 1}"


def _staff(db: Session, uid: int | None, role: Role, dept: Department, label: str) -> User | None:
    if uid is None:
        return None
    u = db.get(User, uid)
    if not u or u.role != role or not u.is_active:
        raise HTTPException(422, {"code": "bad_assignment", "message": f"Choose an active {label}"})
    if u.department_id and u.department_id != dept.id:
        raise HTTPException(422, {"code": "bad_assignment",
                                  "message": f"{u.full_name} works in another department"})
    return u


def last_discharge(db: Session, patient: Patient) -> Encounter | None:
    return db.scalar(select(Encounter).where(
        Encounter.patient_id == patient.id, Encounter.status == EncounterStatus.DISCHARGED)
        .order_by(Encounter.discharged_at.desc()).limit(1))


def readmission_check(db: Session, patient: Patient | None) -> dict:
    if not patient:
        return {"exists": False}
    open_enc = db.scalar(select(Encounter).where(
        Encounter.patient_id == patient.id, Encounter.status == EncounterStatus.ADMITTED))
    prev = last_discharge(db, patient)
    days = (clock.now() - prev.discharged_at).total_seconds() / 86400 if prev else None
    return {
        "exists": True,
        "patient": {"id": patient.id, "mrn": patient.mrn, "full_name": patient.full_name,
                    "sex": patient.sex, "age_band": patient.age_band,
                    "phone_e164": patient.phone_e164,
                    "preferred_language": patient.preferred_language,
                    "aadhaar_last4": patient.aadhaar_last4},
        "currently_admitted": present.iso(open_enc.admitted_at) if open_enc else None,
        "open_encounter_code": open_enc.encounter_code if open_enc else None,
        "last_discharge": None if not prev else {
            "encounter_id": prev.id, "encounter_code": prev.encounter_code,
            "discharged_at": present.iso(prev.discharged_at), "days_ago": round(days, 1),
            "department_id": prev.department_id, "department": prev.department.name,
            "attending_id": prev.attending_clinician_id,
            "attending": present.user_name(db, prev.attending_clinician_id),
            "coordinator_id": prev.assigned_coordinator_id,
            "number_inpatient": prev.number_inpatient},
        "within_30_days": bool(prev and days is not None and days <= READMIT_WINDOW_DAYS),
    }


@router.get("/api/admissions/next-mrn")
def suggest_mrn(db: Session = Depends(get_db), _: User = Depends(require_role(*FRONT))):
    return {"mrn": next_mrn(db)}


LOOKUP = (Role.FRONT_DESK, Role.CLINICIAN, Role.COORDINATOR, Role.ADMIN)


@router.get("/api/icd9/search")
def icd9_search(q: str = Query("", max_length=100), _: User = Depends(require_role(*LOOKUP))):
    """ICD-9 dictionary: by code ('428', '250.0'), disease words ('heart failure') or
    everyday words ('heart attack', 'feaver'): spelling is corrected and reported."""
    out = icd9.search_meta(q)
    return {"query": q, **out, "total_codes": len(icd9.codes())}


@router.get("/api/icd9/code/{code}")
def icd9_code(code: str, _: User = Depends(require_role(*LOOKUP))):
    c = icd9.normalize(code)
    return {"code": c, "valid_format": bool(icd9.CODE_RE.match(c)), "name": icd9.display_name(c)}


class SuggestIn(BaseModel):
    query: str = Field(min_length=2, max_length=200)


@router.post("/api/icd9/ai-suggest")
def icd9_ai_suggest(body: SuggestIn, db: Session = Depends(get_db),
                    user: User = Depends(require_role(*LOOKUP))):
    out = icd9.ai_suggest(db, body.query, user)
    audit_chain.record(db, user, "ai.code_lookup", "icd9", None,
                       {"results": len(out["items"]), "ai_used": out["ai_used"]})
    db.commit()
    return out


@router.get("/api/departments/{department_id}/beds")
def department_beds(department_id: int, exclude_encounter_id: int | None = None,
                    db: Session = Depends(get_db),
                    _: User = Depends(require_role(Role.FRONT_DESK, Role.ADMIN))):
    """Vacant beds and the bed that would be auto-assigned next."""
    dept = db.get(Department, department_id)
    if not dept:
        raise HTTPException(404, {"code": "not_found", "message": "Department not found"})
    return beds.summary(db, dept, exclude_encounter_id)


class IdentifyIn(BaseModel):
    full_name: str = Field(min_length=2, max_length=120)
    aadhaar: str = Field(min_length=1, max_length=20)


@router.post("/api/admissions/identify")
def identify(body: IdentifyIn, db: Session = Depends(get_db),
             _: User = Depends(require_role(*FRONT))):
    """Automatic returning-patient check: full name + Aadhaar together.
    POST so the Aadhaar number never appears in a URL or access log."""
    try:
        patient, match = identity.resolve(db, body.full_name, body.aadhaar)
    except HTTPException as exc:
        return {"match": "conflict" if exc.status_code == 409 else "invalid",
                "message": exc.detail["message"], "exists": False}
    if not patient:
        return {**match, "exists": False, "next_mrn": next_mrn(db)}
    return {**readmission_check(db, patient), "match": "existing"}


@router.get("/api/admissions/check")
def check(mrn: str, db: Session = Depends(get_db), _: User = Depends(require_role(*FRONT))):
    """Front Desk alert: is this a returning patient discharged in the last 30 days?"""
    p = db.scalar(select(Patient).where(func.upper(Patient.mrn) == mrn.strip().upper()))
    return readmission_check(db, p)


@router.get("/api/patients/search")
def search_patients(q: str = Query(min_length=1), db: Session = Depends(get_db),
                    _: User = Depends(require_role(*FRONT, Role.ADMIN))):
    like = f"%{q.strip()}%"
    rows = db.scalars(select(Patient).where(or_(Patient.mrn.ilike(like),
                                                Patient.full_name.ilike(like)))
                      .order_by(Patient.mrn).limit(10))
    return [readmission_check(db, p) for p in rows]


@router.get("/api/staff")
def staff(role: Role, department_id: int | None = None, db: Session = Depends(get_db),
          _: User = Depends(require_role(*STAFF, Role.FRONT_DESK))):
    """Active doctors/coordinators for assignment dropdowns (department-compatible)."""
    q = select(User).where(User.role == role, User.is_active.is_(True)).order_by(User.full_name)
    if department_id:
        q = q.where(or_(User.department_id == department_id, User.department_id.is_(None)))
    return [{"id": u.id, "full_name": u.full_name, "username": u.username,
             "department": u.department.name if u.department else "All departments"}
            for u in db.scalars(q)]


@router.post("/api/encounters", status_code=201)
def admit(body: AdmissionIn, db: Session = Depends(get_db),
          user: User = Depends(require_role(*FRONT))):
    dept = db.get(Department, body.department_id)
    if not dept or not dept.is_active:
        raise HTTPException(422, {"code": "bad_department",
                                  "message": "Choose an active department"})
    doctor = _staff(db, body.attending_clinician_id, Role.CLINICIAN, dept, "doctor")
    coord = _staff(db, body.assigned_coordinator_id, Role.COORDINATOR, dept, "care coordinator")

    # Returning patient = same full name AND same Aadhaar number (checked together)
    patient, _match = identity.resolve(db, body.full_name, body.aadhaar)
    if patient:
        mrn = patient.mrn
    else:
        mrn = (body.mrn or "").strip().upper() or next_mrn(db)
        by_mrn = db.scalar(select(Patient).where(func.upper(Patient.mrn) == mrn))
        if by_mrn:
            # Older record without Aadhaar and the same name: link it; otherwise refuse
            if by_mrn.aadhaar_hash or not identity.same_name(by_mrn.full_name, body.full_name):
                raise HTTPException(409, {"code": "mrn_taken",
                                          "message": f"{mrn} belongs to another patient"})
            patient = by_mrn
            identity.attach(patient, body.aadhaar)
    info = readmission_check(db, patient)
    if info.get("currently_admitted"):
        raise HTTPException(409, {"code": "already_admitted",
                                  "message": f"{mrn} is already admitted "
                                             f"({info['open_encounter_code']})"})
    # Ward and bed come from live vacancies (first free bed unless one is chosen)
    ward, bed = beds.allocate(db, dept, body.bed_number, body.ward)
    if patient:
        # Keep contact details current
        patient.phone_e164 = body.phone_e164 or patient.phone_e164
        patient.preferred_language = body.preferred_language
    else:
        patient = Patient(mrn=mrn, full_name=" ".join(body.full_name.split()), sex=body.gender,
                          age_band=body.age, phone_e164=(body.phone_e164 or None),
                          preferred_language=body.preferred_language,
                          is_synthetic=body.is_synthetic)
        identity.attach(patient, body.aadhaar)
        db.add(patient)
        db.flush()
    if body.email:
        set_email(db, patient, body.email, body.email_consent, user)

    fields = body.model_dump(include={
        "age", "gender", "admission_type_id", "admission_source_id", "time_in_hospital",
        "num_lab_procedures", "num_procedures", "num_medications", "number_outpatient",
        "number_emergency", "number_inpatient", "diag_1", "diag_2", "diag_3",
        "number_diagnoses", "change", "diabetesMed", "insulin"})
    fields["A1Cresult"] = body.A1Cresult or None
    fields["max_glu_serum"] = body.max_glu_serum or None
    readmission = info.get("within_30_days", False)
    prev_id = info["last_discharge"]["encounter_id"] if readmission else None
    consent = abha.attach(db, body.abha_profile_id, patient, user) if body.abha_profile_id else None
    history = (consent.summary_json or {}) if consent else {}
    if history:
        # ABHA records may include this hospital's own visits, so take the larger count
        # rather than adding the two (no double counting).
        for k in ("inpatient", "emergency", "outpatient"):
            fields[f"number_{k}"] = max(fields[f"number_{k}"] or 0, history.get(k) or 0)
    if info.get("last_discharge"):
        # One more prior inpatient stay than recorded at the last visit
        fields["number_inpatient"] = max(fields["number_inpatient"],
                                         (info["last_discharge"]["number_inpatient"] or 0) + 1)
    enc = Encounter(patient_id=patient.id, department_id=dept.id, is_synthetic=body.is_synthetic,
                    attending_clinician_id=doctor.id, assigned_coordinator_id=coord.id if coord else None,
                    coordinator_assigned_at=clock.now() if coord else None,
                    ward=ward, bed_number=bed,
                    is_readmission=readmission, readmission_of_id=prev_id,
                    high_priority=readmission, medications_json={"insulin": body.insulin},
                    abha_consent_id=consent.id if history else None, **fields)
    db.add(enc)
    db.flush()
    digits = mrn[1:] if re.fullmatch(r"P\d+", mrn) else None
    code = f"ENC{digits}" if digits else f"ENC-{enc.id:05d}"
    if db.scalar(select(Encounter).where(Encounter.encounter_code == code)):
        code = f"ENC-{enc.id:05d}"
    enc.encounter_code = code
    # Simulated lab system: the stay's lab report arrives as soon as the patient is admitted
    lab_feed.attach_safely(db, enc)

    if readmission:
        # Close the loop: 30-day outcome READMITTED, old follow-ups and escalations closed
        readmission_svc.close_previous(db, db.get(Encounter, prev_id), enc, user)
    db.add(Notification(user_id=doctor.id, kind="readmission" if readmission else "new_patient",
                        title=(f"30-day READMISSION assigned to you: {patient.full_name} ({code})"
                               if readmission else
                               f"New patient assigned to you: {patient.full_name} ({code})"),
                        ref=f"encounter:{enc.id}"))
    audit_chain.record(db, user, "encounter.admit", "encounter", enc.id, {
        "mrn": mrn, "department": dept.name, "doctor_id": doctor.id,
        "coordinator_id": coord.id if coord else None, "readmission": readmission,
        "readmission_of": prev_id, "abha_history": bool(history)})
    db.commit()
    return {**present.encounter_summary(db, enc), "readmission": readmission}


class StayIn(BaseModel):
    ward: str | None = Field(None, max_length=40)
    bed_number: str | None = Field(None, max_length=20)
    discharge_disposition: str | None = Field(None, max_length=60)
    phone_e164: str | None = Field(None, max_length=20)
    email: str | None = Field(None, max_length=200, pattern=EMAIL_PATTERN)
    email_consent: bool | None = None
    preferred_language: str | None = None


@router.patch("/api/encounters/{encounter_id}/stay")
def update_stay(encounter_id: int, body: StayIn, db: Session = Depends(get_db),
                user: User = Depends(require_role(*FRONT))):
    enc = get_encounter(db, encounter_id, user)
    data = body.model_dump(exclude_unset=True)
    if "preferred_language" in data and data["preferred_language"] not in CHOICES["preferred_language"]:
        raise HTTPException(422, {"code": "bad_language", "message": "Unsupported language"})
    if ("bed_number" in data or "ward" in data) and enc.status == EncounterStatus.ADMITTED:
        # A bed move must go to a vacant bed (the ward follows the bed)
        enc.ward, enc.bed_number = beds.allocate(
            db, enc.department, data.get("bed_number", enc.bed_number),
            data.get("ward", enc.ward), exclude_encounter_id=enc.id)
        data["ward"], data["bed_number"] = enc.ward, enc.bed_number
    if "discharge_disposition" in data:
        enc.discharge_disposition = data["discharge_disposition"] or None
    for k in ("phone_e164", "preferred_language"):
        if k in data and data[k] is not None:
            setattr(enc.patient, k, data[k] or None)
    if "email" in data or "email_consent" in data:
        set_email(db, enc.patient, data.get("email"), data.get("email_consent"), user)
    audit_chain.record(db, user, "encounter.stay_update", "encounter", enc.id, data)
    db.commit()
    return present.encounter_summary(db, enc)


class AssignIn(BaseModel):
    attending_clinician_id: int
    assigned_coordinator_id: int | None = None


@router.put("/api/encounters/{encounter_id}/assignment")
def assign(encounter_id: int, body: AssignIn, db: Session = Depends(get_db),
           user: User = Depends(require_role(*ROUTERS))):
    enc = get_encounter(db, encounter_id, user)
    doctor = _staff(db, body.attending_clinician_id, Role.CLINICIAN, enc.department, "doctor")
    coord = _staff(db, body.assigned_coordinator_id, Role.COORDINATOR, enc.department,
                   "care coordinator")
    before = {"doctor": enc.attending_clinician_id, "coordinator": enc.assigned_coordinator_id}
    enc.attending_clinician_id = doctor.id
    enc.assigned_coordinator_id = coord.id if coord else None
    if before["coordinator"] != enc.assigned_coordinator_id:
        enc.coordinator_assigned_at = clock.now() if coord else None
    if before["doctor"] != doctor.id:
        db.add(Notification(user_id=doctor.id, kind="new_patient", ref=f"encounter:{enc.id}",
                            title=f"Patient assigned to you: {enc.patient.full_name} "
                                  f"({enc.encounter_code})"))
    audit_chain.record(db, user, "encounter.assign", "encounter", enc.id, {
        "before": before, "after": {"doctor": doctor.id,
                                    "coordinator": coord.id if coord else None}})
    db.commit()
    return present.encounter_summary(db, enc)


# ------------------------------------------------------------------ clinical reports
@router.post("/api/patients/{patient_id}/reports", status_code=201)
async def upload_report(patient_id: int, file: UploadFile = File(...),
                        kind: str = Form("lab"), encounter_id: int | None = Form(None),
                        db: Session = Depends(get_db),
                        user: User = Depends(require_role(Role.COORDINATOR))):
    """Extra documents (outside lab reports, clinical notes) uploaded by the patient's care
    coordinator. The stay's own lab report arrives from the simulated lab system at
    admission (services/lab_feed.py)."""
    p = db.get(Patient, patient_id)
    if not p or not any(scoping.can_see(user, e) for e in p.encounters):
        raise HTTPException(404, {"code": "not_found", "message": "Patient not found"})
    if kind not in ("lab", "clinical_note", "other"):
        raise HTTPException(422, {"code": "bad_kind", "message": "kind: lab, clinical_note or other"})
    if encounter_id:
        enc = db.get(Encounter, encounter_id)
        if not enc or enc.patient_id != p.id:
            raise HTTPException(422, {"code": "bad_encounter", "message": "Stay not found"})
    data = await file.read()
    name = (file.filename or "report").rsplit("/", 1)[-1][:200]
    try:
        text = knowledge.extract_text(name, data)
    except knowledge.ExtractionError as exc:
        raise HTTPException(422, {"code": "unreadable", "message": str(exc)}) from None
    ext = "." + name.rsplit(".", 1)[-1].lower()
    r = ClinicalReport(patient_id=p.id, encounter_id=encounter_id, kind=kind, filename=name,
                       content_type=knowledge.ALLOWED_TYPES[ext], size_bytes=len(data),
                       data=data, text=text, uploaded_by=user.id)
    db.add(r)
    db.flush()
    r.chunk_count = knowledge.index(db, "report", r.id, text, patient_id=p.id)
    audit_chain.record(db, user, "report.upload", "patient", p.id, {
        "report_id": r.id, "filename": name, "kind": kind, "passages": r.chunk_count})
    db.commit()
    return present.report_out(r, db)


@router.get("/api/patients/{patient_id}/reports")
def list_reports(patient_id: int, db: Session = Depends(get_db),
                 user: User = Depends(require_role(Role.FRONT_DESK, Role.CLINICIAN,
                                                   Role.COORDINATOR, Role.ADMIN))):
    p = db.get(Patient, patient_id)
    if not p or not any(scoping.can_see(user, e) for e in p.encounters):
        raise HTTPException(404, {"code": "not_found", "message": "Patient not found"})
    return [present.report_out(r, db) for r in db.scalars(
        select(ClinicalReport).where(ClinicalReport.patient_id == patient_id)
        .order_by(ClinicalReport.id.desc()))]


# Doctors and care coordinators read reports (extracted text and the original file).
READERS = (Role.FRONT_DESK, Role.CLINICIAN, Role.COORDINATOR, Role.ADMIN)


def _report(db: Session, report_id: int, user: User) -> ClinicalReport:
    r = db.get(ClinicalReport, report_id)
    p = db.get(Patient, r.patient_id) if r else None
    if not r or not p or not any(scoping.can_see(user, e) for e in p.encounters):
        raise HTTPException(404, {"code": "not_found", "message": "Report not found"})
    return r


@router.get("/api/reports/{report_id}/file")
def report_file(report_id: int, db: Session = Depends(get_db),
                user: User = Depends(require_role(*READERS))):
    r = _report(db, report_id, user)
    # Headers are latin-1: an ASCII fallback plus the UTF-8 name (RFC 6266), so names with
    # dashes or Indic letters do not break the download
    ascii_name = r.filename.encode("ascii", "replace").decode().replace('"', "'")
    return Response(r.data, media_type=r.content_type, headers={
        "Content-Disposition": f'inline; filename="{ascii_name}"; '
                               f"filename*=UTF-8''{quote(r.filename)}",
        "X-Content-Type-Options": "nosniff"})


@router.get("/api/reports/{report_id}/text")
def report_text(report_id: int, db: Session = Depends(get_db),
                user: User = Depends(require_role(*READERS))):
    r = _report(db, report_id, user)
    return {**present.report_out(r, db), "text": r.text}


@router.post("/api/reports/{report_id}/summary")
def report_ai_summary(report_id: int, db: Session = Depends(get_db),
                      user: User = Depends(require_role(*READERS))):
    """AI summary of one report. Who may use it is set only in Admin -> AI Governance
    ("Uploaded report summaries"); a role not ticked there gets 403 ai_feature_disabled."""
    return report_summary.summarise(db, _report(db, report_id, user), user)
