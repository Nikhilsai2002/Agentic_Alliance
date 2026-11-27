"""Model info, metrics, threshold table (U07) and band settings."""
from typing import Literal

import numpy as np
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy.orm import Session

from app import clock
from app.db import get_db
from app.ml import predict
from app.ml.explain_path import LABEL as PATH_LABEL
from app.models import AppSetting, Role, User
from app.security import STAFF, require_role
from app.services import audit_chain, bands

router = APIRouter(tags=["model"])

OFFLINE_LABEL = "Offline test metrics on UCI historical data, not live performance."


def _md() -> dict:
    try:
        return predict.load().metadata
    except predict.ModelUnavailable:
        raise HTTPException(503, {"code": "model_unavailable",
                                  "message": "Model artifact missing"}) from None


@router.get("/api/model/info")
def info(db: Session = Depends(get_db), _: User = Depends(require_role(*STAFF))):
    md = _md()
    return {
        "model_version": md["model_version"], "trained_at": md["trained_at"],
        "dataset": md["dataset"], "features": md["features"], "base_rate": md["base_rate"],
        "cohort": md["cohort"], "splits": md["splits"],
        "calibration_method": md["calibration_method"], "params": md["params"],
        "explainer_label": PATH_LABEL, "bands": bands.current(db),
        "disclaimer": "Decision support prototype. Not clinically validated.",
    }


@router.get("/api/model/metrics")
def metrics(_: User = Depends(require_role(*STAFF))):
    md = _md()
    m = md["metrics"]
    top = m["random_forest"]["top_10pct"]
    n = top["tp"] + top["fp"] + top["fn"] + top["tn"]
    precision, recall = top["precision"], top["recall"]
    return {
        "label": OFFLINE_LABEL,
        "test_rows": m["test_rows"], "test_base_rate": m["test_base_rate"],
        "random_forest": {k: v for k, v in m["random_forest"].items()},
        "logistic_regression": m["logistic_regression"],
        "at_top_10pct": {
            **top,
            "accuracy": (top["tp"] + top["tn"]) / n,
            "f1": 2 * precision * recall / (precision + recall) if precision + recall else 0,
            "confusion_matrix": [[top["tn"], top["fp"]], [top["fn"], top["tp"]]],
        },
        "note": "Accuracy alone is misleading at an ~11% base rate; read precision and recall.",
    }


@router.get("/api/model/threshold-table")
def threshold_table(_: User = Depends(require_role(Role.LEADER, Role.ADMIN, Role.COORDINATOR))):
    _md()
    y, _p = bands.test_predictions()
    rows = []
    for pct in np.round(np.arange(0.01, 0.505, 0.01), 2):
        c = bands.counts_at(bands.cutoff_for_top_fraction(float(pct)))
        rows.append({"top_fraction": float(pct), **c})
    return {
        "label": OFFLINE_LABEL, "n": int(len(y)), "positives": int(y.sum()),
        "base_rate": float(y.mean()), "rows": rows,
    }


class BandsIn(BaseModel):
    mode: Literal["percentile", "fixed"] = "percentile"
    high_top_fraction: float = Field(0.10, ge=0.01, le=0.5)
    medium_next_fraction: float = Field(0.20, ge=0.0, le=0.6)

    @model_validator(mode="after")
    def _sum(self):
        if self.high_top_fraction + self.medium_next_fraction > 0.95:
            raise ValueError("high + medium fractions must be at most 0.95")
        return self


@router.get("/api/settings/bands")
def get_bands(db: Session = Depends(get_db), _: User = Depends(require_role(*STAFF))):
    _md()
    return bands.current(db)


@router.put("/api/settings/bands")
def put_bands(body: BandsIn, db: Session = Depends(get_db),
              user: User = Depends(require_role(Role.LEADER, Role.ADMIN))):
    _md()
    before = bands.current(db)
    cfg = bands.build(body.mode, body.high_top_fraction, body.medium_next_fraction)
    row = db.get(AppSetting, bands.SETTING_KEY)
    if row is None:
        row = AppSetting(key=bands.SETTING_KEY, value_json=cfg)
        db.add(row)
    row.value_json = cfg
    row.updated_by = user.id
    row.updated_at = clock.now()
    db.flush()  # session has autoflush off; make the new row visible to current()
    after = bands.current(db)
    audit_chain.record(db, user, "settings.bands.update", "app_setting", bands.SETTING_KEY,
                       {"before": before, "after": after})
    db.commit()
    return {**after, "note": "Applies to new scores. Existing predictions keep their band."}
