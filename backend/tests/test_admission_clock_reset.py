"""Front Desk admission + 30-day readmission intake, Time Machine, reset-to-five-roles."""
import secrets

import pytest
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import Session

from app import clock
from app.db import Base
from app.ml import paths
from app.models import Department, Encounter, Notification, Outcome, Patient, User
from app.seed import DEMO_DEFAULT_PASSWORD, seed_reference
from tests.helpers import set_up_activities

pytestmark = pytest.mark.skipif(not paths.MODEL_PATH.exists(), reason="model not trained")


def doctor_id(db, username="drrao"):
    return db.scalar(select(User).where(User.username == username)).id


def admission(db, **over):
    dept = db.scalar(select(Department).where(Department.name == "Cardiology"))
    body = {
        # a fresh Aadhaar per call (module may be imported under two names)
        "full_name": "Test Admission", "aadhaar": f"9{secrets.randbelow(10**11):011d}",
        "gender": "Female", "age": "[70-80)",
        "department_id": dept.id, "ward": "Ward 3", "bed_number": "12",
        "attending_clinician_id": doctor_id(db),
        "admission_type_id": 1, "admission_source_id": 7,
        "time_in_hospital": 6, "num_lab_procedures": 55, "num_procedures": 1,
        "num_medications": 18, "number_diagnoses": 9, "number_outpatient": 0,
        "number_emergency": 1, "number_inpatient": 3, "diag_1": "428", "A1Cresult": ">8",
        "change": "Ch", "diabetesMed": "Yes", "insulin": "Up",
    }
    body.update(over)
    return body


def test_front_desk_admission_assigns_doctor_and_is_not_scored(login, db):
    fd = login("frontdesk")
    r = fd.post("/api/encounters", json=admission(db))
    assert r.status_code == 201, r.text
    e = r.json()
    assert e["patient"]["mrn"].startswith("P") and e["encounter_code"].startswith("ENC")
    assert e["status"] == "ADMITTED" and e["risk"] is None  # doctor evaluates later
    assert e["ward"] == "Ward 3" and e["attending"] and e["doctor_status"] == "AWAITING_EVALUATION"
    assert db.scalar(select(Notification).where(Notification.ref == f"encounter:{e['id']}"))
    # Front Desk never sees risk, even after a doctor evaluates
    login("clinician").post(f"/api/encounters/{e['id']}/evaluate")
    assert fd.get(f"/api/encounters/{e['id']}").json()["risk"] is None
    assert "prediction" not in fd.get(f"/api/encounters/{e['id']}").json()


def test_readmission_within_30_days_closes_loop(login, db):
    fd = login("frontdesk")
    who = {"full_name": "Lakshmi Iyer", "aadhaar": "2345 6789 0123"}
    first = fd.post("/api/encounters", json=admission(db, mrn="P7001", number_inpatient=2,
                                                      **who)).json()
    assert first["readmission"] is False
    again_now = fd.post("/api/encounters", json=admission(db, **who))
    assert again_now.status_code == 409 and again_now.json()["error"]["code"] == "already_admitted"
    doc = login("clinician")
    doc.post(f"/api/encounters/{first['id']}/evaluate")
    plan = doc.get(f"/api/encounters/{first['id']}").json()["plan"]
    actions = [{"id": i["id"], "description": i["description"],
                "due_offset_days": i["due_offset_days"]} for i in plan["interventions"]]
    ok = doc.post(f"/api/encounters/{first['id']}/approve-discharge",
                  json={"actions": actions, "readiness_reason": "test"})
    assert ok.status_code == 200, ok.text
    set_up_activities(login("coordinator"), first["id"])
    out = login("coordinator").post(f"/api/encounters/{first['id']}/discharge",
                                    json={"reason": "test"})
    assert out.status_code == 200, out.text
    clock.advance(10 * 86400)
    # Automatic match: name (any case/spacing) + Aadhaar, no MRN typed
    check = fd.post("/api/admissions/identify",
                    json={"full_name": "  lakshmi   IYER ", "aadhaar": "234567890123"}).json()
    assert check["match"] == "existing" and check["patient"]["mrn"] == "P7001"
    assert check["within_30_days"] is True and check["patient"]["aadhaar_last4"] == "0123"
    clash = fd.post("/api/admissions/identify",
                    json={"full_name": "Meena Rao", "aadhaar": "234567890123"}).json()
    assert clash["match"] == "conflict" and "P7001" in clash["message"]
    assert "Lakshmi" not in clash["message"]  # name is masked
    new = fd.post("/api/admissions/identify",
                  json={"full_name": "Lakshmi Iyer", "aadhaar": "234567890124"}).json()
    assert new["match"] == "new" and new["next_mrn"].startswith("P")
    again = fd.post("/api/encounters", json=admission(db, number_inpatient=0, **who)).json()
    assert again["readmission"] is True and again["high_priority"] is True
    enc = db.get(Encounter, again["id"])
    assert enc.number_inpatient == 3 and enc.readmission_of_id == first["id"]
    db.expire_all()
    out = db.scalar(select(Outcome).where(Outcome.encounter_id == first["id"]))
    assert out.status.value == "READMITTED_30D"
    p = db.scalar(select(Patient).where(Patient.mrn == "P7001"))
    assert db.scalar(select(func.count()).select_from(Encounter)
                     .where(Encounter.patient_id == p.id)) == 2
    assert p.aadhaar_last4 == "0123" and "234567890123" not in (p.aadhaar_hash or "")
    bad = fd.post("/api/encounters", json=admission(db, aadhaar="123456789012"))
    assert bad.status_code == 422  # Aadhaar never starts with 0 or 1


def test_admission_validation_and_roles(login, db):
    fd = login("frontdesk")
    assert fd.post("/api/encounters", json=admission(db, diag_1="heart", age="old")).status_code == 422
    for role in ("clinician", "coordinator", "admin"):
        assert login(role).post("/api/encounters", json=admission(db)).status_code == 403
    gm = db.scalar(select(Department).where(Department.name == "General Medicine"))
    # Dr. Ravi works in Cardiology: cannot be the doctor for a General Medicine patient
    bad = fd.post("/api/encounters", json=admission(db, department_id=gm.id,
                                                     attending_clinician_id=doctor_id(db, "drravi")))
    assert bad.status_code == 422


def test_time_machine_moves_clock_and_is_admin_only(login):
    admin = login("admin")
    assert login("clinician").post("/api/demo/advance", json={"hours": 24}).status_code == 403
    before = admin.get("/api/demo/clock").json()
    r = admin.post("/api/demo/advance", json={"hours": 48}).json()
    assert r["offset_hours"] == before["offset_hours"] + 48 and r["simulated"] is True
    assert admin.get("/api/health").json()["clock_offset_seconds"] == r["offset_seconds"]
    assert admin.post("/api/demo/clock/reset").json()["offset_seconds"] == 0
    assert clock.get_offset_seconds() == 0


def test_reset_keeps_only_the_five_role_accounts():
    from app.reset_data import reset_to_roles
    from tests.helpers import make_encounter

    eng = create_engine("sqlite://")
    Base.metadata.create_all(eng)
    with Session(eng) as db:
        seed_reference(db)
        db.add(User(email="extra@example.org", username="extra", full_name="Extra",
                    role="clinician", password_hash="x"))
        db.commit()
        make_encounter(db, 1)
        out = reset_to_roles(db)
        users = db.scalars(select(User).order_by(User.username)).all()
        assert [u.username for u in users] == ["admin", "coordanita", "drrao", "frontdesk",
                                               "leader"]
        assert all(u.department_id is None and u.tour_completed_at is None for u in users)
        assert db.scalar(select(func.count()).select_from(Patient)) == 0
        assert db.scalar(select(func.count()).select_from(Department)) == 0
        assert out["extra_users_removed"] == 1
        from app.security import verify_password
        assert verify_password(DEMO_DEFAULT_PASSWORD, users[0].password_hash)
