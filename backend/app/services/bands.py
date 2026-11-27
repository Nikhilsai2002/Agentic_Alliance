"""Risk band configuration: percentile bands from U07 (default) or the PRD's fixed cutoffs."""
from __future__ import annotations

from functools import lru_cache

import numpy as np
import pandas as pd
from sqlalchemy.orm import Session

from app.ml import paths
from app.ml.predict import load
from app.models import AppSetting

SETTING_KEY = "bands"


@lru_cache
def test_predictions() -> tuple[np.ndarray, np.ndarray]:
    df = pd.read_csv(paths.TEST_PREDICTIONS_PATH)
    return df["y"].to_numpy(dtype=int), df["p"].to_numpy(dtype=float)


def cutoff_for_top_fraction(frac: float) -> float:
    _, p = test_predictions()
    return float(np.quantile(p, 1 - frac))


def counts_at(cutoff: float) -> dict:
    y, p = test_predictions()
    flagged = p >= cutoff
    tp = int((flagged & (y == 1)).sum())
    fp = int((flagged & (y == 0)).sum())
    fn = int((~flagged & (y == 1)).sum())
    tn = int((~flagged & (y == 0)).sum())
    n = len(y)
    return {
        "cutoff": cutoff, "tp": tp, "fp": fp, "fn": fn, "tn": tn,
        "flagged_per_100": 100 * (tp + fp) / n,
        "precision": tp / (tp + fp) if tp + fp else None,
        "recall": tp / (tp + fn) if tp + fn else None,
        "flagged_per_readmission_found": (tp + fp) / tp if tp else None,
    }


def current(db: Session) -> dict:
    """Effective band config: metadata defaults overlaid with the saved setting."""
    md = load().metadata["bands"]
    cfg = {
        "mode": md["mode"],
        "high_top_fraction": md["high_top_fraction"],
        "medium_next_fraction": md["medium_next_fraction"],
        "high_cutoff": md["high_cutoff"],
        "medium_cutoff": md["medium_cutoff"],
        "fixed_alternative": md["fixed_alternative"],
    }
    row = db.get(AppSetting, SETTING_KEY)
    if row:
        cfg.update(row.value_json)
    return cfg


def build(mode: str, high_top_fraction: float, medium_next_fraction: float,
          fixed_high: float | None = None, fixed_medium: float | None = None) -> dict:
    cfg = {"mode": mode, "high_top_fraction": high_top_fraction,
           "medium_next_fraction": medium_next_fraction}
    if mode == "percentile":
        cfg["high_cutoff"] = cutoff_for_top_fraction(high_top_fraction)
        cfg["medium_cutoff"] = cutoff_for_top_fraction(high_top_fraction + medium_next_fraction)
    elif fixed_high is not None and fixed_medium is not None:
        cfg["fixed_alternative"] = {"high_cutoff": fixed_high, "medium_cutoff": fixed_medium}
    return cfg


OPS_KEY = "operations"
OPS_DEFAULTS = {
    "overdue_alert_hours": 48,          # overdue follow-ups escalate to Leadership after this
    "assumed_risk_reduction": 0.20,     # estimator assumption, labelled as such
    "default_readmission_cost": 150000.0,  # INR, used when a department has none
    "default_readmission_los": 5.0,     # days, used when a department has none
}


def operations(db: Session) -> dict:
    row = db.get(AppSetting, OPS_KEY)
    return {**OPS_DEFAULTS, **(row.value_json if row else {})}
