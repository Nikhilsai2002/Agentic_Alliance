"""Observed 30-day readmission rate for each factor value, from real admissions.

Used to cross-check the explanation: a factor is listed as raising (or lowering) this
patient's score only when the historical data for that value points the same way. When the
model's contribution and the data disagree, the contribution reflects an interaction with
the patient's other factors (e.g. age split after prior stays) and would read as a medical
contradiction ("age 80-90 lowers risk" although that age group is readmitted more often),
so it is not shown as a reason.

Source: the model's held-out test admissions (app/data/uci_cohort.csv.gz, committed; the
model never trained on them), with deaths and hospice discharges removed as in training.
"""
from __future__ import annotations

import math
from functools import lru_cache

import pandas as pd

from app.ml import paths
from app.ml.features import DEATH_OR_HOSPICE_DISPOSITIONS, RAW_COLUMNS, build_features

COHORT_PATH = paths.ML_DIR.parent / "data" / "uci_cohort.csv.gz"
TOLERANCE = 0.005  # within 0.5 percentage points of the average = no clear direction
MIN_ROWS = 100     # fewer admissions with this value = not enough data to judge

_CAPPED = {"number_inpatient", "number_emergency", "number_outpatient"}
_BINS = {  # upper edges, inclusive
    "time_in_hospital": [1, 3, 6, 9],
    "number_diagnoses": [3, 5, 7, 9],
    "num_lab_procedures": [30, 45, 60],
    "num_medications": [10, 15, 20],
    "num_procedures": [0, 1, 2],
}


def bucket(feature: str, value):
    """The group a value is compared in (counts capped at 5, stay figures in ranges)."""
    if value is None or (isinstance(value, float) and math.isnan(value)):
        return None
    if feature in _CAPPED:
        return min(int(value), 5)
    if feature in _BINS:
        return next((i for i, edge in enumerate(_BINS[feature]) if value <= edge),
                    len(_BINS[feature]))
    return value


@lru_cache(maxsize=1)
def table() -> tuple[float, dict[str, dict]] | None:
    """(overall rate, {feature: {bucket: (rate, rows)}}), or None without the cohort file."""
    if not COHORT_PATH.exists():
        return None
    d = pd.read_csv(COHORT_PATH, low_memory=False)
    d = d[~d["discharge_disposition_id"].isin(DEATH_OR_HOSPICE_DISPOSITIONS)]
    y = (d["readmitted"] == "<30").astype(int).to_numpy()
    feats = build_features(d[RAW_COLUMNS].reset_index(drop=True))
    out: dict[str, dict] = {}
    for f in feats.columns:
        keys = feats[f].map(lambda v, f=f: bucket(f, v))
        g = pd.DataFrame({"k": keys, "y": y}).dropna().groupby("k")["y"].agg(["mean", "count"])
        out[f] = {k: (float(r["mean"]), int(r["count"])) for k, r in g.iterrows()}
    return float(y.mean()), out


def direction(feature: str, value) -> int | None:
    """+1 if admissions with this value were readmitted more often than average, -1 if less
    often, 0 if about average; None when the data cannot say (unknown value, too few rows)."""
    t = table()
    if t is None:
        return None
    overall, rates = t
    cell = rates.get(feature, {}).get(bucket(feature, value))
    if not cell or cell[1] < MIN_ROWS:
        return None
    diff = cell[0] - overall
    return 0 if abs(diff) < TOLERANCE else (1 if diff > 0 else -1)
