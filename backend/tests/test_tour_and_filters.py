"""First-login guide flag (per user, server-side) and KPI deep-link filters."""
import pytest

from app.ml import paths
from tests.helpers import make_encounter


def test_new_user_sees_tour_once(login, client):
    admin = login("admin")
    admin.post("/api/users", json={"email": "tour.new@careguard.demo", "full_name": "Tour New",
                                   "role": "coordinator", "password": "a-long-password"})
    creds = {"email": "tour.new@careguard.demo", "password": "a-long-password"}
    first = client.post("/api/auth/login", json=creds).json()["user"]
    assert first["tour_completed"] is False
    assert client.post("/api/auth/tour", json={"completed": True}).json()["user"]["tour_completed"]
    client.post("/api/auth/logout")
    again = client.post("/api/auth/login", json=creds).json()["user"]
    assert again["tour_completed"] is True  # same user, next login: no guide
    # replay resets the flag only when asked
    assert client.post("/api/auth/tour", json={"completed": False}).json()["user"][
        "tour_completed"] is False


def test_session_reports_department_name(login):
    me = login("ravi").get("/api/auth/me").json()["user"]  # Cardiology-scoped clinician
    assert me["role"] == "clinician" and me["department_name"] == "Cardiology"
    assert login("clinician").get("/api/auth/me").json()["user"]["department_name"] is None


def test_tour_requires_login(client):
    client.post("/api/auth/logout")
    assert client.post("/api/auth/tour", json={"completed": True}).status_code == 401


@pytest.mark.skipif(not paths.MODEL_PATH.exists(), reason="model not trained")
def test_worklist_activity_filter_matches_dashboard_patient_counts(login, db):
    from app import clock
    from tests.test_workflow import _discharged_patient

    _discharged_patient(login("clinician"), db, 222)
    clock.advance(30 * 86400)  # everything becomes overdue
    coord = login("coordinator")
    dash = coord.get("/api/dashboard/coordinator").json()
    for activity, key in (("overdue", "overdue"), ("pending", "pending"),
                          ("completed", "completed")):
        rows = coord.get(f"/api/worklist?activity={activity}&mine=true").json()["items"]
        assert len(rows) == dash["patients"][key], activity
    assert coord.get("/api/worklist?activity=nonsense").status_code == 422


@pytest.mark.skipif(not paths.MODEL_PATH.exists(), reason="model not trained")
def test_kpi_filters_readiness_list_and_approved_plans(login, db):
    c = login("clinician")
    a = make_encounter(db, 40)
    b = make_encounter(db, 41)
    c.put(f"/api/encounters/{a.id}/discharge-readiness",
          json={"readiness": "DISCHARGE_POSTPONED", "reason": "Awaiting labs"})
    c.put(f"/api/encounters/{b.id}/discharge-readiness",
          json={"readiness": "NOT_FIT_FOR_DISCHARGE", "reason": "Observation"})
    r = c.get("/api/encounters?readiness=DISCHARGE_POSTPONED,NOT_FIT_FOR_DISCHARGE&page_size=100")
    ids = {e["id"] for e in r.json()["items"]}
    assert {a.id, b.id} <= ids
    assert c.get("/api/encounters?readiness=BOGUS").status_code == 422

    plan = c.post(f"/api/recommendations/{a.id}/generate").json()
    c.put(f"/api/clinical-reviews/{plan['id']}/modify",
          json={"actions": [{"description": "Call in 2 days", "due_offset_days": 2}]})
    approved = c.get("/api/encounters?plan_status=APPROVED&page_size=100").json()["items"]
    assert a.id in {e["id"] for e in approved}  # modified-and-approved counts as approved
