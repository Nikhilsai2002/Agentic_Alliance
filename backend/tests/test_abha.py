"""ABHA (simulator): link by OTP, create with Aadhaar OTP + consent, consent-based record
fetch feeding the risk model, minimum-necessary views, expiry/revocation erasure, and the
admission form without the "this stay" fields."""
import secrets

import pytest
from sqlalchemy import func, select

from app import clock
from app.ml import paths
from app.models import AbhaConsent, AbhaRecord, Encounter
from app.services import abha, scoring
from tests.test_admission_clock_reset import admission

pytestmark = pytest.mark.skipif(not paths.MODEL_PATH.exists(), reason="model not trained")
THIS_STAY = ("time_in_hospital", "num_lab_procedures", "num_procedures", "num_medications",
             "number_diagnoses")


def _aadhaar() -> str:
    return f"8{secrets.randbelow(10**11):011d}"


def _form(db, **over):
    body = admission(db, **over)
    for k in THIS_STAY:
        body.pop(k)  # the front desk no longer sends these
    return body


def _link(fd, abha_id):
    start = fd.post("/api/abha/link/start", json={"abha_id": abha_id})
    assert start.status_code == 200, start.text
    s = start.json()
    assert len(s["demo_otp"]) == 6 and "XXXXXX" in s["sent_to"]
    r = fd.post("/api/abha/link/verify", json={"txn_id": s["txn_id"], "otp": s["demo_otp"]})
    assert r.status_code == 200, r.text
    return r.json()["profile"]


def _fetch(fd, profile_id):
    req = fd.post(f"/api/abha/profiles/{profile_id}/consents").json()
    assert req["consent"]["status"] == "REQUESTED" and req["consent"]["purpose"]["code"] == "CAREMGT"
    a = req["approval"]
    r = fd.post(f"/api/abha/consents/{req['consent']['id']}/decision",
                json={"decision": "approve", "txn_id": a["txn_id"], "otp": a["demo_otp"]})
    assert r.status_code == 200, r.text
    return r.json()["consent"]


def test_linked_abha_history_feeds_the_existing_model(login, db):
    fd = login("frontdesk")
    profile = _link(fd, "ramesh.kumar@sbx")
    assert profile["abha_number"] == "91-2345-6789-0123" and profile["kyc_verified"]
    consent = _fetch(fd, profile["id"])
    s = consent["summary"]
    assert consent["status"] == "GRANTED"
    assert (s["inpatient"], s["emergency"], s["outpatient"]) == (1, 2, 1)
    # Front desk sees counts only: no diagnoses, medicines or lab values
    assert "conditions" not in s and "medicines" not in s and "latest_hba1c" not in s

    r = fd.post("/api/encounters", json=_form(db, full_name="Ramesh Kumar", aadhaar=_aadhaar(),
                                              number_inpatient=0, number_emergency=0,
                                              number_outpatient=3, diag_1="491.21",
                                              abha_profile_id=profile["id"]))
    assert r.status_code == 201, r.text
    enc = db.get(Encounter, r.json()["id"])
    assert (enc.number_inpatient, enc.number_emergency, enc.number_outpatient) == (1, 2, 3)
    assert enc.abha_consent_id == consent["id"] and enc.time_in_hospital is None

    # The doctor's evaluation scores with derived inputs: diagnoses = entered + ABHA conditions
    doc = login("clinician")
    assert doc.post(f"/api/encounters/{enc.id}/evaluate").status_code == 200
    row = scoring.raw_row(enc, "PRE_DISCHARGE", db)
    assert row["time_in_hospital"] == 1
    assert row["number_diagnoses"] == 3  # 491.21 (entered) + 486, 250.00 from ABHA
    detail = doc.get(f"/api/encounters/{enc.id}").json()
    assert detail["medical_history"]["prior_year_visits"]["from_abha"] is True

    # Clinicians see the records, and so does the front desk (Clinical reports section)
    seen = doc.get(f"/api/abha/encounters/{enc.id}").json()
    assert seen["records_visible"] and len(seen["records"]) == 6
    assert any("COPD" in rec["title"] for rec in seen["records"])
    fd_view = fd.get(f"/api/abha/encounters/{enc.id}").json()
    assert len(fd_view["records"]) == 6
    assert login("leader").get(f"/api/abha/encounters/{enc.id}").status_code == 403
    # Reusing the same ABHA for another patient is refused
    again = fd.post("/api/encounters", json=_form(db, full_name="Ramesh Kumar",
                                                  aadhaar=_aadhaar(), abha_profile_id=profile["id"]))
    assert again.status_code == 409


def test_records_outside_the_consent_period_are_not_fetched(login, db):
    fd = login("frontdesk")
    profile = _link(fd, "91 1234 5678 9012")  # Lakshmi: one stay is 520 days old
    s = _fetch(fd, profile["id"])["summary"]
    assert s["inpatient"] == 2 and s["records"] == 8


def test_abha_name_must_match_the_patient(login, db):
    fd = login("frontdesk")
    profile = _link(fd, "fatima.begum@sbx")
    r = fd.post("/api/encounters", json=_form(db, full_name="Someone Else", aadhaar=_aadhaar(),
                                              abha_profile_id=profile["id"]))
    assert r.status_code == 409 and r.json()["error"]["code"] == "abha_name_mismatch"


def test_create_abha_needs_consent_and_aadhaar_otp_one_per_aadhaar(login, db):
    fd = login("frontdesk")
    aadhaar = _aadhaar()
    body = {"aadhaar": aadhaar, "full_name": "Kavya Nair", "gender": "Female",
            "age_band": "[60-70)", "consent_version": "none"}
    assert fd.post("/api/abha/create/start", json=body).status_code == 422
    body["consent_version"] = abha.CREATE_CONSENT_VERSION
    s = fd.post("/api/abha/create/start", json=body).json()
    assert aadhaar[-4:] in s["sent_to"]
    bad = fd.post("/api/abha/create/verify", json={"txn_id": s["txn_id"], "otp": s["demo_otp"],
                                                   "mobile": "12345"})
    assert bad.status_code == 422
    r = fd.post("/api/abha/create/verify", json={"txn_id": s["txn_id"], "otp": s["demo_otp"],
                                                 "mobile": "+91 98765 43210"}).json()
    p = r["profile"]
    assert not r["already_existed"] and p["source"] == "created"
    assert p["abha_address"].endswith("@sbx") and p["mobile"] == "XXXXXX3210"
    # A second create with the same Aadhaar returns the same ABHA
    s2 = fd.post("/api/abha/create/start", json=body).json()
    r2 = fd.post("/api/abha/create/verify", json={"txn_id": s2["txn_id"], "otp": s2["demo_otp"],
                                                  "mobile": "9876543210"}).json()
    assert r2["already_existed"] and r2["profile"]["abha_number"] == p["abha_number"]
    # A brand-new ABHA has no linked records yet
    assert _fetch(fd, p["id"])["summary"]["records"] == 0
    # The Aadhaar number is never stored, not even in the OTP transaction
    from app.models import AbhaTxn
    assert all(aadhaar not in str(t.payload_json) for t in db.scalars(select(AbhaTxn)))


def test_create_refused_up_front_when_aadhaar_has_an_abha_in_another_name(login, db):
    """2345 6789 0123 is the simulator's demo Aadhaar for Lakshmi Iyer: creating an ABHA with
    it for a different person stops before the OTP, with the other name masked."""
    fd = login("frontdesk")
    body = {"aadhaar": "2345 6789 0123", "full_name": "Vikas Reddy", "gender": "Male",
            "age_band": "[20-30)", "consent_version": abha.CREATE_CONSENT_VERSION}
    r = fd.post("/api/abha/create/start", json=body)
    assert r.status_code == 409 and r.json()["error"]["code"] == "aadhaar_has_other_abha"
    msg = r.json()["error"]["message"]
    assert "0123" in msg and "Lakshmi Iyer" not in msg and "L•" in msg
    # The same Aadhaar for its own holder goes ahead (and links the existing ABHA)
    body["full_name"] = "Lakshmi Iyer"
    assert fd.post("/api/abha/create/start", json=body).status_code == 200


def test_otp_is_single_use_limited_and_expires(login, db):
    fd = login("frontdesk")
    s = fd.post("/api/abha/link/start", json={"abha_id": "arjun.reddy@sbx"}).json()
    bad_otp = "000000" if s["demo_otp"] != "000000" else "111111"
    wrong = [fd.post("/api/abha/link/verify", json={"txn_id": s["txn_id"], "otp": bad_otp})
             for _ in range(3)]
    assert [w.status_code for w in wrong] == [422, 422, 422]
    assert "2 attempts left" in wrong[0].json()["error"]["message"]
    locked = fd.post("/api/abha/link/verify", json={"txn_id": s["txn_id"], "otp": s["demo_otp"]})
    assert locked.status_code == 429
    s = fd.post("/api/abha/link/start", json={"abha_id": "arjun.reddy@sbx"}).json()
    # Another user cannot use this OTP request
    other = login("admin").post("/api/abha/link/verify",
                                json={"txn_id": s["txn_id"], "otp": s["demo_otp"]})
    assert other.status_code == 403
    clock.advance(11 * 60)
    late = fd.post("/api/abha/link/verify", json={"txn_id": s["txn_id"], "otp": s["demo_otp"]})
    assert late.status_code == 410
    assert fd.post("/api/abha/link/start", json={"abha_id": "12345"}).status_code == 422
    assert fd.post("/api/abha/link/start",
                   json={"abha_id": "99-9999-9999-9999"}).status_code == 404
    # Only the front desk links ABHA
    assert login("clinician").post("/api/abha/link/start",
                                   json={"abha_id": "arjun.reddy@sbx"}).status_code == 403


def test_denied_consent_fetches_nothing_and_expiry_erases_records(login, db):
    fd = login("frontdesk")
    profile = _link(fd, "arjun.reddy@sbx")
    req = fd.post(f"/api/abha/profiles/{profile['id']}/consents").json()
    d = fd.post(f"/api/abha/consents/{req['consent']['id']}/decision",
                json={"decision": "deny"}).json()["consent"]
    assert d["status"] == "DENIED" and d["summary"] is None
    granted = _fetch(fd, profile["id"])
    n = lambda: db.scalar(select(func.count()).select_from(AbhaRecord)  # noqa: E731
                          .where(AbhaRecord.consent_id == granted["id"]))
    assert n() == 7
    clock.advance(31 * 86400)
    abha.purge(db)
    db.commit()
    c = db.get(AbhaConsent, granted["id"])
    db.refresh(c)
    assert n() == 0 and c.status == "EXPIRED"
    assert c.summary_json["inpatient"] == 3  # derived counts stay with the hospital record


def test_revoking_consent_erases_records_now(login, db):
    fd = login("frontdesk")
    profile = _link(fd, "fatima.begum@sbx")
    granted = _fetch(fd, profile["id"])
    r = fd.post(f"/api/abha/consents/{granted['id']}/revoke").json()["consent"]
    assert r["status"] == "REVOKED"
    assert not db.scalar(select(func.count()).select_from(AbhaRecord)
                         .where(AbhaRecord.consent_id == granted["id"]))


def test_admission_without_this_stay_fields(login, db):
    fd = login("frontdesk")
    r = fd.post("/api/encounters", json=_form(db, aadhaar=_aadhaar(), diag_1="428",
                                              diag_2="250.02"))
    assert r.status_code == 201, r.text
    enc = db.get(Encounter, r.json()["id"])
    assert all(getattr(enc, k) is None for k in THIS_STAY)
    clock.advance(3.5 * 86400)
    row = scoring.raw_row(enc, "PRE_DISCHARGE", db)
    assert row["time_in_hospital"] == 4 and row["number_diagnoses"] == 2
    assert row["num_lab_procedures"] is None  # unknown: the model uses its typical value
    assert scoring.raw_row(enc, "ADMISSION", db)["time_in_hospital"] is None


def test_icd9_search_understands_everyday_words_and_typos(login):
    fd = login("frontdesk")
    hit = lambda q: fd.get("/api/icd9/search", params={"q": q}).json()  # noqa: E731
    r = hit("feaver")
    assert r["corrected"] == "fever" and r["items"][0]["code"] == "780.60"
    assert hit("heart attack")["items"][0]["code"] == "410"
    assert hit("sugar")["items"][0]["code"] == "250"
    assert hit("high bp")["items"][0]["code"] == "401"
    assert hit("diarrhoea")["items"][0]["code"] == "787.91"
    assert hit("pnemonia")["items"][0]["code"] == "486"
    assert hit("428")["items"][0]["code"] == "428"
    assert fd.get("/api/icd9/code/401.9").json()["name"] == "Essential hypertension: Unspecified"
