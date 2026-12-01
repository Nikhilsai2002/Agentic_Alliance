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

    # Follow-ups for admitted patients are the care coordinator's, not the front desk's
    when = (clock.now() + dt.timedelta(days=2)).isoformat()
    follow_up = {"encounter_id": e["id"], "starts_at": when, "location": "Cardiology OPD 2"}
    assert fd.post("/api/front-desk/appointments", json=follow_up).status_code == 403
    assert coord.post("/api/front-desk/appointments", json=follow_up).status_code == 201
    # The front desk books a check-up for a new caller
    dept = e["department"]["id"]
    booking = {"caller_name": "Caller One", "phone": "98111 22334", "department_id": dept,
               "starts_at": when, "reason": "General check-up"}
    appt = fd.post("/api/front-desk/bookings", json=booking)
    assert appt.status_code == 201, appt.text
    # ...but not for an existing patient (matched by phone)
    existing = fd.post("/api/front-desk/bookings", json={**booking, "phone": "+91 98000 01122"})
    assert existing.status_code == 409 and existing.json()["error"]["code"] == "existing_patient"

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

    # Summary reflects the front desk's own booking only (not the coordinator's follow-up)
    summary = fd.get("/api/analytics/front-desk-summary?days=30").json()
    assert summary["kpis"]["upcoming_appointments"] >= 1
    assert all(a["source"] == "phone_booking" for a in summary["appointments_upcoming"])
    assert any(a["patient_name"] == "Caller One" for a in summary["appointments_upcoming"])
    assert summary["kpis"]["consent_granted"] >= 1


def test_front_desk_bookings_calls_and_rescue(login, db):
    fd = login("frontdesk")
    dept = db.query(Encounter).first().department_id if db.query(Encounter).first() else 1
    soon = (clock.now() + dt.timedelta(hours=3)).isoformat()
    b = fd.post("/api/front-desk/bookings", json={
        "caller_name": "Caller Two", "phone": "9822233344", "department_id": dept,
        "starts_at": soon}).json()
    # Same caller again while booked: refused, reschedule instead
    again = fd.post("/api/front-desk/bookings", json={
        "caller_name": "Caller Two", "phone": "9822233344", "department_id": dept,
        "starts_at": soon})
    assert again.status_code == 409
    past = fd.post("/api/front-desk/bookings", json={
        "caller_name": "Caller Three", "phone": "9822233355", "department_id": dept,
        "starts_at": (clock.now() - dt.timedelta(days=1)).isoformat()})
    assert past.status_code == 422
    s = fd.get("/api/analytics/front-desk-summary").json()
    calls = {c["appointment_id"]: c for c in s["todays_calls"]}
    assert calls[b["id"]]["task_title"] == "Check-up reminder call"
    # No inside-patient (care plan) calls on the front desk list
    assert all(c["encounter_id"] is None for c in s["todays_calls"])

    # Six hours later the slot is missed: rescue call + rebook
    clock.advance(6 * 3600)
    s = fd.get("/api/analytics/front-desk-summary").json()
    assert any(m["id"] == b["id"] for m in s["missed_appointments"])
    assert {c["appointment_id"]: c for c in s["todays_calls"]}[b["id"]]["priority"] == "URGENT"
    new_time = (clock.now() + dt.timedelta(days=1)).isoformat()
    r = fd.patch(f"/api/front-desk/bookings/{b['id']}",
                 json={"action": "reschedule", "starts_at": new_time}).json()
    assert r["status"] == "BOOKED"
    arrived = fd.patch(f"/api/front-desk/bookings/{b['id']}", json={"action": "arrived"})
    assert arrived.json()["status"] == "COMPLETED"
    # Bookings are not visible to or editable by other roles
    assert login("coordinator").patch(f"/api/front-desk/bookings/{b['id']}",
                                      json={"action": "cancel"}).status_code == 403
    coord_view = login("coordinator").get("/api/analytics/front-desk-summary").json()
    assert all(a.get("source") != "phone_booking" for a in coord_view["appointments_upcoming"])


def test_coordinator_intake_is_scoped_to_own_patients(login, db):
    fd = login("frontdesk")
    from app.models import User
    suresh = db.query(User).filter_by(username="suresh").one()
    cardio = suresh.department_id
    mine = fd.post("/api/encounters", json=admission(db, department_id=cardio,
                                                     bed_number="")).json()
    enc = db.get(Encounter, mine["id"])
    enc.is_readmission, enc.assigned_coordinator_id = True, suresh.id
    other = fd.post("/api/encounters", json=admission(db, department_id=cardio,
                                                      bed_number="")).json()
    oe = db.get(Encounter, other["id"])
    oe.is_readmission, oe.assigned_coordinator_id = True, None
    db.commit()
    r = login("suresh").get("/api/dashboard/coordinator/intake").json()
    assert r["scope"] == "Cardiology"
    assert mine["id"] in {x["id"] for x in r["readmissions"]}
    assert other["id"] not in {x["id"] for x in r["readmissions"]}  # not his patient
    assert other["id"] in {x["id"] for x in r["unassigned"]}  # waiting for a coordinator
    assert login("frontdesk").get("/api/dashboard/coordinator/intake").status_code == 403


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
