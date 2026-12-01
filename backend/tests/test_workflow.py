"""Clinical workflow acceptance tests (spec §4 F04, §5 U09, §13.1, evaluator scenarios)."""
import io

import pytest
from sqlalchemy import select

from app import clock
from app.ml import paths
from app.models import Escalation, Intervention, Notification
from tests.helpers import make_encounter, set_up_activities

pytestmark = pytest.mark.skipif(not paths.MODEL_PATH.exists(), reason="model not trained")


def _plan(c, enc_id):
    r = c.post(f"/api/recommendations/{enc_id}/generate")
    assert r.status_code == 200, r.text
    return r.json()


def _tick(c, enc_id, owner):
    for item in c.get(f"/api/readiness/{enc_id}").json():
        if item["owner_role"] == owner:
            r = c.put(f"/api/readiness/{enc_id}/{item['item_key']}", json={"status": "DONE"})
            assert r.status_code == 200, r.text


def _discharged_patient(login, db, i=590):
    """Doctor approves + ticks their items; coordinator ticks theirs and confirms discharge."""
    c, coord = login("clinician"), login("coordinator")
    enc = make_encounter(db, i)
    plan = _plan(c, enc.id)
    assert c.post(f"/api/clinical-reviews/{plan['id']}/approve", json={}).status_code == 200
    _tick(c, enc.id, "clinician")
    assert c.put(f"/api/encounters/{enc.id}/discharge-readiness",
                 json={"readiness": "FIT_FOR_DISCHARGE"}).status_code == 200
    _tick(coord, enc.id, "coordinator")
    set_up_activities(coord, enc.id)
    r = coord.post(f"/api/encounters/{enc.id}/discharge")
    assert r.status_code == 200 and r.json()["status"] == "DISCHARGED", r.text
    return enc


def test_checklist_items_belong_to_their_owner_and_handover(login, db):
    """Doctor ticks only doctor items; coordinator items open after the doctor approves;
    the coordinator confirms discharge (reason needed while their items are open)."""
    doc, coord = login("clinician"), login("coordinator")
    enc = make_encounter(db, 77)
    plan = _plan(doc, enc.id)
    items = doc.get(f"/api/readiness/{enc.id}").json()
    mine = next(i["item_key"] for i in items if i["owner_role"] == "clinician")
    theirs = next(i["item_key"] for i in items if i["owner_role"] == "coordinator")
    assert doc.put(f"/api/readiness/{enc.id}/{theirs}", json={"status": "DONE"}).status_code == 403
    assert coord.put(f"/api/readiness/{enc.id}/{mine}", json={"status": "DONE"}).status_code == 403
    assert coord.put(f"/api/readiness/{enc.id}/{theirs}",
                     json={"status": "DONE"}).status_code == 409  # doctor has not approved
    assert login("admin").put(f"/api/readiness/{enc.id}/{mine}",
                              json={"status": "DONE"}).status_code == 403
    _tick(doc, enc.id, "clinician")
    # coordinator items no longer block the doctor's FIT decision
    doc.post(f"/api/clinical-reviews/{plan['id']}/approve", json={})
    assert doc.put(f"/api/encounters/{enc.id}/discharge-readiness",
                   json={"readiness": "FIT_FOR_DISCHARGE"}).status_code == 200
    assert doc.post(f"/api/encounters/{enc.id}/discharge").status_code == 403  # not the doctor
    detail = coord.get(f"/api/encounters/{enc.id}").json()
    assert detail["handover_pending"] and detail["doctor_status"] == "AWAITING_COORDINATOR"
    assert enc.id in {h["id"] for h in coord.get("/api/handovers").json()["items"]}
    assert doc.put(f"/api/readiness/{enc.id}/{mine}",
                   json={"status": "NOT_STARTED"}).status_code == 409  # locked after approval
    # Care activities must be set up (scheduled / done / cancelled) before discharge
    not_set = coord.post(f"/api/encounters/{enc.id}/discharge")
    assert not_set.status_code == 422
    assert not_set.json()["error"]["code"] == "activities_not_set_up"
    assert detail["activities_to_set_up"] > 0
    assert set_up_activities(coord, enc.id) == detail["activities_to_set_up"]
    blocked = coord.post(f"/api/encounters/{enc.id}/discharge")
    assert blocked.status_code == 422 and blocked.json()["error"]["code"] == "open_checklist_items"
    assert coord.put(f"/api/readiness/{enc.id}/{theirs}", json={"status": "DONE"}).status_code == 200
    ok = coord.post(f"/api/encounters/{enc.id}/discharge", json={"reason": "Family transport"})
    assert ok.status_code == 200 and ok.json()["status"] == "DISCHARGED"
    done = {i["item_key"]: i for i in coord.get(f"/api/encounters/{enc.id}").json()["readiness_items"]}
    assert done[mine]["done_by"] and done[theirs]["done_by"]


def test_plan_actions_are_linked_to_band_and_drivers(login, db):
    c = login("clinician")
    enc = make_encounter(db, 590)
    c.post(f"/api/predictions/score/{enc.id}")
    plan = _plan(c, enc.id)
    assert plan["status"] == "PENDING"
    assert plan["interventions"]
    for iv in plan["interventions"]:
        assert iv["display_status"] == "AWAITING_APPROVAL"
        assert "risk band" in iv["rationale"]


def test_not_fit_patient_never_gets_coordinator_tasks(login, db):
    """Evaluator scenario P1025: NOT_FIT -> stays inpatient, no follow-up activated."""
    c = login("clinician")
    enc = make_encounter(db, 591)
    plan = _plan(c, enc.id)
    c.post(f"/api/clinical-reviews/{plan['id']}/approve", json={})
    no_reason = c.put(f"/api/encounters/{enc.id}/discharge-readiness",
                      json={"readiness": "NOT_FIT_FOR_DISCHARGE"})
    assert no_reason.status_code == 422
    r = c.put(f"/api/encounters/{enc.id}/discharge-readiness",
              json={"readiness": "NOT_FIT_FOR_DISCHARGE",
                    "reason": "Requires continued inpatient observation."})
    assert r.status_code == 200 and r.json()["status"] == "ADMITTED"
    assert login("coordinator").post(f"/api/encounters/{enc.id}/discharge").status_code == 422
    active = db.scalars(select(Intervention).where(
        Intervention.encounter_id == enc.id,
        Intervention.status.in_(["ASSIGNED", "IN_PROGRESS"]))).all()
    assert active == []
    rows = login("coordinator").get("/api/worklist").json()["items"]
    assert enc.id not in {row["id"] for row in rows}


def test_fit_with_open_checklist_items_needs_a_reason(login, db):
    c = login("clinician")
    enc = make_encounter(db, 12)
    r = c.put(f"/api/encounters/{enc.id}/discharge-readiness",
              json={"readiness": "FIT_FOR_DISCHARGE"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "open_checklist_items"
    ok = c.put(f"/api/encounters/{enc.id}/discharge-readiness",
               json={"readiness": "FIT_FOR_DISCHARGE", "reason": "Family will arrange transport"})
    assert ok.status_code == 200


def test_score_never_changes_readiness(login, db):
    c = login("clinician")
    enc = make_encounter(db, 595)
    before = c.get(f"/api/encounters/{enc.id}").json()["readiness"]
    c.post(f"/api/predictions/score/{enc.id}")
    assert c.get(f"/api/encounters/{enc.id}").json()["readiness"] == before


def test_reject_requires_reason_and_coordinator_cannot_review(login, db):
    c = login("clinician")
    enc = make_encounter(db, 20)
    plan = _plan(c, enc.id)
    assert login("coordinator").post(
        f"/api/clinical-reviews/{plan['id']}/approve", json={}).status_code == 403
    bad = c.post(f"/api/clinical-reviews/{plan['id']}/reject", json={"reason_code": ""})
    assert bad.status_code == 422
    ok = c.post(f"/api/clinical-reviews/{plan['id']}/reject",
                json={"reason_code": "already_arranged", "comment": "GP follow-up booked"})
    assert ok.json()["status"] == "REJECTED"
    assert all(i["status"] == "REJECTED" for i in ok.json()["interventions"])


def test_modify_records_diff_and_activates_on_discharge(login, db):
    c = login("clinician")
    enc = make_encounter(db, 580)
    plan = _plan(c, enc.id)
    keep = plan["interventions"][0]
    r = c.put(f"/api/clinical-reviews/{plan['id']}/modify", json={
        "actions": [{"id": keep["id"], "description": keep["description"] + " (pharmacist)",
                     "due_offset_days": 1},
                    {"description": "Dietitian phone consult", "due_offset_days": 4}],
        "comment": "Adjusted"})
    assert r.status_code == 200 and r.json()["status"] == "MODIFIED"
    statuses = sorted(i["status"] for i in r.json()["interventions"])
    assert statuses.count("APPROVED") == 2
    audit = login("admin").get("/api/audit-history?action=plan.modify").json()["items"][0]
    assert audit["details"]["diff"]["added"] and audit["details"]["diff"]["changed"]


def test_discharge_activates_assigned_activities_with_due_dates(login, db):
    enc = _discharged_patient(login, db)
    ivs = db.scalars(select(Intervention).where(Intervention.encounter_id == enc.id)).all()
    db.expire_all()
    # Set up before discharge, so every activity starts the follow-up already scheduled
    scheduled = [i for i in db.scalars(select(Intervention).where(
        Intervention.encounter_id == enc.id)) if i.status.value == "IN_PROGRESS"]
    assert scheduled and len(scheduled) == len(ivs)
    assert all(i.due_at and i.scheduled_for and i.assigned_coordinator_id for i in scheduled)
    rows = login("coordinator").get("/api/worklist").json()["items"]
    assert enc.id in {row["id"] for row in rows}


def test_every_approved_plan_has_plain_language_instructions(login, db):
    """A plan approved without Evaluate's AI draft still gets the standard patient guide."""
    enc = _discharged_patient(login, db, 120)
    plan = login("coordinator").get(f"/api/encounters/{enc.id}").json()["plan"]
    assert plan["guide_text"] and "112" in plan["guide_text"]
    assert plan["guide_ai_drafted"] is False


def test_overdue_is_derived_not_completed(login, db):
    enc = _discharged_patient(login, db, 300)
    clock.advance(20 * 86400)
    items = login("coordinator").get(f"/api/interventions?encounter_id={enc.id}").json()["items"]
    assert items and all(i["display_status"] == "OVERDUE" for i in items)
    assert all(i["status"] != "COMPLETED" for i in items)


def test_follow_up_escalation_and_clinician_resolution(login, db):
    c = login("clinician")
    enc = _discharged_patient(login, db, 450)
    coord = login("coordinator")
    call = next(i for i in coord.get(f"/api/interventions?encounter_id={enc.id}")
                .json()["items"] if "call" in i["intervention_type"])
    r = coord.post("/api/followups", json={
        "encounter_id": enc.id, "intervention_id": call["id"], "contact_successful": True,
        "patient_feedback": "I am experiencing difficulty breathing.",
        "symptoms": ["breathless"], "escalate": True,
        "concern": "Difficulty breathing", "severity": "AMBER"})
    assert r.status_code == 200 and r.json()["escalation_id"]
    esc = db.get(Escalation, r.json()["escalation_id"])
    assert esc.reported_concern == "Difficulty breathing"
    assert db.scalar(select(Notification).where(Notification.ref == f"escalation:{esc.id}"))
    listed = c.get("/api/escalations?status=active").json()["items"]
    assert any(e["id"] == esc.id and e["display_status"] == "Open" for e in listed)
    assert c.post(f"/api/escalations/{esc.id}/ack").json()["display_status"] == "Under review"
    done = c.post(f"/api/escalations/{esc.id}/assess",
                  json={"assessment": "bring_forward_appointment", "note": "Seen tomorrow"})
    assert done.json()["display_status"] == "Resolved"
    assert done.json()["reported_concern"] == "Difficulty breathing"  # original preserved
    iv = coord.get(f"/api/interventions?encounter_id={enc.id}").json()["items"]
    assert next(i for i in iv if i["id"] == call["id"])["status"] == "IN_PROGRESS"


def test_department_scoping_hides_other_departments(login, db):
    other = make_encounter(db, 30, department="General Medicine")
    mine = make_encounter(db, 31, department="Cardiology")
    ravi = login("ravi")
    assert ravi.get(f"/api/encounters/{other.id}").status_code == 404
    assert ravi.get(f"/api/encounters/{mine.id}").status_code == 200
    ids = {e["id"] for e in ravi.get("/api/encounters?page_size=100").json()["items"]}
    assert mine.id in ids and other.id not in ids


def test_csv_import_reports_rejected_rows(login):
    admin = login("frontdesk")  # Front Desk owns bulk intake
    template = admin.get("/api/patients/import/template").text.splitlines()
    header, sample = template[0], template[1]
    rows = []
    for n in range(50):
        row = sample.replace("P2001", f"PX{n:03d}")
        if n == 5:
            row = row.replace("Cardiology", "Dermatology")
        if n == 17:
            row = row.replace("[60-70)", "sixty")
        if n == 33:
            row = row.replace(",44,", ",many,")
        rows.append(row)
    data = "\n".join([header, *rows])
    r = admin.post("/api/patients/import?score=false",
                   files={"file": ("p.csv", io.BytesIO(data.encode()), "text/csv")})
    body = r.json()
    assert body["accepted"] == 47 and body["rejected_count"] == 3
    assert [x["row"] for x in body["rejected"]] == [7, 19, 35]
    assert login("coordinator").post(
        "/api/patients/import", files={"file": ("p.csv", b"x", "text/csv")}).status_code == 403


def test_admin_user_and_department_management(login):
    admin = login("admin")
    d = admin.post("/api/departments", json={"name": "Nephrology", "description": "Kidney"})
    assert d.status_code == 201
    assert admin.post("/api/departments", json={"name": "nephrology"}).status_code == 409
    u = admin.post("/api/users", json={
        "email": "new.coord@careguard.demo", "first_name": "New", "last_name": "Coordinator",
        "role": "coordinator", "department_id": d.json()["id"]})
    assert u.status_code == 201
    uid = u.json()["id"]
    upd = admin.put(f"/api/users/{uid}", json={
        "first_name": "New", "last_name": "Coordinator", "role": "coordinator",
        "department_id": d.json()["id"], "is_active": False})
    assert upd.json()["is_active"] is False
    me = admin.get("/api/auth/me").json()["user"]
    lock = admin.put(f"/api/users/{me['id']}", json={
        "first_name": "Admin", "last_name": "User", "role": "admin", "is_active": False})
    assert lock.status_code == 422
    assert login("clinician").post("/api/users", json={}).status_code in (403, 422)


def test_dashboards_and_leadership_use_verified_outcomes_only(login, db):
    c = login("clinician")
    enc = _discharged_patient(login, db, 100)
    lead = login("leader")
    before = lead.get("/api/analytics/leadership").json()["verified"]["total"]
    assert c.post(f"/api/outcomes/{enc.id}", json={"status": "READMITTED_30D"}).status_code == 200
    after = lead.get("/api/analytics/leadership").json()
    assert after["verified"]["total"] == before + 1
    assert "simulated" in after["label"]
    for role, path in (("clinician", "/api/dashboard/clinician"),
                       ("coordinator", "/api/dashboard/coordinator"),
                       ("admin", "/api/admin/overview")):
        assert login(role).get(path).status_code == 200
    assert login("coordinator").get("/api/analytics/leadership").status_code == 403
