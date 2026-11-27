"""Automatic ward/bed allocation, ICD-9 dictionary lookup, distinct diagnoses."""
import io

import pytest
from sqlalchemy import select

from app.ml import paths
from app.models import Department
from app.services import icd9, llm
from tests.test_admission_clock_reset import admission

pytestmark = pytest.mark.skipif(not paths.MODEL_PATH.exists(), reason="model not trained")


def _ward_dept(db, name="Bed Test Ward", beds=3):
    d = db.scalar(select(Department).where(Department.name == name))
    if not d:
        d = Department(name=name, bed_count=beds, is_active=True)
        db.add(d)
        db.commit()
    return d


def test_beds_are_auto_assigned_from_vacancies(login, db):
    d = _ward_dept(db)
    fd = login("frontdesk")
    first = fd.get(f"/api/departments/{d.id}/beds").json()
    assert first["automatic"] and first["free_count"] == 3
    assert first["next"] == {"ward": "Bed Test Ward Ward 1", "bed": "1"}
    a = fd.post("/api/encounters", json=admission(db, department_id=d.id, ward="", bed_number=""))
    assert a.status_code == 201, a.text
    assert (a.json()["ward"], a.json()["bed_number"]) == ("Bed Test Ward Ward 1", "1")
    b = fd.post("/api/encounters", json=admission(db, department_id=d.id, bed_number="3")).json()
    assert b["bed_number"] == "3"
    taken = fd.post("/api/encounters", json=admission(db, department_id=d.id, bed_number="3"))
    assert taken.status_code == 409 and taken.json()["error"]["code"] == "bed_occupied"
    assert fd.post("/api/encounters", json=admission(db, department_id=d.id, bed_number="9")
                   ).status_code == 422
    c = fd.post("/api/encounters", json=admission(db, department_id=d.id, bed_number="")).json()
    assert c["bed_number"] == "2"
    full = fd.post("/api/encounters", json=admission(db, department_id=d.id, bed_number=""))
    assert full.status_code == 409 and full.json()["error"]["code"] == "no_free_beds"
    # moving a patient needs a vacant bed; staying in their own bed is fine
    assert fd.patch(f"/api/encounters/{a.json()['id']}/stay",
                    json={"bed_number": "2"}).status_code == 409
    assert fd.patch(f"/api/encounters/{a.json()['id']}/stay",
                    json={"bed_number": "1"}).status_code == 200


def test_beds_auto_assigned_from_count_when_bed_count_unset(login, db):
    d = _ward_dept(db, "Uncapped Ward", beds=None)
    fd = login("frontdesk")
    first = fd.post("/api/encounters", json=admission(db, department_id=d.id, ward="", bed_number=""))
    second = fd.post("/api/encounters", json=admission(db, department_id=d.id, ward="", bed_number=""))
    assert first.status_code == 201 and second.status_code == 201
    assert (first.json()["ward"], first.json()["bed_number"]) == ("Uncapped Ward Ward 1", "1")
    assert (second.json()["ward"], second.json()["bed_number"]) == ("Uncapped Ward Ward 1", "2")


def test_csv_import_assigns_beds_and_rejects_repeated_diagnoses(login, db):
    d = _ward_dept(db, "Import Ward", beds=2)
    fd = login("frontdesk")
    lines = fd.get("/api/patients/import/template").text.splitlines()
    header, sample = lines[0], lines[1].replace("Cardiology", d.name)
    rows = [sample.replace("P2001", f"PB{n}") for n in range(3)]
    rows.append(sample.replace("P2001", "PB9").replace(",250.02,401,", ",428,401,"))
    r = fd.post("/api/patients/import", files={"file": (
        "b.csv", io.BytesIO("\n".join([header, *rows]).encode()), "text/csv")}).json()
    assert r["accepted"] == 2
    reasons = {x["mrn"]: " ".join(x["reasons"]) for x in r["rejected"]}
    assert "no free beds" in reasons["PB2"]
    assert "repeats the primary" in reasons["PB9"]


def test_secondary_and_third_diagnosis_must_differ(login, db):
    fd = login("frontdesk")
    same = fd.post("/api/encounters", json=admission(db, diag_1="428", diag_2="428"))
    assert same.status_code == 422 and "repeats the primary" in same.text
    third = fd.post("/api/encounters", json=admission(db, diag_1="428", diag_2="250.02",
                                                      diag_3="250.02"))
    assert third.status_code == 422 and "repeats the secondary" in third.text


def test_icd9_dictionary_search_by_code_and_words(login):
    fd = login("frontdesk")
    by_code = fd.get("/api/icd9/search?q=428").json()
    assert by_code["items"][0] == {"code": "428", "name": "Heart failure", "category": True}
    assert any(i["code"] == "428.0" for i in by_code["items"])
    words = fd.get("/api/icd9/search?q=heart failure").json()["items"]
    assert words and words[0]["code"].startswith("428")
    assert fd.get("/api/icd9/code/250.02").json()["name"].startswith("Diabetes mellitus")
    assert fd.get("/api/icd9/code/38").json()["code"] == "038"  # dataset drops leading zeros
    assert icd9.name("428.99") == "Heart failure, unspecified"  # nearest parent code
    assert icd9.name("715.98") == icd9.name("715.9")
    assert login("leader").get("/api/icd9/search?q=428").status_code == 403


def test_icd9_ai_suggest_is_governed_and_validated(login, db, monkeypatch):
    from app.config import get_settings
    s = get_settings()
    monkeypatch.setattr(s, "llm_provider", "groq")
    monkeypatch.setattr(s, "llm_api_key", "test-key")
    monkeypatch.setattr(llm, "chat_json", lambda *a, **k: {"codes": [
        {"code": "428.0", "why": "Congestive heart failure"},
        {"code": "999.99", "why": "made up"}]})
    out = login("frontdesk").post("/api/icd9/ai-suggest", json={"query": "fluid on lungs"}).json()
    assert [i["code"] for i in out["items"]] == ["428.0"] and out["ai_used"]
    assert login("coordinator").post("/api/icd9/ai-suggest",
                                     json={"query": "fluid on lungs"}).status_code == 403
