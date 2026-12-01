"""Risk appears only after the doctor's "Evaluate for discharge"; doctors are mapped to
their department; the patient record names the care coordinator."""
import pytest
from sqlalchemy import select

from app.ml import paths
from app.models import Encounter, User
from app.services import scoring, workflow
from tests.helpers import make_encounter
from tests.test_admission_clock_reset import admission

pytestmark = pytest.mark.skipif(not paths.MODEL_PATH.exists(), reason="model not trained")


def test_no_risk_anywhere_until_the_doctor_evaluates(login, db):
    fd, doc = login("frontdesk"), login("clinician")
    e = fd.post("/api/encounters", json=admission(db)).json()
    eid = e["id"]
    # An earlier score (e.g. old data) exists but must not show before evaluation
    enc = db.get(Encounter, eid)
    scoring.score_encounter(db, enc)
    db.commit()
    assert workflow.latest_prediction(db, eid) is None
    detail = doc.get(f"/api/encounters/{eid}").json()
    assert detail["risk"] is None and detail["prediction"] is None
    assert detail["explanation"] is None and detail["prediction_history"] == []
    assert doc.get(f"/api/predictions/{eid}").status_code == 404
    assert doc.post(f"/api/predictions/score/{eid}").status_code == 409
    listed = doc.get("/api/encounters?band=HIGH").json()
    assert eid not in {r["id"] for r in (listed["items"] if isinstance(listed, dict) else listed)}
    summary = doc.get("/api/analytics/doctor-summary").json()
    row = next(p for p in summary["patients"] if p["id"] == eid)
    assert row["risk"] is None

    # The doctor evaluates: risk, band and drivers appear everywhere
    assert doc.post(f"/api/encounters/{eid}/evaluate").status_code == 200
    detail = doc.get(f"/api/encounters/{eid}").json()
    assert detail["risk"]["band"] in ("HIGH", "MEDIUM", "LOW")
    assert detail["explanation"]["increases"] and detail["evaluated_by"]
    assert doc.get(f"/api/predictions/{eid}").status_code == 200


def test_patient_record_shows_the_care_coordinator(login, db):
    fd, doc = login("frontdesk"), login("clinician")
    coord = db.scalar(select(User).where(User.username == "coordanita"))
    e = fd.post("/api/encounters", json=admission(
        db, assigned_coordinator_id=coord.id)).json()
    cc = doc.get(f"/api/encounters/{e['id']}").json()["care_coordinator"]
    assert cc["full_name"] == coord.full_name and cc["email"] == coord.email
    assert cc["department"] == "All departments"


def test_override_reasons_count_edited_plans(login, db):
    doc = login("clinician")
    rao = db.scalar(select(User).where(User.username == "drrao"))
    enc = make_encounter(db, 590, attending_clinician_id=rao.id)
    out = doc.post(f"/api/encounters/{enc.id}/evaluate").json()
    plan = out["plan"]
    actions = [{"id": i["id"], "description": i["description"],
                "due_offset_days": i["due_offset_days"]} for i in plan["interventions"][:-1]]
    r = doc.post(f"/api/encounters/{enc.id}/approve-discharge",
                 json={"actions": actions, "comment": "Dropped one action",
                       "readiness_reason": "Results reviewed on the ward round"})
    assert r.status_code == 200, r.text
    reasons = {x["reason"]: x["count"] for x in
               doc.get("/api/analytics/doctor-summary").json()["override_reasons"]}
    assert reasons.get("Edited AI plan before approving", 0) >= 1


def test_department_doctors_and_reassignment(db):
    from app.demo_seed import assign_department_doctors, ensure_dept_doctors

    try:
        enc = make_encounter(db, 12, department="Neurology")
        rao = db.scalar(select(User).where(User.username == "drrao"))
        enc.attending_clinician_id = rao.id
        db.flush()
        ensure_dept_doctors(db)
        assert rao.department.name == "General Medicine"
        neuro_doc = db.scalar(select(User).where(User.username == "drnair"))
        assert neuro_doc and neuro_doc.department.name == "Neurology"
        assign_department_doctors(db)
        assert db.get(User, enc.attending_clinician_id).department.name == "Neurology"
    finally:
        db.rollback()  # leave the shared test accounts as they were
        db.query(Encounter).filter(Encounter.patient_id == enc.patient_id).delete()
        db.commit()
