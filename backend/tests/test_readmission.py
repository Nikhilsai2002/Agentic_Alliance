"""One-click 30-day readmission: a discharged patient on an active care plan gets worse and
is readmitted on any day 1-30; assignment, bed and closing the old plan are automatic."""
import pytest
from sqlalchemy import select

from app import clock
from app.ml import paths
from app.models import (
    Encounter,
    Escalation,
    EscalationStatus,
    Intervention,
    InterventionStatus,
    Notification,
    Outcome,
    TriageColour,
    User,
)
from tests.test_workflow import _discharged_patient

pytestmark = pytest.mark.skipif(not paths.MODEL_PATH.exists(), reason="model not trained")


def _discharged(login, db, i=590):
    """Discharged with an active care plan, attended by the demo doctor."""
    prev = _discharged_patient(login, db, i=i)
    prev.attending_clinician_id = db.scalar(select(User.id).where(
        User.email == "dr.rao@careguard.demo"))
    db.commit()
    return prev


def test_coordinator_readmits_on_day_15_everything_automatic(login, db):
    prev = _discharged(login, db)
    coord = login("coordinator")
    # A worsening call raised an escalation; it must close with the readmission
    db.add(Escalation(encounter_id=prev.id, source="coordinator", severity=TriageColour.AMBER,
                      sla_ack_minutes=120, reported_concern="Breathless at rest",
                      status=EscalationStatus.OPEN))
    db.commit()
    open_before = db.scalars(select(Intervention).where(
        Intervention.encounter_id == prev.id,
        Intervention.status.in_([InterventionStatus.ASSIGNED, InterventionStatus.IN_PROGRESS]))).all()
    assert open_before
    clock.advance(14 * 86400 + 3600)  # during the 15th day after discharge

    pv = coord.get(f"/api/encounters/{prev.id}/readmit-preview").json()
    assert pv["allowed"] and pv["day_after_discharge"] == 15
    assert pv["doctor"]["same_as_before"] and pv["coordinator"] and pv["bed"]
    assert pv["closes"]["open_activities"] == len(open_before) and pv["closes"]["open_escalations"] == 1

    r = coord.post(f"/api/encounters/{prev.id}/readmit",
                   json={"reason": "Breathless on follow-up call", "route": "referral"})
    assert r.status_code == 201, r.text
    new = r.json()
    assert new["status"] == "ADMITTED" and new["is_readmission"] and new["high_priority"]
    assert new["readmission_of_id"] == prev.id and new["bed_number"]
    assert new["attending_id"] == prev.attending_clinician_id and new["coordinator_id"]
    assert new["risk"] is None and new["doctor_status"] == "AWAITING_EVALUATION"
    enc = db.get(Encounter, new["id"])
    db.refresh(prev)
    assert enc.diag_1 == prev.diag_1 and enc.number_inpatient == (prev.number_inpatient or 0) + 1
    assert enc.admission_type_id == 2 and enc.admission_source_id == 1

    # Old stay closed: outcome READMITTED, activities cancelled, escalation resolved
    assert db.scalar(select(Outcome).where(Outcome.encounter_id == prev.id)).status.value == "READMITTED_30D"
    for iv in open_before:
        db.refresh(iv)
        assert iv.status == InterventionStatus.CANCELLED and "day 15" in iv.coordinator_comments
    esc = db.scalar(select(Escalation).where(Escalation.encounter_id == prev.id))
    assert esc.status == EscalationStatus.RESOLVED and "Readmitted" in esc.resolution_note
    # Doctor and front desk told; the doctor sees it in My patients, newest first
    titles = [n.title for n in db.scalars(
        select(Notification).where(Notification.ref == f"encounter:{new['id']}"))]
    assert any("READMISSION assigned to you" in t for t in titles)
    assert any("Readmission arriving" in t for t in titles)
    assert login("clinician").get("/api/doctor/queue").json()["items"][0]["id"] == new["id"]
    # Linked both ways; worklist shows the old plan as readmitted
    detail = login("clinician").get(f"/api/encounters/{new['id']}").json()
    assert detail["readmission_link"]["of"]["day_after_discharge"] == 15
    old = login("clinician").get(f"/api/encounters/{prev.id}").json()
    assert old["readmission_link"]["as"]["id"] == new["id"]
    row = next(w for w in coord.get("/api/worklist").json()["items"] if w["id"] == prev.id)
    assert row["task_status"] == "READMITTED"
    # Not twice
    again = coord.post(f"/api/encounters/{prev.id}/readmit", json={"reason": "again"})
    assert again.status_code == 409


def test_readmit_day_29_ok_day_31_refused_and_front_desk_can_readmit(login, db):
    prev = _discharged(login, db, i=591)
    clock.advance(28 * 86400 + 60)  # day 29
    fd = login("frontdesk")
    assert fd.get(f"/api/encounters/{prev.id}/readmit-preview").json()["day_after_discharge"] == 29
    r = fd.post(f"/api/encounters/{prev.id}/readmit", json={"reason": "Arrived at emergency"})
    assert r.status_code == 201 and r.json()["is_readmission"]
    assert db.get(Encounter, r.json()["id"]).admission_type_id == 1  # emergency by default

    late = _discharged(login, db, i=592)
    clock.advance(31 * 86400)
    pv = fd.get(f"/api/encounters/{late.id}/readmit-preview").json()
    assert not pv["allowed"] and "More than 30 days" in pv["problem"]
    assert fd.post(f"/api/encounters/{late.id}/readmit", json={"reason": "x" * 5}).status_code == 409
    assert login("admin").post(f"/api/encounters/{late.id}/readmit",
                               json={"reason": "x" * 5}).status_code == 403


def test_coordinator_readmits_only_after_education_then_appointment_confirmation(login, db):
    prev = _discharged(login, db, i=594)
    plan_id = db.scalar(select(Intervention.plan_id).where(Intervention.encounter_id == prev.id))
    # Add the two closing steps first, so ordering is not just insertion order
    for key, desc in (("appointment_confirmation", "Appointment confirmation"),
                      ("patient_education", "Patient education on warning signs and medicines")):
        db.add(Intervention(plan_id=plan_id, encounter_id=prev.id, intervention_type=key,
                            description=desc, due_offset_days=1,
                            status=InterventionStatus.IN_PROGRESS, due_at=clock.now()))
    db.commit()
    coord = login("coordinator")
    ivs = coord.get(f"/api/encounters/{prev.id}").json()["plan"]["interventions"]
    assert [i["intervention_type"] for i in ivs][-2:] == ["patient_education",
                                                          "appointment_confirmation"]
    link = coord.get(f"/api/encounters/{prev.id}").json()["readmission_link"]["window"]
    assert link["awaiting_patient"] == ["Patient education on warning signs and medicines",
                                        "Appointment confirmation"]
    pv = coord.get(f"/api/encounters/{prev.id}/readmit-preview").json()
    assert not pv["allowed"] and "Patient education" in pv["problem"]
    assert coord.post(f"/api/encounters/{prev.id}/readmit",
                      json={"reason": "Worse on call"}).status_code == 409
    # The doctor is not held (clinical decision)
    assert login("clinician").get(f"/api/encounters/{prev.id}/readmit-preview").json()["allowed"]
    for iv in ivs[-2:]:
        r = coord.put(f"/api/interventions/{iv['id']}/status", json={"status": "COMPLETED"})
        assert r.status_code == 200, r.text
    assert coord.get(f"/api/encounters/{prev.id}/readmit-preview").json()["allowed"]
    assert coord.post(f"/api/encounters/{prev.id}/readmit",
                      json={"reason": "Patient agreed to come in"}).status_code == 201


def test_inactive_doctor_is_replaced_by_a_department_doctor(login, db):
    prev = _discharged(login, db, i=593)
    doc = db.get(User, prev.attending_clinician_id)
    other = User(username="drstandin", email="drstandin@careguard.demo",
                 full_name="Dr. Stand-in", role=doc.role, department_id=prev.department_id,
                 password_hash=doc.password_hash, is_active=True)
    db.add(other)
    doc.is_active = False
    db.commit()
    try:
        pv = login("coordinator").get(f"/api/encounters/{prev.id}/readmit-preview").json()
        assert pv["doctor"]["id"] == other.id and not pv["doctor"]["same_as_before"]
    finally:
        doc.is_active = True
        other.is_active = False
        db.commit()
