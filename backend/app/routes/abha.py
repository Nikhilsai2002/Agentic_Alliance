"""ABHA (ABDM) for the Front Desk: link or create a patient's ABHA and, with the patient's
consent, fetch their earlier records so the risk model knows their past-year visits.

POST bodies carry the Aadhaar number, ABHA number and OTPs so they never appear in URLs or
access logs. See app/services/abha.py for the flows and the compliance rules.
"""
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import AbhaConsent, AbhaProfile, Role, User
from app.routes.common import get_encounter
from app.security import require_role
from app.services import abha

router = APIRouter(prefix="/api/abha", tags=["abha"])
FRONT = (Role.FRONT_DESK,)
CLINICAL = (Role.CLINICIAN, Role.COORDINATOR, Role.ADMIN)


@router.get("/status")
def status(_: User = Depends(require_role(*FRONT, *CLINICAL))):
    return abha.status()


class LinkStartIn(BaseModel):
    abha_id: str = Field(min_length=3, max_length=80, description="ABHA number or address")


class VerifyIn(BaseModel):
    txn_id: str = Field(min_length=10, max_length=36)
    otp: str = Field(min_length=4, max_length=8)


@router.post("/link/start")
def link_start(body: LinkStartIn, db: Session = Depends(get_db),
               user: User = Depends(require_role(*FRONT))):
    return abha.link_start(db, body.abha_id, user)


@router.post("/link/verify")
def link_verify(body: VerifyIn, db: Session = Depends(get_db),
                user: User = Depends(require_role(*FRONT))):
    return {"profile": abha.profile_out(abha.link_verify(db, body.txn_id, body.otp, user)),
            "already_existed": True}


class CreateStartIn(BaseModel):
    aadhaar: str = Field(min_length=12, max_length=16)
    full_name: str = Field(min_length=2, max_length=120)
    gender: str | None = Field(None, max_length=20)
    age_band: str | None = Field(None, max_length=20)
    consent_version: str = Field(max_length=40, description="The declarations read to the "
                                                            "patient and agreed")


class CreateVerifyIn(VerifyIn):
    mobile: str = Field(min_length=10, max_length=16)


@router.post("/create/start")
def create_start(body: CreateStartIn, db: Session = Depends(get_db),
                 user: User = Depends(require_role(*FRONT))):
    return abha.create_start(db, body.aadhaar, body.full_name, body.gender, body.age_band,
                             body.consent_version, user)


@router.post("/create/verify")
def create_verify(body: CreateVerifyIn, db: Session = Depends(get_db),
                  user: User = Depends(require_role(*FRONT))):
    p, existed = abha.create_verify(db, body.txn_id, body.otp, body.mobile, user)
    return {"profile": abha.profile_out(p), "already_existed": existed}


def _profile(db: Session, profile_id: int) -> AbhaProfile:
    p = db.get(AbhaProfile, profile_id)
    if not p:
        raise HTTPException(404, {"code": "not_found", "message": "ABHA not found"})
    return p


def _consent(db: Session, consent_id: int) -> AbhaConsent:
    c = db.get(AbhaConsent, consent_id)
    if not c:
        raise HTTPException(404, {"code": "not_found", "message": "Consent request not found"})
    return c


@router.post("/profiles/{profile_id}/consents", status_code=201)
def request_consent(profile_id: int, db: Session = Depends(get_db),
                    user: User = Depends(require_role(*FRONT))):
    c, otp = abha.request_consent(db, _profile(db, profile_id), user)
    return {"consent": abha.consent_out(c, clinical=False), "approval": otp}


class DecisionIn(BaseModel):
    decision: Literal["approve", "deny"]
    txn_id: str | None = Field(None, max_length=36)
    otp: str | None = Field(None, max_length=8)


@router.post("/consents/{consent_id}/decision")
def decide(consent_id: int, body: DecisionIn, db: Session = Depends(get_db),
           user: User = Depends(require_role(*FRONT))):
    c = abha.decide_consent(db, _consent(db, consent_id), body.decision, body.txn_id, body.otp,
                            user)
    return {"consent": abha.consent_out(c, clinical=False)}


@router.post("/consents/{consent_id}/revoke")
def revoke(consent_id: int, db: Session = Depends(get_db),
           user: User = Depends(require_role(*FRONT, Role.ADMIN))):
    return {"consent": abha.consent_out(abha.revoke(db, _consent(db, consent_id), user),
                                        clinical=user.role != Role.FRONT_DESK)}


@router.get("/encounters/{encounter_id}")
def for_encounter(encounter_id: int, db: Session = Depends(get_db),
                  user: User = Depends(require_role(*FRONT, *CLINICAL))):
    """The patient's ABHA, consents and the records fetched under the patient's consent.
    The Front Desk sees them in the patient's Clinical reports section."""
    enc = get_encounter(db, encounter_id, user)
    return abha.for_patient(db, enc.patient_id, detail=True)
