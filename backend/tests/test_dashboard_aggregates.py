"""RBAC, scoping, and aggregate tests for Phase 3 role-based dashboard endpoints."""
import datetime as dt

from app import clock
from app.models import Encounter, EncounterStatus
from tests.test_admission_clock_reset import admission


def test_admin_summary_rbac_and_shape(login):
    admin = login("admin")
    r = admin.get("/api/analytics/admin-summary?days=30")
    assert r.status_code == 200, r.text
    body = r.json()
    assert "users_by_role" in body and "departments" in body and "messaging" in body
    assert "login_trend" in body and "demo" in body
    assert "kpis" in body and "sparklines" in body and "activity_trend" in body
    assert body["kpis"]["total_users"] >= 5
    for other in ("frontdesk", "clinician", "coordinator", "leader"):
        assert login(other).get("/api/analytics/admin-summary").status_code == 403


def test_front_desk_summary_and_quick_actions(login, db):
    fd = login("frontdesk")
    coord = login("coordinator")
    e = fd.post("/api/encounters", json=admission(db, phone_e164="+919800001122")).json()
    assert fd.get("/api/analytics/front-desk-summary?days=7").status_code == 200
    assert coord.get("/api/analytics/front-desk-summary?days=7").status_code == 200
    assert login("leader").get("/api/analytics/front-desk-summary").status_code == 403
    assert login("clinician").get("/api/analytics/front-desk-summary").status_code == 403

    # Book appointment
    when = (clock.now() + dt.timedelta(days=2)).isoformat()
    appt = fd.post(
        "/api/front-desk/appointments",
        json={"encounter_id": e["id"], "starts_at": when, "location": "Cardiology OPD 2"},
    )
    assert appt.status_code == 201, appt.text

    # Record consent
    consent = fd.post(
        "/api/front-desk/consents",
        json={"patient_id": e["patient"]["id"], "channel": "whatsapp", "language": "en"},
    )
    assert consent.status_code == 201, consent.text

    # Generate wa.me link without clinical diagnoses or medication names
    wa = fd.post("/api/front-desk/wa-link", json={"encounter_id": e["id"], "template": "checkin_invite"})
    assert wa.status_code == 200, wa.text
    txt = wa.json()["text"].lower()
    for term in ("diabetes", "insulin", "metformin", "diagnosis"):
        assert term not in txt

    # Summary reflects booked appointment & granted consent
    summary = fd.get("/api/analytics/front-desk-summary?days=30").json()
    assert summary["kpis"]["upcoming_appointments"] >= 1
    assert summary["kpis"]["consent_granted"] >= 1


def test_doctor_summary_scoping_and_no_leak(login, db):
    fd = login("frontdesk")
    doc = login("clinician")
    e = fd.post("/api/encounters", json=admission(db)).json()
    doc.post(f"/api/encounters/{e['id']}/evaluate")

    r = doc.get("/api/analytics/doctor-summary?days=30")
    assert r.status_code == 200, r.text
    data = r.json()
    assert "pending_reviews" in data and "readiness_funnel" in data
    assert "readiness_gaps_heatmap" in data and "risk_trajectories" in data

    # Department-scoped clinician (Dr. Ravi in Cardiology) cannot see other-dept data
    assert login("ravi").get("/api/analytics/doctor-summary").status_code == 200
    assert login("frontdesk").get("/api/analytics/doctor-summary").status_code == 403
    assert login("leader").get("/api/analytics/doctor-summary").status_code == 403
    # Admin can view filtered census list (/api/encounters) but not individual clinical detail
    assert login("admin").get("/api/encounters").status_code == 200
    assert login("admin").get(f"/api/encounters/{e['id']}").status_code == 403
    assert login("admin").get(f"/api/briefs/{e['id']}").status_code == 403


def test_leadership_summary_aggregate_only_no_identifiers(login, db):
    fd = login("frontdesk")
    e = fd.post("/api/encounters", json=admission(db, full_name="Unique Leader Check Name")).json()
    login("clinician").post(f"/api/encounters/{e['id']}/evaluate")
    enc_row = db.get(Encounter, e["id"])
    enc_row.status = EncounterStatus.DISCHARGED
    enc_row.discharged_at = clock.now()
    db.commit()

    leader = login("leader")
    r = leader.get("/api/analytics/leadership-summary?days=90")
    assert r.status_code == 200, r.text
    raw_text = r.text
    assert "Unique Leader Check Name" not in raw_text
    assert e["patient"]["mrn"] not in raw_text
    body = r.json()
    assert "monthly_trend" in body and "messaging_funnel" in body
    assert "drift_psi" in body and "subgroup_fairness" in body
    for other in ("frontdesk", "clinician", "coordinator"):
        assert login(other).get("/api/analytics/leadership-summary").status_code == 403
