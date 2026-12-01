"""ABHA (Ayushman Bharat Health Account) for the Front Desk, following the ABDM flows.

1. Link an existing ABHA: ABHA number or address -> OTP to the ABHA-registered mobile ->
   verified profile.
2. Create an ABHA: the patient's informed consent + Aadhaar OTP (Aadhaar-linked mobile) ->
   eKYC profile -> mobile for ABHA messages -> ABHA number and address. One ABHA per Aadhaar:
   if one exists it is returned instead of a second one.
3. Fetch earlier records (health information exchange): a consent request with a purpose
   (care management), record types, a 12-month period and an expiry. The patient approves
   it, then records are fetched, summarised for the risk model and erased when the consent
   expires or is revoked. The derived counts stay in the hospital's own admission record.

Compliance rules kept here (ABDM / DPDP Act 2023):
- The Aadhaar number is never stored or logged (only the identity fingerprint).
- Nothing happens without an OTP from the patient's own phone; OTPs are single-use,
  expire in 10 minutes and allow 3 attempts.
- Records are requested only for care management, only for the past 12 months.
- Every step is written to the hash-chained audit log.

Modes (ABHA_MODE): `simulator` (default) uses app/data/abha_demo.json and shows the OTP on
screen, so nothing leaves the hospital. `abdm_sandbox` needs NHA sandbox credentials and a
registered HIU and is not wired in this prototype.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import hmac
import json
import re
import secrets
import uuid
from functools import lru_cache
from pathlib import Path

from fastapi import HTTPException
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.models import AbhaConsent, AbhaProfile, AbhaRecord, AbhaTxn, Patient, User
from app.services import audit_chain, icd9, identity

DEMO = Path(__file__).resolve().parents[1] / "data" / "abha_demo.json"
OTP_MINUTES = 10
OTP_ATTEMPTS = 3
HI_TYPES = ["DischargeSummary", "OPConsultation", "DiagnosticReport", "Prescription"]
PURPOSE = {"code": "CAREMGT", "text": "Care management"}
MOBILE_RE = re.compile(r"^[6-9]\d{9}$")
ABHA_NUMBER_RE = re.compile(r"^\d{14}$")
ABHA_ADDRESS_RE = re.compile(r"^[a-z0-9][a-z0-9._]{2,30}@(sbx|abdm)$")
# Shown and stored (by version) when an ABHA is created. Paraphrased from the ABDM
# enrolment declarations; a hospital must use the current official wording.
CREATE_CONSENT_VERSION = "abha-create-v1"
CREATE_CONSENT = [
    "I am voluntarily sharing my Aadhaar number and demographic details with the National "
    "Health Authority (NHA) to create my ABHA, through Aadhaar OTP authentication.",
    "My ABHA may be used to link and share my health records only with my consent.",
    "I may use other ID documents instead of Aadhaar, and I may delete or deactivate my "
    "ABHA later.",
    "This hospital will not store my Aadhaar number.",
]


class AbhaNotReady(Exception):
    pass


def _err(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status, {"code": code, "message": message})


def mode() -> str:
    return (get_settings().abha_mode or "simulator").strip().lower()


def check_ready() -> None:
    if mode() == "simulator":
        return
    if mode() == "abdm_sandbox":
        raise _err(503, "abha_not_configured",
                   "The live ABDM sandbox is not connected in this prototype. It needs NHA "
                   "sandbox credentials and an HIU registration. Use ABHA_MODE=simulator.")
    raise _err(503, "abha_not_configured", f"Unknown ABHA_MODE '{mode()}'")


def status() -> dict:
    sim = mode() == "simulator"
    return {
        "mode": mode(),
        "label": "ABHA simulator (no data leaves the hospital)" if sim else "ABDM sandbox",
        "history_months": get_settings().abha_history_months,
        "consent_days": get_settings().abha_consent_days,
        "purpose": PURPOSE, "hi_types": HI_TYPES,
        "create_consent": {"version": CREATE_CONSENT_VERSION, "statements": CREATE_CONSENT},
        "demo_accounts": [{"abha_number": a["abha_number"], "abha_address": a["abha_address"],
                           "full_name": a["full_name"]} for a in _directory()] if sim else [],
    }


# ------------------------------------------------------------------ simulator directory
@lru_cache(maxsize=1)
def _directory() -> list[dict]:
    return json.loads(DEMO.read_text(encoding="utf-8"))["accounts"]


def _demo_by_id(abha_id: str) -> dict | None:
    for a in _directory():
        if abha_id in (a["abha_number"], a["abha_address"]):
            return a
    return None


def _demo_by_aadhaar(fp: str) -> dict | None:
    for a in _directory():
        if identity.fingerprint(a["aadhaar"]) == fp:
            return a
    return None


def _aadhaar_holder(db: Session, fp: str) -> str | None:
    """Name on the ABHA already tied to this Aadhaar fingerprint (demo directory or one
    created earlier in the simulator), or None."""
    acct = _demo_by_aadhaar(fp)
    if acct:
        return acct["full_name"]
    p = db.scalar(select(AbhaProfile).where(AbhaProfile.sim_aadhaar_hash == fp))
    return p.full_name if p else None


def normalize_id(raw: str) -> str:
    """'91 1234 5678 9012' -> '91-1234-5678-9012'; 'Lakshmi.Iyer@sbx' -> lower case."""
    s = (raw or "").strip()
    if "@" in s:
        s = s.lower()
        if not ABHA_ADDRESS_RE.match(s):
            raise _err(422, "bad_abha", "ABHA address looks like name@abdm (sandbox: name@sbx)")
        return s
    digits = re.sub(r"[\s-]", "", s)
    if not ABHA_NUMBER_RE.match(digits):
        raise _err(422, "bad_abha", "ABHA number has 14 digits, e.g. 91-1234-5678-9012")
    return f"{digits[:2]}-{digits[2:6]}-{digits[6:10]}-{digits[10:]}"


def mask_mobile(m: str | None) -> str | None:
    return f"XXXXXX{m[-4:]}" if m else None


def mask_abha(n: str) -> str:
    return f"XX-XXXX-XXXX-{n[-4:]}"


# ------------------------------------------------------------------ OTP transactions
def _otp_hash(txn_id: str, otp: str) -> str:
    key = get_settings().identity_pepper.encode()
    return hmac.new(key, f"{txn_id}:{otp}".encode(), hashlib.sha256).hexdigest()


def _start(db: Session, kind: str, ref: str | None, payload: dict | None,
           user: User) -> tuple[AbhaTxn, str]:
    otp = f"{secrets.randbelow(10**6):06d}"
    txn = AbhaTxn(id=str(uuid.uuid4()), kind=kind, ref=ref, payload_json=payload,
                  expires_at=clock.now() + dt.timedelta(minutes=OTP_MINUTES), created_by=user.id)
    txn.otp_hash = _otp_hash(txn.id, otp)
    db.add(txn)
    db.flush()
    return txn, otp


def _verify(db: Session, txn_id: str, otp: str, kind: str, user: User) -> AbhaTxn:
    txn = db.get(AbhaTxn, txn_id)
    if not txn or txn.kind != kind or txn.created_by != user.id:
        raise _err(404, "no_txn", "This OTP request was not found. Send a new OTP.")
    if txn.used_at:
        raise _err(409, "otp_used", "This OTP was already used. Send a new OTP.")
    if clock.now() > txn.expires_at:
        raise _err(410, "otp_expired", "The OTP has expired. Send a new OTP.")
    if txn.attempts >= OTP_ATTEMPTS:
        raise _err(429, "otp_locked", "Too many wrong OTPs. Send a new OTP.")
    txn.attempts += 1
    if not hmac.compare_digest(txn.otp_hash, _otp_hash(txn.id, (otp or "").strip())):
        db.commit()  # keep the attempt count
        left = OTP_ATTEMPTS - txn.attempts
        raise _err(422, "bad_otp", f"Wrong OTP. {left} attempt{'s' if left != 1 else ''} left.")
    txn.used_at = clock.now()
    return txn


def _otp_out(txn: AbhaTxn, otp: str, sent_to: str) -> dict:
    out = {"txn_id": txn.id, "sent_to": sent_to, "expires_in_seconds": OTP_MINUTES * 60}
    if mode() == "simulator":
        out["demo_otp"] = otp  # simulator only: in ABDM the OTP goes to the patient's phone
    return out


# ------------------------------------------------------------------ 1. link existing ABHA
def link_start(db: Session, abha_id: str, user: User) -> dict:
    check_ready()
    abha_id = normalize_id(abha_id)
    acct = _demo_by_id(abha_id)
    created = db.scalar(select(AbhaProfile).where(
        (AbhaProfile.abha_number == abha_id) | (AbhaProfile.abha_address == abha_id)))
    if not acct and not created:
        raise _err(404, "abha_not_found",
                   "No ABHA found with this number or address. Check it, or create a new ABHA.")
    mobile = mask_mobile(acct["mobile"]) if acct else created.mobile_masked
    txn, otp = _start(db, "link", abha_id, None, user)
    audit_chain.record(db, user, "abha.link.otp", "abha", None, {"abha": mask_abha(
        acct["abha_number"] if acct else created.abha_number)})
    db.commit()
    return _otp_out(txn, otp, f"mobile registered with ABHA ({mobile})")


def _upsert_demo(db: Session, acct: dict, user: User) -> AbhaProfile:
    p = db.scalar(select(AbhaProfile).where(AbhaProfile.abha_number == acct["abha_number"]))
    if not p:
        p = AbhaProfile(abha_number=acct["abha_number"], abha_address=acct["abha_address"],
                        full_name=acct["full_name"], gender=acct["gender"],
                        year_of_birth=acct["year_of_birth"],
                        mobile_masked=mask_mobile(acct["mobile"]), source="linked",
                        kyc_verified=True, sim_aadhaar_hash=identity.fingerprint(acct["aadhaar"]),
                        created_by=user.id)
        db.add(p)
        db.flush()
    return p


def link_verify(db: Session, txn_id: str, otp: str, user: User) -> AbhaProfile:
    check_ready()
    txn = _verify(db, txn_id, otp, "link", user)
    acct = _demo_by_id(txn.ref)
    p = _upsert_demo(db, acct, user) if acct else db.scalar(select(AbhaProfile).where(
        (AbhaProfile.abha_number == txn.ref) | (AbhaProfile.abha_address == txn.ref)))
    audit_chain.record(db, user, "abha.link", "abha", p.id, {"abha": mask_abha(p.abha_number)})
    db.commit()
    return p


# ------------------------------------------------------------------ 2. create ABHA (Aadhaar OTP)
def create_start(db: Session, aadhaar: str, full_name: str, gender: str | None,
                 age_band: str | None, consent_version: str, user: User) -> dict:
    check_ready()
    if consent_version != CREATE_CONSENT_VERSION:
        raise _err(422, "consent_required",
                   "Read the declarations to the patient and record their consent first.")
    digits = identity.clean_aadhaar(aadhaar)
    if not identity.valid_aadhaar(digits):
        raise _err(422, "bad_aadhaar", "Aadhaar number must be 12 digits (never starting 0 or 1)")
    fp = identity.fingerprint(digits)
    # One ABHA per Aadhaar (ABDM rule). If this Aadhaar already has one in ANOTHER name, stop
    # here with a clear reason instead of after the OTP (the other name is masked).
    holder = _aadhaar_holder(db, fp)
    if holder and full_name and not identity.same_name(holder, full_name):
        raise _err(409, "aadhaar_has_other_abha",
                   f"Aadhaar XXXX XXXX {digits[-4:]} already has an ABHA in another name "
                   f"({identity.masked_name(holder)}). One Aadhaar has one ABHA: check the "
                   "number with the patient, or link their own existing ABHA instead.")
    txn, otp = _start(db, "create", None, {
        "aadhaar_hash": fp, "aadhaar_last4": digits[-4:],
        "full_name": " ".join((full_name or "").split()), "gender": gender,
        "age_band": age_band, "consent_version": consent_version}, user)
    audit_chain.record(db, user, "abha.create.otp", "abha", None, {
        "aadhaar_last4": digits[-4:], "consent_version": consent_version})
    db.commit()
    return _otp_out(txn, otp, f"mobile linked to Aadhaar XXXX XXXX {digits[-4:]}")


def _year_from_band(band: str | None) -> int | None:
    m = re.match(r"\[(\d+)-(\d+)\)", band or "")
    return clock.now().year - (int(m[1]) + 5) if m else None


def _new_number(db: Session) -> str:
    while True:
        d = "91" + "".join(str(secrets.randbelow(10)) for _ in range(12))
        n = f"{d[:2]}-{d[2:6]}-{d[6:10]}-{d[10:]}"
        if not db.scalar(select(AbhaProfile).where(AbhaProfile.abha_number == n)) \
                and not _demo_by_id(n):
            return n


def _new_address(db: Session, name: str) -> str:
    parts = [re.sub(r"[^a-z]", "", w.lower()) for w in name.split()]
    base = ".".join(p for p in parts[:2] if p)[:24] or "patient"
    for i in range(100):
        addr = f"{base}{'' if i == 0 else secrets.randbelow(90) + 10}@sbx"
        if not db.scalar(select(AbhaProfile).where(AbhaProfile.abha_address == addr)) \
                and not _demo_by_id(addr):
            return addr
    return f"{base}{uuid.uuid4().hex[:6]}@sbx"


def create_verify(db: Session, txn_id: str, otp: str, mobile: str,
                  user: User) -> tuple[AbhaProfile, bool]:
    """Returns (profile, already_existed). One ABHA per Aadhaar, as in ABDM."""
    check_ready()
    mobile = re.sub(r"[\s-]", "", mobile or "").removeprefix("+91")
    if not MOBILE_RE.match(mobile):
        raise _err(422, "bad_mobile", "Enter the patient's 10-digit mobile number for ABHA")
    txn = _verify(db, txn_id, otp, "create", user)
    data = txn.payload_json or {}
    fp = data["aadhaar_hash"]
    acct = _demo_by_aadhaar(fp)
    existing = _upsert_demo(db, acct, user) if acct else db.scalar(
        select(AbhaProfile).where(AbhaProfile.sim_aadhaar_hash == fp))
    if existing:
        audit_chain.record(db, user, "abha.create.existing", "abha", existing.id,
                           {"abha": mask_abha(existing.abha_number)})
        db.commit()
        return existing, True
    name = data.get("full_name") or "Patient"
    p = AbhaProfile(abha_number=_new_number(db), abha_address=_new_address(db, name),
                    full_name=name, gender=data.get("gender"),
                    year_of_birth=_year_from_band(data.get("age_band")),
                    mobile_masked=mask_mobile(mobile), source="created", kyc_verified=True,
                    sim_aadhaar_hash=fp, created_by=user.id)
    db.add(p)
    db.flush()
    audit_chain.record(db, user, "abha.create", "abha", p.id, {
        "abha": mask_abha(p.abha_number), "consent_version": data.get("consent_version"),
        "aadhaar_last4": data.get("aadhaar_last4")})
    db.commit()
    return p, False


# ------------------------------------------------------------------ 3. consent + records
def request_consent(db: Session, profile: AbhaProfile, user: User) -> tuple[AbhaConsent, dict]:
    check_ready()
    s = get_settings()
    now = clock.now()
    c = AbhaConsent(profile_id=profile.id, patient_id=profile.patient_id,
                    purpose=PURPOSE["code"], hi_types=HI_TYPES,
                    date_from=now - dt.timedelta(days=round(s.abha_history_months * 30.44)),
                    date_to=now, expires_at=now + dt.timedelta(days=s.abha_consent_days),
                    erase_at=now + dt.timedelta(days=s.abha_consent_days),
                    status="REQUESTED", requested_by=user.id)
    db.add(c)
    db.flush()
    txn, otp = _start(db, "consent", str(c.id), None, user)
    audit_chain.record(db, user, "abha.consent.request", "abha_consent", c.id, {
        "abha": mask_abha(profile.abha_number), "purpose": c.purpose, "hi_types": c.hi_types,
        "months": s.abha_history_months})
    db.commit()
    return c, _otp_out(txn, otp, f"patient's ABHA app / mobile ({profile.mobile_masked})")


def decide_consent(db: Session, consent: AbhaConsent, decision: str, txn_id: str | None,
                   otp: str | None, user: User) -> AbhaConsent:
    check_ready()
    if consent.status != "REQUESTED":
        raise _err(409, "consent_decided", f"This consent is already {consent.status.lower()}")
    if decision == "deny":
        consent.status, consent.decided_at = "DENIED", clock.now()
        audit_chain.record(db, user, "abha.consent.denied", "abha_consent", consent.id, {})
        db.commit()
        return consent
    txn = _verify(db, txn_id or "", otp or "", "consent", user)
    if txn.ref != str(consent.id):
        raise _err(422, "bad_txn", "This OTP belongs to a different consent request")
    consent.status, consent.decided_at = "GRANTED", clock.now()
    profile = db.get(AbhaProfile, consent.profile_id)
    records = _fetch(db, consent, profile)
    consent.summary_json = summarise(records, consent)
    audit_chain.record(db, user, "abha.records.fetched", "abha_consent", consent.id, {
        "records": len(records), "inpatient": consent.summary_json["inpatient"],
        "emergency": consent.summary_json["emergency"],
        "outpatient": consent.summary_json["outpatient"]})
    db.commit()
    return consent


def _fetch(db: Session, consent: AbhaConsent, profile: AbhaProfile) -> list[AbhaRecord]:
    """Simulator: the demo directory plays the hospitals (HIPs) linked to this ABHA.
    Only records inside the consent period and of the consented types are returned."""
    acct = _demo_by_id(profile.abha_number)
    out = []
    for r in (acct or {}).get("records", []):
        when = clock.now() - dt.timedelta(days=r["days_ago"])
        if r["hi_type"] not in consent.hi_types or not (consent.date_from <= when <= consent.date_to):
            continue
        rec = AbhaRecord(consent_id=consent.id, profile_id=profile.id, hi_type=r["hi_type"],
                         encounter_class=r.get("class"), facility=r.get("facility"),
                         record_date=when, title=r["title"][:200], codes=r.get("codes") or [],
                         data_json=r.get("data"), erase_at=consent.erase_at)
        db.add(rec)
        out.append(rec)
    db.flush()
    return out


def summarise(records: list[AbhaRecord], consent: AbhaConsent) -> dict:
    """Model inputs from the records: prior-year visit counts and extra diagnoses."""
    recs = sorted(records, key=lambda r: r.record_date, reverse=True)
    count = lambda k: sum(1 for r in recs if r.encounter_class == k)  # noqa: E731
    conditions, seen = [], set()
    for r in recs:
        for c in r.codes or []:
            c = icd9.normalize(c)
            if c not in seen and not c.startswith("E"):  # E-codes are causes, not diagnoses
                seen.add(c)
                conditions.append({"code": c, "name": icd9.display_name(c)})
    a1c = next((r for r in recs if (r.data_json or {}).get("test") == "HbA1c"), None)
    meds = next((r for r in recs if r.hi_type == "Prescription"), None)
    return {
        "window_months": get_settings().abha_history_months,
        "from": consent.date_from.isoformat(), "to": consent.date_to.isoformat(),
        "inpatient": count("IMP"), "emergency": count("EMER"), "outpatient": count("AMB"),
        "conditions": conditions,
        "latest_hba1c": None if not a1c else {**a1c.data_json,
                                               "date": a1c.record_date.date().isoformat()},
        "medicines": (meds.data_json or {}).get("medicines", []) if meds else [],
        "records": len(recs), "facilities": len({r.facility for r in recs if r.facility}),
    }


def revoke(db: Session, consent: AbhaConsent, user: User) -> AbhaConsent:
    if consent.status not in ("GRANTED", "REQUESTED"):
        raise _err(409, "consent_decided", f"This consent is already {consent.status.lower()}")
    consent.status, consent.decided_at = "REVOKED", clock.now()
    n = db.execute(delete(AbhaRecord).where(AbhaRecord.consent_id == consent.id)).rowcount
    audit_chain.record(db, user, "abha.consent.revoke", "abha_consent", consent.id,
                       {"records_erased": n})
    db.commit()
    return consent


def purge(db: Session) -> int:
    """Erase records whose consent period is over; mark those consents EXPIRED."""
    now = clock.now()
    n = db.execute(delete(AbhaRecord).where(AbhaRecord.erase_at <= now)).rowcount or 0
    for c in db.scalars(select(AbhaConsent).where(AbhaConsent.status == "GRANTED",
                                                  AbhaConsent.expires_at <= now)):
        c.status = "EXPIRED"
    db.flush()
    return n


# ------------------------------------------------------------------ admission
def attach(db: Session, profile_id: int, patient: Patient, user: User) -> AbhaConsent | None:
    """Link a verified ABHA to the patient being admitted. Returns the latest granted
    consent (its summary feeds the model), if any."""
    p = db.get(AbhaProfile, profile_id)
    if not p:
        raise _err(422, "abha_not_found", "The verified ABHA was not found. Verify it again.")
    if p.patient_id and p.patient_id != patient.id:
        raise _err(409, "abha_taken", f"ABHA {mask_abha(p.abha_number)} is linked to another "
                                      "patient")
    if not identity.same_name(p.full_name, patient.full_name):
        raise _err(409, "abha_name_mismatch",
                   f"The ABHA belongs to {identity.masked_name(p.full_name)}. Check the "
                   "patient's name or the ABHA.")
    other = db.scalar(select(AbhaProfile).where(AbhaProfile.patient_id == patient.id,
                                                AbhaProfile.id != p.id))
    if other:
        raise _err(409, "abha_exists", f"This patient already has ABHA "
                                       f"{mask_abha(other.abha_number)}")
    if p.patient_id != patient.id:
        p.patient_id = patient.id
        audit_chain.record(db, user, "abha.attach", "patient", patient.id,
                           {"abha": mask_abha(p.abha_number)})
    for c in db.scalars(select(AbhaConsent).where(AbhaConsent.profile_id == p.id,
                                                  AbhaConsent.patient_id.is_(None))):
        c.patient_id = patient.id
    return db.scalar(select(AbhaConsent).where(
        AbhaConsent.profile_id == p.id, AbhaConsent.status == "GRANTED")
        .order_by(AbhaConsent.decided_at.desc()).limit(1))


def condition_codes(db: Session, consent_id: int | None) -> list[str]:
    c = db.get(AbhaConsent, consent_id) if consent_id else None
    return [x["code"] for x in ((c.summary_json or {}).get("conditions") or [])] if c else []


# ------------------------------------------------------------------ output
def profile_out(p: AbhaProfile) -> dict:
    return {"id": p.id, "abha_number": p.abha_number, "abha_address": p.abha_address,
            "full_name": p.full_name, "gender": p.gender, "year_of_birth": p.year_of_birth,
            "mobile": p.mobile_masked, "source": p.source, "kyc_verified": p.kyc_verified,
            "patient_id": p.patient_id}


COUNT_KEYS = ("window_months", "inpatient", "emergency", "outpatient", "records", "facilities")


def consent_out(c: AbhaConsent, clinical: bool = True) -> dict:
    """Front desk (clinical=False) sees only the visit counts it needs for admission, never
    diagnoses, medicines or lab values (minimum necessary)."""
    s = c.summary_json
    if s and not clinical:
        s = {k: s.get(k) for k in COUNT_KEYS} | {"conditions_count": len(s.get("conditions") or [])}
    return {"id": c.id, "status": c.status, "purpose": PURPOSE if c.purpose == "CAREMGT" else
            {"code": c.purpose, "text": c.purpose}, "hi_types": c.hi_types,
            "date_from": c.date_from.isoformat(), "date_to": c.date_to.isoformat(),
            "expires_at": c.expires_at.isoformat(), "erase_at": c.erase_at.isoformat(),
            "requested_at": c.requested_at.isoformat(),
            "decided_at": c.decided_at.isoformat() if c.decided_at else None, "summary": s}


def record_out(r: AbhaRecord) -> dict:
    return {"id": r.id, "hi_type": r.hi_type, "encounter_class": r.encounter_class,
            "facility": r.facility, "date": r.record_date.date().isoformat(), "title": r.title,
            "codes": [{"code": c, "name": icd9.display_name(c)} for c in (r.codes or [])],
            "data": r.data_json}


def for_patient(db: Session, patient_id: int, detail: bool) -> dict:
    purge(db)
    db.commit()
    p = db.scalar(select(AbhaProfile).where(AbhaProfile.patient_id == patient_id))
    if not p:
        return {"linked": False, "mode": mode()}
    consents = list(db.scalars(select(AbhaConsent).where(AbhaConsent.profile_id == p.id)
                               .order_by(AbhaConsent.requested_at.desc())))
    records = list(db.scalars(select(AbhaRecord).where(AbhaRecord.profile_id == p.id)
                              .order_by(AbhaRecord.record_date.desc()))) if detail else []
    return {"linked": True, "mode": mode(), "profile": profile_out(p),
            "consents": [consent_out(c, detail) for c in consents],
            "records": [record_out(r) for r in records], "records_visible": detail}
