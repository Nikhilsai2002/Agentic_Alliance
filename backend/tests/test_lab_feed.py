"""Simulated lab feed: a lab report is generated from the admission values and attached."""
import io

import pytest
from pypdf import PdfReader

from app.ml import paths
from app.models import Encounter
from app.services import lab_feed
from tests.test_admission_clock_reset import admission, doctor_id

pytestmark = pytest.mark.skipif(not paths.MODEL_PATH.exists(), reason="model not trained")


def _admit(login, db, **over):
    # Dr. Ravi (Cardiology), so these stays do not crowd Dr. Rao's capped dashboard lists
    body = admission(db, attending_clinician_id=doctor_id(db, "drravi"), **over)
    r = login("frontdesk").post("/api/encounters", json=body)
    assert r.status_code == 201, r.text
    return r.json()


def test_admission_attaches_matching_simulated_lab_report(login, db):
    e = _admit(login, db, A1Cresult=">8", max_glu_serum=">300", diag_1="428", diag_2="585")
    doc = login("ravi")
    reports = doc.get(f"/api/patients/{e['patient']['id']}/reports").json()
    sim = [r for r in reports if r["encounter_id"] == e["id"]]
    assert len(sim) == 1
    r = sim[0]
    assert r["uploaded_by"] == "Lab system (simulated)" and r["kind"] == "lab" and r["indexed"]

    text = doc.get(f"/api/reports/{r['id']}/text").json()["text"]
    assert "SIMULATED" in text
    # Categories from the front desk drive the values; diagnoses drive related tests
    assert "HbA1c" in text and "Blood glucose" in text
    for test in ("HbA1c (glycated haemoglobin)", "Blood glucose", "NT-proBNP", "Creatinine"):
        line = next(x for x in text.splitlines() if x.startswith(f"- {test}"))
        assert "[H]" in line, line

    pdf = doc.get(f"/api/reports/{r['id']}/file")
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF")
    page = PdfReader(io.BytesIO(pdf.content)).pages[0].extract_text()
    assert "SIMULATED" in page and "HbA1c" in page


def test_values_follow_categories_and_are_fixed_per_stay(login, db):
    e = _admit(login, db, A1Cresult="Norm", max_glu_serum="", diag_1="786", diag_2=None)
    enc = db.get(Encounter, e["id"])
    tests = {t.name: t for t in lab_feed.tests_for(enc)}
    assert 4.0 <= tests["HbA1c (glycated haemoglobin)"].value <= 5.6
    assert tests["HbA1c (glycated haemoglobin)"].flag == ""
    assert "Blood glucose (highest this stay)" not in tests  # not measured -> not reported
    assert [t.shown for t in lab_feed.tests_for(enc)] == [t.shown for t in lab_feed.tests_for(enc)]
    # Only one simulated report per stay, even if asked again
    assert lab_feed.attach(db, enc).id == lab_feed.existing(db, enc).id
