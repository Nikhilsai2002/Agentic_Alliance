"""ML checks from spec §13.1: model loads, deterministic, no target/identifier inputs,
calibration artifact present, top-10% recall reproducible from the test split."""
import json

import numpy as np
import pandas as pd
import pytest

from app.ml import paths
from app.ml.features import EXCLUDED, MODEL_FEATURES, icd9_chapter

pytestmark = pytest.mark.skipif(
    not paths.MODEL_PATH.exists(), reason="model not trained (python -m app.ml.train)"
)

ROW = {
    "age": "[70-80)", "gender": "Female", "admission_type_id": 1, "admission_source_id": 7,
    "time_in_hospital": 6, "num_lab_procedures": 55, "num_procedures": 1,
    "num_medications": 18, "number_outpatient": 0, "number_emergency": 1,
    "number_inpatient": 3, "diag_1": "428", "number_diagnoses": 9,
    "max_glu_serum": None, "A1Cresult": ">8", "change": "Ch", "diabetesMed": "Yes",
    "insulin": "Up",
}


def test_no_target_or_identifier_in_features():
    assert not set(EXCLUDED) & set(MODEL_FEATURES)
    md = json.loads(paths.METADATA_PATH.read_text(encoding="utf-8"))
    assert not set(EXCLUDED) & set(md["features"])


def test_calibrator_present_and_scoring_deterministic():
    from app.ml.predict import score_raw

    assert paths.CALIBRATOR_PATH.exists()
    a, b = score_raw([ROW])[0], score_raw([ROW])[0]
    assert a["probability"] == b["probability"]
    assert 0 < a["probability"] < 1
    assert a["band"] in {"HIGH", "MEDIUM", "LOW"}


def test_top10_recall_matches_test_split():
    md = json.loads(paths.METADATA_PATH.read_text(encoding="utf-8"))
    df = pd.read_csv(paths.TEST_PREDICTIONS_PATH)
    y, p = df["y"].to_numpy(), df["p"].to_numpy()
    n = int(round(len(p) * 0.10))
    top = np.argsort(-p, kind="stable")[:n]
    recall = y[top].sum() / y.sum()
    assert abs(recall - md["metrics"]["random_forest"]["top_10pct"]["recall"]) < 1e-9


def test_memory_after_load_within_budget():
    from app.ml.predict import load, rss_mb

    load()
    assert rss_mb() < 400, "backend would not fit the 512 MB free host (spec §7.6)"


@pytest.mark.parametrize("code,chapter", [
    ("428", "circulatory"), ("250.83", "diabetes"), ("486", "respiratory"),
    ("V57", "other"), ("820", "injury"), (None, "other"),
])
def test_icd9_grouping(code, chapter):
    assert icd9_chapter(code) == chapter
