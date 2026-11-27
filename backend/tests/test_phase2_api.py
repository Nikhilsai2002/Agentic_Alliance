import numpy as np
import pytest
from sqlalchemy import select

from app.ml import paths
from app.models import AuditLog, RiskPrediction
from tests.helpers import make_encounter

pytestmark = pytest.mark.skipif(not paths.MODEL_PATH.exists(), reason="model not trained")


def test_login_and_me(login, client):
    c = login("clinician")
    assert c.get("/api/auth/me").json()["user"]["role"] == "clinician"
    bad = client.post("/api/auth/login", json={"email": "dr.rao@careguard.demo", "password": "x"})
    assert bad.status_code == 401
    assert client.get("/api/auth/me").status_code == 401


def test_coordinator_cannot_score_and_learns_nothing(login, db):
    enc = make_encounter(db, 10)
    r = login("coordinator").post(f"/api/predictions/score/{enc.id}")
    assert r.status_code == 403
    assert "probability" not in r.text and enc.diag_1 not in r.text


def test_score_returns_prd_fields_and_tracks_latest(login, db):
    enc = make_encounter(db, 590)  # top-decile row in the seed pool
    c = login("clinician")
    first = c.post(f"/api/predictions/score/{enc.id}").json()
    for key in ("probability", "risk_category", "model_version", "prediction_timestamp",
                "prediction_stage", "risk_drivers", "times_baseline", "confidence"):
        assert key in first
    assert first["prediction_stage"] == "PRE_DISCHARGE"
    assert first["times_baseline"] == pytest.approx(first["probability"] / first["base_rate"])

    second = c.post(f"/api/predictions/score/{enc.id}?stage=ADMISSION").json()
    assert second["prediction_stage"] == "ADMISSION"
    latest = db.scalars(select(RiskPrediction).where(
        RiskPrediction.encounter_id == enc.id, RiskPrediction.is_latest.is_(True))).all()
    assert [p.id for p in latest] == [second["prediction_id"]]
    assert c.get(f"/api/predictions/{enc.id}").json()["prediction_id"] == second["prediction_id"]

    exp = c.get(f"/api/predictions/{enc.id}/explanations").json()
    assert exp["label"].startswith("Path-based contributions")
    assert "before calibration" in exp["scope_note"]


def test_threshold_table_matches_independent_recomputation(login):
    import pandas as pd

    body = login("leader").get("/api/model/threshold-table").json()
    df = pd.read_csv(paths.TEST_PREDICTIONS_PATH)
    y, p = df["y"].to_numpy(), df["p"].to_numpy()
    for row in body["rows"][::7]:
        cut = np.quantile(p, 1 - row["top_fraction"])
        flagged = p >= cut
        assert row["tp"] == int((flagged & (y == 1)).sum())
        assert row["fp"] == int((flagged & (y == 0)).sum())
        assert row["fn"] == int((~flagged & (y == 1)).sum())
    assert "not live performance" in body["label"]


def test_band_update_is_role_checked_audited_and_chain_verifies(login, db):
    assert login("coordinator").put("/api/settings/bands", json={}).status_code == 403
    assert login("leader").put("/api/settings/bands", json={}).status_code == 403  # Admin only
    leader = login("admin")
    r = leader.put("/api/settings/bands",
                   json={"mode": "percentile", "high_top_fraction": 0.15,
                         "medium_next_fraction": 0.20})
    assert r.status_code == 200
    assert r.json()["high_top_fraction"] == 0.15
    assert db.scalar(select(AuditLog).where(AuditLog.action == "settings.bands.update"))
    assert leader.get("/api/audit-logs/verify").json()["valid"] is True
    # restore default
    leader.put("/api/settings/bands",
               json={"high_top_fraction": 0.10, "medium_next_fraction": 0.20})


def test_tampering_with_one_audit_row_breaks_verification(login, db):
    admin = login("admin")
    target = db.scalars(select(AuditLog).order_by(AuditLog.id)).first()
    original = target.action
    target.action = "tampered"
    db.commit()
    try:
        res = admin.get("/api/audit-logs/verify").json()
        assert res["valid"] is False and res["broken_at_id"] == target.id
    finally:
        target.action = original
        db.commit()
