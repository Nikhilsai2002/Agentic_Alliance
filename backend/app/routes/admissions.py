"""New admission from the UI (PRD: POST /api/encounters).

Creates a patient (or reuses one by MRN for a readmission), an admitted encounter and
scores it immediately. Clinicians with a department can only admit to that department.
"""
import re

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.ml import predict
from app.models import Department, Encounter, EncounterStatus, Patient, Role, User
from app.security import require_role
from app.services import audit_chain, present, scoping, scoring

router = APIRouter(tags=["admissions"])

AGE_BANDS = [f"[{a}-{a + 10})" for a in range(0, 100, 10)]
ICD9_RE = re.compile(r"^(V\d{2}(\.\d{1,2})?|E\d{3}(\.\d)?|\d{3}(\.\d{1,2})?)$", re.IGNORECASE)
LAB_A1C = {"", "None", "Norm", ">7", ">8"}
LAB_GLU = {"", "None", "Norm", ">200", ">300"}


class AdmissionIn(BaseModel):
    mrn: str | None = Field(None, max_length=40, description="Leave empty to generate")
    full_name: str = Field(min_length=2, max_length=120)
    gender: str
    age: str
    phone_e164: str | None = Field(None, max_length=20)
    preferred_language: str = "en"
    department_id: int
    admission_type_id: int = Field(ge=1, le=8)
    admission_source_id: int = Field(ge=1, le=26)
    time_in_hospital: int = Field(ge=1, le=30)
    num_lab_procedures: int = Field(ge=0, le=200)
    num_procedures: int = Field(ge=0, le=10)
    num_medications: int = Field(ge=0, le=100)
    number_diagnoses: int = Field(ge=1, le=20)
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

    @field_validator("gender")
    @classmethod
    def _gender(cls, v):
        if v not in ("Male", "Female"):
            raise ValueError("must be Male or Female")
        return v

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

    @field_validator("preferred_language")
    @classmethod
    def _lang(cls, v):
        if v not in ("en", "hi"):
            raise ValueError("must be en or hi")
        return v

    @field_validator("A1Cresult")
    @classmethod
    def _a1c(cls, v):
        if v not in LAB_A1C:
            raise ValueError("must be not measured, Norm, >7 or >8")
        return v

    @field_validator("max_glu_serum")
    @classmethod
    def _glu(cls, v):
        if v not in LAB_GLU:
            raise ValueError("must be not measured, Norm, >200 or >300")
        return v

    @field_validator("change")
    @classmethod
    def _change(cls, v):
        if v not in ("Ch", "No"):
            raise ValueError("must be Ch or No")
        return v

    @field_validator("diabetesMed")
    @classmethod
    def _dm(cls, v):
        if v not in ("Yes", "No"):
            raise ValueError("must be Yes or No")
        return v

    @field_validator("insulin")
    @classmethod
    def _insulin(cls, v):
        if v not in ("No", "Steady", "Up", "Down"):
            raise ValueError("must be No, Steady, Up or Down")
        return v


def next_mrn(db: Session) -> str:
    nums = [int(m[1:]) for m in db.scalars(select(Patient.mrn)) if re.fullmatch(r"P\d+", m)]
    return f"P{max(nums + [1000]) + 1}"


@router.post("/api/encounters", status_code=201)
def admit(body: AdmissionIn, db: Session = Depends(get_db),
          user: User = Depends(require_role(Role.CLINICIAN, Role.ADMIN))):
    dept = db.get(Department, body.department_id)
    if not dept or not dept.is_active:
        raise HTTPException(422, {"code": "bad_department",
                                  "message": "Choose an active department"})
    scoped = scoping.department_filter(user)
    if scoped and scoped != dept.id:
        raise HTTPException(403, {"code": "forbidden",
                                  "message": "You can only admit patients to your department"})

    mrn = (body.mrn or "").strip().upper() or next_mrn(db)
    patient = db.scalar(select(Patient).where(Patient.mrn == mrn))
    readmission = patient is not None
    if patient:
        open_enc = db.scalar(select(Encounter).where(
            Encounter.patient_id == patient.id, Encounter.status == EncounterStatus.ADMITTED))
        if open_enc:
            raise HTTPException(409, {"code": "already_admitted",
                                      "message": f"{mrn} is already admitted "
                                                 f"({open_enc.encounter_code})"})
    else:
        patient = Patient(mrn=mrn, full_name=" ".join(body.full_name.split()), sex=body.gender,
                          age_band=body.age, phone_e164=(body.phone_e164 or None),
                          preferred_language=body.preferred_language,
                          is_synthetic=body.is_synthetic)
        db.add(patient)
        db.flush()

    fields = body.model_dump(include={
        "age", "gender", "admission_type_id", "admission_source_id", "time_in_hospital",
        "num_lab_procedures", "num_procedures", "num_medications", "number_outpatient",
        "number_emergency", "number_inpatient", "diag_1", "diag_2", "diag_3",
        "number_diagnoses", "change", "diabetesMed", "insulin"})
    fields["A1Cresult"] = body.A1Cresult or None
    fields["max_glu_serum"] = body.max_glu_serum or None
    enc = Encounter(patient_id=patient.id, department_id=dept.id, is_synthetic=body.is_synthetic,
                    attending_clinician_id=user.id if user.role == Role.CLINICIAN else None,
                    medications_json={"insulin": body.insulin}, **fields)
    db.add(enc)
    db.flush()
    digits = mrn[1:] if re.fullmatch(r"P\d+", mrn) else None
    code = f"ENC{digits}" if digits else f"ENC-{enc.id:05d}"
    if db.scalar(select(Encounter).where(Encounter.encounter_code == code)):
        code = f"ENC-{enc.id:05d}"
    enc.encounter_code = code
    scored = False
    try:
        predict.load()
        scoring.score_encounter(db, enc)
        scored = True
    except predict.ModelUnavailable:
        pass  # the record still opens; it shows "score unavailable"
    audit_chain.record(db, user, "encounter.admit", "encounter", enc.id, {
        "mrn": mrn, "department": dept.name, "readmission": readmission, "scored": scored})
    db.commit()
    return {**present.encounter_summary(db, enc), "readmission": readmission, "scored": scored}


@router.get("/api/admissions/next-mrn")
def suggest_mrn(db: Session = Depends(get_db),
                _: User = Depends(require_role(Role.CLINICIAN, Role.ADMIN))):
    return {"mrn": next_mrn(db)}
