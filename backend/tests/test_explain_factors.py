"""Risk factors shown to the doctor: this patient's own, non-negligible, entered values,
pointing the same way as the historical readmission rate for that value."""
import pandas as pd
import pytest

from app.ml import data_rates, paths, predict
from app.ml.features import build_features
from app.services import explain

pytestmark = pytest.mark.skipif(not paths.MODEL_PATH.exists(), reason="model not trained")

# The patient from the report: 5 prior stays, 80-90, emergency admission, HbA1c >8,
# lab/procedure/medication counts not entered at the front desk
ROW = {"age": "[80-90)", "gender": "Male", "admission_type_id": 1, "admission_source_id": 7,
       "time_in_hospital": 1, "num_lab_procedures": None, "num_procedures": None,
       "num_medications": None, "number_diagnoses": 1, "number_outpatient": 3,
       "number_emergency": 2, "number_inpatient": 5, "diag_1": "599", "A1Cresult": ">8",
       "max_glu_serum": "", "change": "Ch", "diabetesMed": "Yes", "insulin": "Up"}


def test_historical_rates_point_the_expected_way():
    assert data_rates.table() is not None, "app/data/uci_cohort.csv.gz must ship with the app"
    assert data_rates.direction("number_inpatient", 5) == 1
    assert data_rates.direction("number_inpatient", 0) == -1
    assert data_rates.direction("age_mid", 85.0) == 1       # 80-90 readmitted more often
    assert data_rates.direction("admission_type", "emergency") == 1
    assert data_rates.direction("a1c_result", ">8") == -1   # tested patients: fewer returns


def test_factors_never_contradict_the_patients_own_data():
    m = predict.load()
    e = explain.explain(m.pipeline, m.metadata, ROW)
    feats = {d["feature"]: d for d in e["drivers"]}
    assert e["top_up"][0]["feature"] == "number_inpatient"
    # The misleading ones from the report are gone
    assert not (feats.get("age_mid") and feats["age_mid"]["contribution"] < 0)
    assert not (feats.get("admission_type") and feats["admission_type"]["contribution"] < 0)
    assert "num_lab_procedures" not in feats  # not entered -> not a factor
    values = build_features(pd.DataFrame([ROW])).iloc[0].to_dict()
    for d in e["drivers"]:
        assert abs(d["contribution"]) >= explain.MIN_EFFECT
        seen = data_rates.direction(d["feature"], values[d["feature"]])
        if seen:
            assert seen == (1 if d["contribution"] > 0 else -1), d


def test_hba1c_lowering_carries_an_explanation():
    labels = explain._labels()
    assert "actively managed" in labels["notes"]["a1c_result:down"]
