"""Report viewing (doctor + coordinator), AI report summaries governed only by AI Governance,
the doctor's own-patient queue and the coordinator's newest-assigned-first list."""
import pytest

from app.config import get_settings
from app.ml import paths
from app.models import Encounter
from app.services import llm, report_summary
from tests.test_admission_clock_reset import admission

pytestmark = pytest.mark.skipif(not paths.MODEL_PATH.exists(), reason="model not trained")
LAB = b"Patient: Test Person. HbA1c 9.1 percent (ref 4-5.6). Creatinine normal. Potassium 4.1."


@pytest.fixture
def fake_ai(monkeypatch):
    s = get_settings()
    monkeypatch.setattr(s, "llm_provider", "groq")
    monkeypatch.setattr(s, "llm_api_key", "test-key")
    sent = []

    def fake(system, user, **kw):
        sent.append(user)
        return {"bullets": ["HbA1c 9.1% is above the reference range (4-5.6%).",
                            "Take 500 mg twice daily"]}  # dose line must be dropped
    monkeypatch.setattr(llm, "chat_json", fake)
    report_summary._cache.clear()
    return sent


def _admit_with_report(login, db):
    e = login("frontdesk").post("/api/encounters", json=admission(db)).json()
    rep = login("coordinator").post(f"/api/patients/{e['patient']['id']}/reports",
                                    data={"kind": "lab"},
                                    files={"file": ("lab.txt", LAB, "text/plain")})
    assert rep.status_code == 201, rep.text
    return e, rep.json()["id"]


def _set_summary_roles(admin, roles):
    cfg = admin.get("/api/admin/ai-governance").json()
    feats = {k: {"enabled": True, "roles": v["roles"]} for k, v in cfg["features"].items()}
    feats["report_summary"]["roles"] = roles
    r = admin.put("/api/admin/ai-governance",
                  json={"enabled": True, "model": cfg["model"], "features": feats})
    assert r.status_code == 200


def test_doctor_and_coordinator_can_read_text_and_original(login, db):
    _, rid = _admit_with_report(login, db)
    for role in ("clinician", "coordinator"):
        c = login(role)
        assert c.get(f"/api/reports/{rid}/text").json()["text"].startswith("Patient")
        f = c.get(f"/api/reports/{rid}/file")
        assert f.status_code == 200 and f.content == LAB
    # A non-ASCII file name (em dash) must not break the original's download
    e = login("frontdesk").post("/api/encounters", json=admission(db)).json()
    dash = login("coordinator").post(f"/api/patients/{e['patient']['id']}/reports",
                                     files={"file": ("CBC — day 2.txt", LAB, "text/plain")})
    f = login("clinician").get(f"/api/reports/{dash.json()['id']}/file")
    assert f.status_code == 200 and "UTF-8''CBC%20%E2%80%94" in f.headers["content-disposition"]


def test_report_summary_follows_ai_governance(login, db, fake_ai):
    admin = login("admin")
    _, rid = _admit_with_report(login, db)
    # Default: doctors only
    assert login("coordinator").post(f"/api/reports/{rid}/summary").status_code == 403
    _set_summary_roles(admin, ["clinician", "coordinator"])
    assert login("coordinator").get("/api/ai/features").json()["features"]["report_summary"]
    out = login("coordinator").post(f"/api/reports/{rid}/summary").json()
    assert out["bullets"] == ["HbA1c 9.1% is above the reference range (4-5.6%)."]
    assert "Test Person" not in fake_ai[-1]  # identifiers removed before sending
    _set_summary_roles(admin, ["coordinator"])
    assert login("clinician").post(f"/api/reports/{rid}/summary").status_code == 403
    _set_summary_roles(admin, ["clinician"])


def test_doctor_queue_only_own_patients_newest_first(login, db):
    fd, doc = login("frontdesk"), login("clinician")
    first = fd.post("/api/encounters", json=admission(db)).json()
    second = fd.post("/api/encounters", json=admission(db)).json()
    other = fd.post("/api/encounters", json=admission(db)).json()
    db.get(Encounter, other["id"]).attending_clinician_id = None
    db.commit()
    items = doc.get("/api/doctor/queue").json()["items"]
    ids = [r["id"] for r in items]
    assert other["id"] not in ids
    assert ids.index(second["id"]) < ids.index(first["id"])
    found = doc.get("/api/doctor/queue", params={"search": second["patient"]["mrn"]}).json()
    assert [r["id"] for r in found["items"]] == [second["id"]]
    assert doc.get("/api/doctor/queue?encounter_status=DISCHARGED").json()["items"] == [
        r for r in items if r["status"] == "DISCHARGED"]


def test_coordinator_list_newest_assignment_first(login, db):
    fd = login("frontdesk")
    older = fd.post("/api/encounters", json=admission(db)).json()
    newest = fd.post("/api/encounters", json=admission(db)).json()
    rows = login("coordinator").get("/api/encounters?page_size=100").json()["items"]
    ids = [r["id"] for r in rows]
    assert ids.index(newest["id"]) < ids.index(older["id"])
    keys = [r["coordinator_assigned_at"] or r["admitted_at"] for r in rows]
    assert keys == sorted(keys, reverse=True)
