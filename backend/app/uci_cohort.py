"""Build the committed UCI patient cohort the demo loader draws from.

Source: the hackathon dataset "Diabetes 130-US Hospitals 1999-2008" (diabetic_data.csv +
IDS_mapping.csv). The full CSV is 19 MB and gitignored, so Render never sees it. This
script reproduces the model's patient-level held-out TEST split (same cohort rules and
seed as app/ml/train.py), so no patient the model trained on is ever shown as a live
patient, and writes those rows to app/data/uci_cohort.csv.gz (committed, ~1 MB).

Run from backend/:  python -m app.uci_cohort [--csv path/to/diabetic_data.csv]
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

from app.ml import paths

APP_DATA = Path(__file__).resolve().parent / "data"
COHORT_PATH = APP_DATA / "uci_cohort.csv.gz"
IDS_PATH = APP_DATA / "ids_mapping.json"

# UCI discharge_disposition_id -> the Front Desk vocabulary (FrontDeskRecord.tsx).
# Death/hospice IDs (11, 13, 14, 19-21) are already excluded from the cohort.
DISPOSITION = {
    1: "Home",
    6: "Home with home health service", 8: "Home with home health service",
    3: "Skilled nursing facility", 4: "Skilled nursing facility",
    15: "Skilled nursing facility", 24: "Skilled nursing facility",
    2: "Transfer to another hospital", 5: "Transfer to another hospital",
    10: "Transfer to another hospital", 22: "Transfer to another hospital",
    23: "Transfer to another hospital", 27: "Transfer to another hospital",
    28: "Transfer to another hospital", 29: "Transfer to another hospital",
    30: "Transfer to another hospital",
    7: "Left against medical advice",
}


def disposition_for(uci_id) -> str | None:
    try:
        return DISPOSITION.get(int(uci_id))
    except (TypeError, ValueError):
        return None


def parse_ids_mapping(path: Path) -> dict:
    """IDS_mapping.csv is three small tables stacked with blank separator rows."""
    out: dict[str, dict[str, str]] = {}
    current = None
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line.strip(",").strip():
            current = None
            continue
        key, _, desc = line.partition(",")
        if current is None:
            current = key.strip()
            out[current] = {}
            continue
        out[current][key.strip()] = desc.strip().strip('"').strip()
    return out


def build(csv_path: Path, seed: int = 42) -> dict:
    from app.ml.train import build_cohort, split_by_patient

    raw = pd.read_csv(csv_path, low_memory=False)
    cohort, counts = build_cohort(raw)
    _, _, te = split_by_patient(cohort, seed)
    test = cohort.iloc[te].copy()

    # The committed test predictions are in the same order: check before trusting them.
    preds = pd.read_csv(paths.TEST_PREDICTIONS_PATH)
    if len(preds) != len(test) or not np.array_equal(preds["y"].to_numpy(),
                                                     test["target"].to_numpy()):
        raise RuntimeError("Test split does not match test_predictions.csv.gz; "
                           "retrain (python -m app.ml.train) before rebuilding the cohort.")
    test["calibrated_p"] = preds["p"].to_numpy()
    test["decile"] = pd.qcut(test["calibrated_p"], 10, labels=False, duplicates="drop")

    APP_DATA.mkdir(parents=True, exist_ok=True)
    test.to_csv(COHORT_PATH, index=False, compression="gzip")
    ids_csv = csv_path.with_name("IDS_mapping.csv")
    if ids_csv.exists():
        IDS_PATH.write_text(json.dumps(parse_ids_mapping(ids_csv), indent=1), encoding="utf-8")
    return {**counts, "test_rows": int(len(test)),
            "test_patients": int(test["patient_nbr"].nunique()),
            "test_readmit_30d_rate": round(float(test["target"].mean()), 4),
            "file": str(COHORT_PATH), "bytes": COHORT_PATH.stat().st_size}


def load() -> pd.DataFrame:
    """The cohort for seeding; falls back to the small training seed pool."""
    if COHORT_PATH.exists():
        return pd.read_csv(COHORT_PATH, na_values="?", low_memory=False)
    return pd.read_csv(paths.SEED_POOL_PATH)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv", type=Path, default=paths.DATA_DIR / "diabetic_data.csv")
    print(build(ap.parse_args().csv))
