"""New admission from the UI, Time Machine, and reset-to-four-roles."""
import pytest
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import Session

from app import clock
from app.db import Base
from app.ml import paths
from app.models import Department, Encounter, Patient, User
from app.seed import DEMO_DEFAULT_PASSWORD, seed_reference

pytestmark = pytest.mark.skipif(not paths.MODEL_PATH.exists(), reason="model not trained")


def admission(db, **over):
    dept = db.scalar(select(Department).where(Department.name == "Cardiology"))
    body = {
        "full_name": "Test Admission", "gender": "Female", "age": "[70-80)",
        "department_id": dept.id, "admission_type_id": 1, "admission_source_id": 7,
        "time_in_hospital": 6, "num_lab_procedures": 55, "num_procedures": 1,
        "num_medications": 18, "number_diagnoses": 9, "number_outpatient": 0,
        "number_emergency": 1, "number_inpatient": 3, "diag_1": "428", "A1Cresult": ">8",
        "change": "Ch", "diabetesMed": "Yes", "insulin": "Up",
    }
    body.update(over)
    return body


def test_new_admission_is_scored_and_gets_generated_mrn(login, db):
    c = login("clinician")
    r = c.post("/api/encounters", json=admission(db))
    assert r.status_code == 201, r.text
    e = r.json()
    assert e["patient"]["mrn"].startswith("P") and e["encounter_code"].startswith("ENC")
    assert e["status"] == "ADMITTED" and e["scored"] is True and e["risk"]["band"]
    detail = c.get(f"/api/encounters/{e['id']}").json()
    assert detail["prediction"]["probability"] == e["risk"]["probability"]


def test_existing_mrn_is_a_readmission_and_double_admission_is_blocked(login, db):
    c = login("admin")
    first = c.post("/api/encounters", json=admission(db, mrn="P7001")).json()
    assert first["readmission"] is False
    dup = c.post("/api/encounters", json=admission(db, mrn="P7001"))
    assert dup.status_code == 409  # still admitted
    enc = db.get(Encounter, first["id"])
    c.put(f"/api/encounters/{enc.id}/discharge-readiness",
          json={"readiness": "FIT_FOR_DISCHARGE", "reason": "test"})
    assert c.post(f"/api/encounters/{enc.id}/discharge").status_code == 200
    again = c.post("/api/encounters", json=admission(db, mrn="P7001")).json()
    assert again["readmission"] is True
    p = db.scalar(select(Patient).where(Patient.mrn == "P7001"))
    assert db.scalar(select(func.count()).select_from(Encounter)
                     .where(Encounter.patient_id == p.id)) == 2


def test_admission_validation_and_roles(login, db):
    c = login("clinician")
    bad = c.post("/api/encounters", json=admission(db, diag_1="heart", age="old"))
    assert bad.status_code == 422
    assert login("coordinator").post("/api/encounters", json=admission(db)).status_code == 403
    gm = db.scalar(select(Department).where(Department.name == "General Medicine"))
    # Dr. Ravi is Cardiology-scoped: cannot admit to General Medicine
    assert login("ravi").post("/api/encounters",
                              json=admission(db, department_id=gm.id)).status_code == 403


def test_time_machine_moves_clock_and_is_admin_only(login):
    admin = login("admin")
    assert login("clinician").post("/api/demo/advance", json={"hours": 24}).status_code == 403
    before = admin.get("/api/demo/clock").json()
    r = admin.post("/api/demo/advance", json={"hours": 48}).json()
    assert r["offset_hours"] == before["offset_hours"] + 48 and r["simulated"] is True
    assert admin.get("/api/health").json()["clock_offset_seconds"] == r["offset_seconds"]
    assert admin.post("/api/demo/clock/reset").json()["offset_seconds"] == 0
    assert clock.get_offset_seconds() == 0


def test_reset_keeps_only_the_four_role_accounts():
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
        assert [u.username for u in users] == ["admin", "coordanita", "drrao", "leader"]
        assert all(u.department_id is None and u.tour_completed_at is None for u in users)
        assert db.scalar(select(func.count()).select_from(Patient)) == 0
        assert db.scalar(select(func.count()).select_from(Department)) == 0
        assert out["extra_users_removed"] == 1
        from app.security import verify_password
        assert verify_password(DEMO_DEFAULT_PASSWORD, users[0].password_hash)
