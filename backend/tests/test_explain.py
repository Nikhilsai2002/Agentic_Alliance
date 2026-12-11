import pytest

from app.ml import paths
from app.ml.features import RAW_COLUMNS
from app.services import explain
from tests.helpers import pool_row

pytestmark = pytest.mark.skipif(not paths.MODEL_PATH.exists(), reason="model not trained")


@pytest.mark.parametrize("i", [0, 57, 123, 311, 590])
def test_path_contributions_sum_exactly_to_forest_score(i):
    from app.ml.predict import load, score_raw

    m = load()
    row = {c: pool_row(i).get(c) for c in RAW_COLUMNS}
    res = explain.explain(m.pipeline, m.metadata, row)
    # The full decomposition is exact; `drivers` is the filtered list shown to staff
    total = res["bias"] + sum(res["contributions"].values())
    assert total == pytest.approx(score_raw([row])[0]["raw_score"], abs=1e-6)
    assert res["mode"] == "path"
    assert "SHAP-style approximation" in res["label"]


def test_drivers_use_original_feature_names_not_dummies():
    from app.ml.predict import load

    m = load()
    res = explain.explain(m.pipeline, m.metadata, {c: pool_row(3).get(c) for c in RAW_COLUMNS})
    feats = {d["feature"] for d in res["drivers"]}
    assert feats <= set(m.metadata["features"])


def test_missing_inputs_give_low_confidence():
    from app.ml.features import completeness
    from app.ml.predict import load

    m = load()
    row = {c: pool_row(5).get(c) for c in RAW_COLUMNS}
    for c in RAW_COLUMNS[:6]:  # 6 of 18 inputs missing
        row[c] = None
    res = explain.explain(m.pipeline, m.metadata, row)
    conf = explain.confidence(m.metadata, res["tree_mean"], res["tree_std"], completeness(row))
    assert conf["level"] == "Low"
    assert conf["review_recommended"] is True


def test_medication_flags():
    flagged = explain.medication_flags({"change": "Ch", "insulin": "Up"}, {"insulin": "Up"})
    assert {f["key"] for f in flagged} >= {"med_changed", "insulin_dose_change"}
    assert explain.medication_flags({"change": "No", "insulin": "No"}, {}) == []
    # never names a drug to start, stop or dose
    for f in flagged:
        assert "start" not in f["text"].lower() and "stop" not in f["text"].lower()
