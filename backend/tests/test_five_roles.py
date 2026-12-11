"""Doctor evaluation (ML + governed AI), knowledge base, reports, approve/hold, packet,
AI Governance and the new analytics."""
import io

import pytest
from sqlalchemy import select

from app.config import get_settings
from app.ml import paths
from app.models import Department, User
from app.services import llm
from tests.helpers import set_up_activities
from tests.test_admission_clock_reset import admission

pytestmark = pytest.mark.skipif(not paths.MODEL_PATH.exists(), reason="model not trained")

GUIDE = ("Heart failure discharge protocol. Patients with heart failure and medication changes "
         "should receive a 48-hour pharmacist call to review medicines. Weigh daily; report "
         "weight gain over 2 kg in three days. Arrange a follow-up appointment within 7 days.")


@pytest.fixture
def fake_ai(monkeypatch):
    """Pretend the AI is configured and returns a well-formed draft."""
    s = get_settings()
    monkeypatch.setattr(s, "llm_provider", "groq")
    monkeypatch.setattr(s, "llm_api_key", "test-key")
    calls = []

    def fake(system, user, **kw):
        calls.append(user)
        if "Translate into" in user:
            return {"text": "आपकी अनुवर्ती कॉल कल है।"}
        return {"action_rationales": {"follow_up_call_48h": "Early contact helps [G1]."},
                "additional_actions": [{"key": "pharmacist_call_48h", "why": "Protocol [G1].",
                                        "citation": "G1"},
                                       {"key": "not_a_real_action", "why": "x", "citation": "G1"}],
                "report_summary": ["HbA1c 9.1% (high)"],
                "discharge_guide": "Your stay: you were treated for heart failure. Your medicines "
                                   "changed; follow the new schedule. Call us if you gain weight "
                                   "quickly. In an emergency call 112. " * 2}
    monkeypatch.setattr(llm, "chat_json", fake)
    return calls


def _admit(c, db, **over):
    r = c.post("/api/encounters", json=admission(db, **over))
    assert r.status_code == 201, r.text
    return r.json()


def test_evaluate_rules_only_when_ai_off(login, db):
    e = _admit(login("frontdesk"), db)
    out = login("clinician").post(f"/api/encounters/{e['id']}/evaluate").json()
    assert out["rules_only"] is True and out["plan"]["guide_text"]
    assert out["encounter"]["risk"]["band"] and out["encounter"]["doctor_status"] == "READY_FOR_REVIEW"
    assert login("coordinator").post(f"/api/encounters/{e['id']}/evaluate").status_code == 403


def test_evaluate_with_guidelines_reports_and_ai(login, db, fake_ai):
    admin, fd, doc = login("admin"), login("frontdesk"), login("clinician")
    g = admin.post("/api/guidelines", data={"title": "HF Discharge Protocol"},
                   files={"file": ("hf.txt", GUIDE.encode(), "text/plain")})
    assert g.status_code == 201 and g.json()["indexed"]
    assert admin.get("/api/guidelines/search?q=pharmacist medicines").json()["results"]
    e = _admit(fd, db)
    rep = login("coordinator").post(f"/api/patients/{e['patient']['id']}/reports", data={"kind": "lab"},
                  files={"file": ("lab.txt", b"HbA1c 9.1 percent. Creatinine normal. "
                                             b"Potassium 4.1.", "text/plain")})
    assert rep.status_code == 201 and rep.json()["indexed"]
    out = doc.post(f"/api/encounters/{e['id']}/evaluate").json()
    plan = out["plan"]
    assert out["ai_used"] is True and plan["llm_model"]
    types = [i["intervention_type"] for i in plan["interventions"]]
    assert "pharmacist_call_48h" in types and "not_a_real_action" not in types
    assert plan["citations"] and plan["report_summary"]
    assert "HF Discharge Protocol" in next(i["rationale"] for i in plan["interventions"]
                                           if i["intervention_type"] == "pharmacist_call_48h")
    # no identifiers were sent to the AI
    assert e["patient"]["full_name"] not in fake_ai[0] and e["patient"]["mrn"] not in fake_ai[0]


def test_ai_dose_in_guide_is_rejected(login, db, monkeypatch, fake_ai):
    monkeypatch.setattr(llm, "chat_json", lambda *a, **k: {
        "discharge_guide": "Take metformin 500 mg twice daily and rest. " * 5})
    e = _admit(login("frontdesk"), db)
    plan = login("clinician").post(f"/api/encounters/{e['id']}/evaluate").json()["plan"]
    assert "500 mg" not in plan["guide_text"]  # fell back to the template


def test_governance_switches_features_and_roles(login, db, fake_ai):
    admin = login("admin")
    cfg = admin.get("/api/admin/ai-governance").json()
    assert cfg["provider"]["configured"] and "test-key" not in str(cfg)
    feats = {k: {"enabled": True, "roles": v["roles"]} for k, v in cfg["features"].items()}
    feats["plan_drafting"]["enabled"] = False
    feats["translation"]["roles"] = ["clinician"]
    r = admin.put("/api/admin/ai-governance",
                  json={"enabled": True, "model": cfg["model"], "features": feats})
    assert r.status_code == 200
    assert login("clinician").put("/api/admin/ai-governance", json={}).status_code == 403
    e = _admit(login("frontdesk"), db)
    plan = login("clinician").post(f"/api/encounters/{e['id']}/evaluate").json()["plan"]
    assert "pharmacist_call_48h" not in [i["intervention_type"] for i in plan["interventions"]]
    coord_feats = login("coordinator").get("/api/ai/features").json()["features"]
    assert coord_feats["translation"] is False
    # master switch off -> nothing AI for anyone
    admin.put("/api/admin/ai-governance", json={"enabled": False, "model": cfg["model"],
                                                "features": feats})
    assert not any(login("clinician").get("/api/ai/features").json()["features"].values())
    admin.put("/api/admin/ai-governance", json={"enabled": True, "model": cfg["model"],
                                                "features": {k: {"enabled": True,
                                                                 "roles": v["roles"]}
                                                             for k, v in cfg["features"].items()}})
    assert admin.get("/api/admin/ai-activity").json()["summary"]["evaluations"] >= 1


def test_approve_discharge_hold_packet_translation(login, db, fake_ai):
    fd, doc, coord = login("frontdesk"), login("clinician"), login("coordinator")
    me = coord.get("/api/auth/me").json()["user"]["id"]
    e = _admit(fd, db, phone_e164="+919000000001", assigned_coordinator_id=me)
    plan = doc.post(f"/api/encounters/{e['id']}/evaluate").json()["plan"]
    assert doc.post(f"/api/encounters/{e['id']}/hold",
                    json={"readiness": "DISCHARGE_POSTPONED", "reason": "Repeat labs"}
                    ).json()["doctor_status"] == "HELD"
    doc.put(f"/api/encounters/{e['id']}/discharge-readiness",
            json={"readiness": "NOT_ASSESSED"})
    actions = [{"id": i["id"], "description": i["description"],
                "due_offset_days": i["due_offset_days"]} for i in plan["interventions"]][:-1]
    actions.append({"description": "Dietitian phone consult", "due_offset_days": 4})
    r = doc.post(f"/api/encounters/{e['id']}/approve-discharge", json={
        "actions": actions, "guide_text": "Edited guide: rest, weigh daily, call 112 if unwell.",
        "readiness_reason": "Family support confirmed"})
    assert r.status_code == 200, r.text
    assert r.json()["plan"]["approved_with_changes"] is True
    # Doctor's approval hands over to the coordinator; the patient is not yet discharged
    assert r.json()["encounter"]["status"] == "ADMITTED"
    assert r.json()["encounter"]["doctor_status"] == "AWAITING_COORDINATOR"
    notes = coord.get("/api/notifications").json()["items"]
    note = next(n for n in notes if n["ref"] == f"handover:{e['id']}")
    assert coord.post(f"/api/notifications/{note['id']}/read").json()["read"] is True
    # Before discharge: one in-hospital item done, one cancelled (reason), the rest scheduled
    ivs = coord.get(f"/api/encounters/{e['id']}").json()["plan"]["interventions"]
    first, second = [i for i in ivs if i["status"] == "APPROVED"][:2]
    assert coord.put(f"/api/interventions/{first['id']}/status",
                     json={"status": "COMPLETED"}).status_code == 200
    assert coord.put(f"/api/interventions/{second['id']}/status",
                     json={"status": "CANCELLED"}).status_code == 422  # reason required
    assert coord.put(f"/api/interventions/{second['id']}/status",
                     json={"status": "CANCELLED", "comment": "Already arranged by GP"}
                     ).status_code == 200
    past = coord.put(f"/api/interventions/{ivs[-1]['id']}/schedule",
                     json={"scheduled_for": "2000-01-01T10:00:00+00:00"})
    assert past.status_code == 422
    set_up_activities(coord, e["id"])
    done = coord.post(f"/api/encounters/{e['id']}/discharge",
                      json={"reason": "Transport by family; teach-back on the phone"})
    assert done.status_code == 200 and done.json()["status"] == "DISCHARGED", done.text
    pid = r.json()["plan"]["id"]
    tr = coord.post(f"/api/care-plans/{pid}/translate", json={"language": "hi"})
    assert tr.status_code == 200 and tr.json()["machine"] is True
    sent = coord.post(f"/api/care-plans/{pid}/send", json={"channel": "whatsapp", "language": "hi"})
    assert sent.json()["status"] == "SIMULATED" and "अनुवर्ती" in sent.json()["text"]
    rows = coord.get("/api/worklist").json()["items"]
    assert e["id"] in {x["id"] for x in rows}
    iv = next(i for i in coord.get(f"/api/interventions?encounter_id={e['id']}").json()["items"]
              if i["status"] == "IN_PROGRESS")  # reschedule one set up before discharge
    s = coord.put(f"/api/interventions/{iv['id']}/schedule",
                  json={"scheduled_for": "2030-01-01T10:00:00Z"})
    assert s.json()["display_label"] == "Scheduled"


def test_insights_endpoints(login, db):
    admin = login("admin")
    a = admin.get("/api/admin/analytics").json()
    assert a["funnel"][0]["step"] == "Admitted" and isinstance(a["doctors"], list)
    assert any(d["username"] == "drrao" for d in a["doctors"])
    assert admin.get("/api/admin/predictions").status_code == 200
    assert login("leader").get("/api/analytics/leadership/extras").status_code == 200
    assert login("frontdesk").get("/api/dashboard/front-desk").json()["kpis"]["currently_admitted"] >= 0
    assert login("clinician").get("/api/dashboard/doctor").status_code == 200
    assert login("frontdesk").get("/api/admin/analytics").status_code == 403
    dept = db.scalar(select(Department).where(Department.name == "Cardiology"))
    r = admin.put(f"/api/departments/{dept.id}", json={
        "name": "Cardiology", "bed_count": 40, "readmission_cost": 180000,
        "avg_readmission_los": 6})
    assert r.json()["bed_count"] == 40
    # back to free-text beds so other tests' fixed bed numbers stay valid
    admin.put(f"/api/departments/{dept.id}", json={"name": "Cardiology", "bed_count": None})
    ops = admin.put("/api/settings/operations", json={"overdue_alert_hours": 24,
                                                      "assumed_risk_reduction": 0.25,
                                                      "default_readmission_cost": 150000,
                                                      "default_readmission_los": 5})
    assert ops.json()["overdue_alert_hours"] == 24
    prev = admin.get("/api/model/cutoff-preview?high=0.7&medium=0.4").json()
    assert prev["high"]["flagged_per_100"] == 0  # PRD cutoffs flag almost no one


def test_report_upload_rejects_bad_files(login, db):
    fd = login("frontdesk")
    e = _admit(fd, db)
    co = login("coordinator")
    bad = co.post(f"/api/patients/{e['patient']['id']}/reports",
                  files={"file": ("x.exe", b"MZ....", "application/octet-stream")})
    assert bad.status_code == 422
    fake_pdf = co.post(f"/api/patients/{e['patient']['id']}/reports",
                       files={"file": ("x.pdf", b"not a pdf", "application/pdf")})
    assert fake_pdf.status_code == 422
    # Only the care coordinator uploads reports; the front desk and doctors cannot
    for role in ("frontdesk", "clinician"):
        assert login(role).post(f"/api/patients/{e['patient']['id']}/reports",
                                files={"file": ("a.txt", b"x" * 50, "text/plain")}
                                ).status_code == 403
    assert db.scalar(select(User).where(User.username == "frontdesk"))
    io.BytesIO()


def test_assistant_follows_ai_governance_roles(login):
    """Untick a role for the Staff assistant: CareBot is hidden for it and its API refuses."""
    admin = login("admin")
    cfg = admin.get("/api/admin/ai-governance").json()
    feats = {k: {"enabled": v["enabled"], "roles": v["roles"]} for k, v in cfg["features"].items()}
    assert admin.get("/api/ai/features").json()["features"]["assistant"] is True
    feats["assistant"]["roles"] = [r for r in feats["assistant"]["roles"] if r != "admin"]
    assert admin.put("/api/admin/ai-governance", json={
        "enabled": True, "model": cfg["model"], "features": feats}).status_code == 200
    assert admin.get("/api/ai/features").json()["features"]["assistant"] is False
    assert admin.get("/api/assistant/status").status_code == 403
    r = admin.post("/api/assistant/chat", json={"message": "How many patients?"})
    assert r.status_code == 403 and r.json()["error"]["code"] == "ai_feature_disabled"
    coord = login("coordinator")  # still ticked: unaffected
    assert coord.get("/api/ai/features").json()["features"]["assistant"] is True
    assert coord.post("/api/assistant/chat", json={"message": "hello"}).status_code == 200
    feats["assistant"]["enabled"] = False  # feature off: nobody gets it
    admin.put("/api/admin/ai-governance", json={"enabled": True, "model": cfg["model"],
                                                "features": feats})
    assert coord.post("/api/assistant/chat", json={"message": "hello"}).status_code == 403
    admin.put("/api/admin/ai-governance", json={  # restore for the other tests
        "enabled": True, "model": cfg["model"],
        "features": {k: {"enabled": v["enabled"], "roles": v["roles"]}
                     for k, v in cfg["features"].items()}})


def test_features_list_only_roles_that_can_use_them(login):
    admin = login("admin")
    cfg = admin.get("/api/admin/ai-governance").json()
    cat = {f["key"]: f["roles"] for f in cfg["catalogue"]}
    assert cat["plan_drafting"] == ["clinician"] and cat["translation"] == ["coordinator"]
    assert "leader" not in cat["report_summary"] and len(cat["assistant"]) == 5
    feats = {k: {"enabled": v["enabled"], "roles": ["front_desk", "clinician", "admin"]}
             for k, v in cfg["features"].items()}
    saved = admin.put("/api/admin/ai-governance", json={
        "enabled": True, "model": cfg["model"], "features": feats}).json()["features"]
    assert saved["plan_drafting"]["roles"] == ["clinician"]  # front desk/admin dropped
    assert saved["translation"]["roles"] == []
    assert login("frontdesk").get("/api/ai/features").json()["features"]["plan_drafting"] is False
    admin.put("/api/admin/ai-governance", json={  # restore
        "enabled": True, "model": cfg["model"],
        "features": {k: {"enabled": v["enabled"], "roles": v["roles"]}
                     for k, v in cfg["features"].items()}})
