"""Train the CareGuard readmission model on UCI Diabetes 130-US Hospitals (spec §7).

Usage (from backend/):  python -m app.ml.train [--trees 150] [--seed 42]

Outputs in app/ml/artifacts/: model.joblib, calibrator.joblib, metadata.json,
threshold_table.json, reference_stats.json, neighbours.joblib,
test_predictions.csv.gz, seed_pool.csv.gz
"""
from __future__ import annotations

import argparse
import io
import json
import logging
import zipfile

import httpx
import joblib
import numpy as np
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import RandomForestClassifier
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, brier_score_loss, roc_auc_score
from sklearn.model_selection import GroupShuffleSplit
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

from app import clock
from app.ml import paths
from app.ml.calibrate import IsotonicCalibrator, PlattCalibrator
from app.ml.explain_path import tree_spread_batch
from app.ml.features import (
    CATEGORICAL,
    DEATH_OR_HOSPICE_DISPOSITIONS,
    MEDICATION_COLUMNS,
    MODEL_FEATURES,
    NUMERIC,
    RAW_COLUMNS,
    build_features,
)

log = logging.getLogger("careguard.train")

UCI_URL = (
    "https://archive.ics.uci.edu/static/public/296/"
    "diabetes+130-us+hospitals+for+years+1999-2008.zip"
)
NEIGHBOUR_FEATURES = [
    "age_mid", "time_in_hospital", "num_lab_procedures", "num_medications",
    "number_diagnoses", "number_outpatient", "number_emergency", "number_inpatient",
]


# ---------------------------------------------------------------- data
def load_raw() -> pd.DataFrame:
    paths.DATA_DIR.mkdir(parents=True, exist_ok=True)
    csv_path = paths.DATA_DIR / "diabetic_data.csv"
    if not csv_path.exists():
        log.info("downloading UCI dataset")
        resp = httpx.get(UCI_URL, timeout=120, follow_redirects=True)
        resp.raise_for_status()
        _extract_csv(resp.content, csv_path)
    return pd.read_csv(csv_path, low_memory=False)


def _extract_csv(blob: bytes, target) -> None:
    with zipfile.ZipFile(io.BytesIO(blob)) as zf:
        for name in zf.namelist():
            base = name.rsplit("/", 1)[-1]
            if base == "diabetic_data.csv":
                target.write_bytes(zf.read(name))
                return
            if base.endswith(".zip"):
                try:
                    _extract_csv(zf.read(name), target)
                    return
                except FileNotFoundError:
                    continue
    raise FileNotFoundError("diabetic_data.csv not found in UCI archive")


def build_cohort(df: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    counts = {"raw_rows": int(len(df))}
    mask_dead = df["discharge_disposition_id"].isin(DEATH_OR_HOSPICE_DISPOSITIONS)
    counts["removed_death_or_hospice"] = int(mask_dead.sum())
    df = df[~mask_dead]
    mask_gender = df["gender"].astype(str).str.startswith("Unknown")
    counts["removed_unknown_gender"] = int(mask_gender.sum())
    df = df[~mask_gender].copy()
    df["target"] = (df["readmitted"] == "<30").astype(int)
    counts["cohort_rows"] = int(len(df))
    counts["cohort_patients"] = int(df["patient_nbr"].nunique())
    return df.reset_index(drop=True), counts


def split_by_patient(df: pd.DataFrame, seed: int):
    groups = df["patient_nbr"].to_numpy()
    gss = GroupShuffleSplit(n_splits=1, train_size=0.70, random_state=seed)
    train_idx, rest_idx = next(gss.split(df, groups=groups))
    rest = df.iloc[rest_idx]
    gss2 = GroupShuffleSplit(n_splits=1, train_size=0.50, random_state=seed + 1)
    cal_rel, test_rel = next(gss2.split(rest, groups=rest["patient_nbr"].to_numpy()))
    cal_idx, test_idx = rest_idx[cal_rel], rest_idx[test_rel]
    for a, b in ((train_idx, cal_idx), (train_idx, test_idx), (cal_idx, test_idx)):
        overlap = set(df.iloc[a]["patient_nbr"]) & set(df.iloc[b]["patient_nbr"])
        assert not overlap, "patient leakage across splits"
    return train_idx, cal_idx, test_idx


# ---------------------------------------------------------------- models
def make_rf_pipeline(trees: int, seed: int) -> Pipeline:
    pre = ColumnTransformer(
        [
            ("num", SimpleImputer(strategy="median"), NUMERIC),
            ("cat", OneHotEncoder(handle_unknown="ignore", sparse_output=False), CATEGORICAL),
        ],
        verbose_feature_names_out=False,
    )
    rf = RandomForestClassifier(
        n_estimators=trees, max_depth=12, min_samples_leaf=30, n_jobs=1,
        class_weight=None, random_state=seed,
    )
    return Pipeline([("pre", pre), ("rf", rf)])


def make_lr_pipeline() -> Pipeline:
    pre = ColumnTransformer(
        [
            ("num", Pipeline([("imp", SimpleImputer(strategy="median")),
                              ("sc", StandardScaler())]), NUMERIC),
            ("cat", OneHotEncoder(handle_unknown="ignore"), CATEGORICAL),
        ]
    )
    return Pipeline([("pre", pre), ("lr", LogisticRegression(max_iter=2000))])


def transformed_to_original(pipe: Pipeline) -> list[str]:
    """Map each transformed column back to its original feature (for explanations)."""
    pre: ColumnTransformer = pipe.named_steps["pre"]
    mapping = list(NUMERIC)
    ohe: OneHotEncoder = pre.named_transformers_["cat"]
    for feat, cats in zip(CATEGORICAL, ohe.categories_, strict=True):
        mapping.extend([feat] * len(cats))
    assert len(mapping) == len(pre.get_feature_names_out())
    return mapping


# ---------------------------------------------------------------- metrics
def top_k_metrics(y: np.ndarray, p: np.ndarray, frac: float) -> dict:
    n_flag = int(round(len(p) * frac))
    order = np.argsort(-p, kind="stable")
    flagged = np.zeros(len(p), dtype=bool)
    flagged[order[:n_flag]] = True
    tp = int((flagged & (y == 1)).sum())
    fp = int((flagged & (y == 0)).sum())
    fn = int((~flagged & (y == 1)).sum())
    tn = int((~flagged & (y == 0)).sum())
    return {
        "flag_fraction": frac, "cutoff_probability": float(p[order[n_flag - 1]]),
        "tp": tp, "fp": fp, "fn": fn, "tn": tn,
        "precision": tp / max(tp + fp, 1), "recall": tp / max(tp + fn, 1),
        "flagged_per_readmission_found": (tp + fp) / max(tp, 1),
    }


def calibration_curve(y: np.ndarray, p: np.ndarray, bins: int = 10) -> list[dict]:
    qs = np.quantile(p, np.linspace(0, 1, bins + 1))
    out = []
    for i in range(bins):
        lo, hi = qs[i], qs[i + 1]
        m = (p >= lo) & (p <= hi) if i == bins - 1 else (p >= lo) & (p < hi)
        if m.sum() == 0:
            continue
        out.append({"bin": i, "n": int(m.sum()), "mean_predicted": float(p[m].mean()),
                    "observed_rate": float(y[m].mean())})
    return out


def threshold_table(y: np.ndarray, p: np.ndarray) -> list[dict]:
    rows = []
    for c in np.round(np.arange(0, 1.0001, 0.005), 3):
        flagged = p >= c
        rows.append({
            "cutoff": float(c),
            "tp": int((flagged & (y == 1)).sum()), "fp": int((flagged & (y == 0)).sum()),
            "fn": int((~flagged & (y == 1)).sum()), "tn": int((~flagged & (y == 0)).sum()),
        })
    return rows


def reference_stats(X: pd.DataFrame) -> dict:
    """Training distributions for PSI drift checks (U32)."""
    stats = {}
    for col in NUMERIC:
        v = X[col].dropna().to_numpy()
        edges = np.unique(np.quantile(v, np.linspace(0, 1, 11)))
        hist, _ = np.histogram(v, bins=edges)
        stats[col] = {"type": "numeric", "edges": edges.tolist(),
                      "proportions": (hist / hist.sum()).tolist(),
                      "missing_rate": float(X[col].isna().mean())}
    for col in CATEGORICAL:
        vc = X[col].value_counts(normalize=True)
        stats[col] = {"type": "categorical", "proportions": vc.to_dict()}
    return stats


# ---------------------------------------------------------------- main
def main(trees: int = 150, seed: int = 42) -> dict:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(message)s")
    paths.ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)

    raw, counts = build_cohort(load_raw())
    X = build_features(raw)
    y = raw["target"].to_numpy()
    tr, ca, te = split_by_patient(raw, seed)
    log.info("split train=%d cal=%d test=%d", len(tr), len(ca), len(te))
    base_rate = float(y[tr].mean())

    # 1. Baseline
    lr = make_lr_pipeline().fit(X.iloc[tr], y[tr])
    p_lr = lr.predict_proba(X.iloc[te])[:, 1]

    # 2. Random Forest
    rf = make_rf_pipeline(trees, seed).fit(X.iloc[tr], y[tr])
    raw_cal = rf.predict_proba(X.iloc[ca])[:, 1]
    raw_te = rf.predict_proba(X.iloc[te])[:, 1]

    # 3. Calibrate on the calibration split only
    platt = PlattCalibrator.fit(raw_cal, y[ca])
    iso = IsotonicCalibrator.fit(raw_cal, y[ca])
    p_te = platt.transform(raw_te)
    p_te_iso = iso.transform(raw_te)

    # 4. Metrics on the held-out test split
    y_te = y[te]
    metrics = {
        "test_rows": int(len(te)), "test_base_rate": float(y_te.mean()),
        "logistic_regression": {
            "roc_auc": float(roc_auc_score(y_te, p_lr)),
            "pr_auc": float(average_precision_score(y_te, p_lr)),
            "top_10pct": top_k_metrics(y_te, p_lr, 0.10),
        },
        "random_forest": {
            "roc_auc": float(roc_auc_score(y_te, raw_te)),
            "pr_auc": float(average_precision_score(y_te, raw_te)),
            "brier_uncalibrated": float(brier_score_loss(y_te, raw_te)),
            "brier_sigmoid": float(brier_score_loss(y_te, p_te)),
            "brier_isotonic": float(brier_score_loss(y_te, p_te_iso)),
            "top_10pct": top_k_metrics(y_te, p_te, 0.10),
            "calibration_curve": calibration_curve(y_te, p_te),
            "max_calibrated_probability": float(p_te.max()),
            "share_above_0_40": float((p_te >= 0.40).mean()),
            "share_above_0_70": float((p_te >= 0.70).mean()),
        },
    }
    rf_auc = metrics["random_forest"]["roc_auc"]
    if rf_auc > 0.80:
        log.warning("ROC-AUC %.3f > 0.80 — suspect leakage, check feature timing", rf_auc)

    # Percentile band cutoffs (U07 defaults: High = top 10%, Medium = next 20%)
    high_cut = float(np.quantile(p_te, 0.90))
    med_cut = float(np.quantile(p_te, 0.70))

    # U03: reference distribution of per-tree disagreement on the test split
    spread = tree_spread_batch(rf, X.iloc[te])
    confidence_ref = {
        "measure": "coefficient of variation of per-tree probabilities",
        "p50": float(np.quantile(spread, 0.50)),
        "p80": float(np.quantile(spread, 0.80)),
        "min_completeness_higher": 0.90,
        "min_completeness_moderate": 0.75,
    }

    version = f"rf-{clock.now():%Y%m%d}-{trees}t"
    metadata = {
        "model_version": version,
        "trained_at": clock.now().isoformat(),
        "git_hash": "unknown (git not installed)",
        "dataset": "UCI Diabetes 130-US Hospitals 1999-2008 (id 296)",
        "seed": seed,
        "params": {"n_estimators": trees, "max_depth": 12, "min_samples_leaf": 30},
        "features": MODEL_FEATURES,
        "numeric_features": NUMERIC,
        "categorical_features": CATEGORICAL,
        "raw_columns": RAW_COLUMNS,
        "transformed_to_original": transformed_to_original(rf),
        "base_rate": base_rate,
        "cohort": counts,
        "splits": {"train": int(len(tr)), "calibration": int(len(ca)), "test": int(len(te))},
        "calibration_method": platt.method,
        "confidence": confidence_ref,
        "bands": {
            "mode": "percentile",
            "high_top_fraction": 0.10, "medium_next_fraction": 0.20,
            "high_cutoff": high_cut, "medium_cutoff": med_cut,
            "fixed_alternative": {"high_cutoff": 0.70, "medium_cutoff": 0.40},
        },
        "metrics": metrics,
        "label": "Offline test metrics on UCI historical data, not live performance.",
    }

    # 5. Save artifacts
    joblib.dump(rf, paths.MODEL_PATH, compress=3)
    joblib.dump(platt, paths.CALIBRATOR_PATH)
    paths.METADATA_PATH.write_text(json.dumps(metadata, indent=2), encoding="utf-8")
    paths.THRESHOLD_TABLE_PATH.write_text(
        json.dumps({"n": int(len(te)), "positives": int(y_te.sum()),
                    "rows": threshold_table(y_te, p_te)}), encoding="utf-8")
    paths.REFERENCE_STATS_PATH.write_text(
        json.dumps(reference_stats(X.iloc[tr])), encoding="utf-8")
    pd.DataFrame({"y": y_te, "p": p_te, "p_raw": raw_te}).to_csv(
        paths.TEST_PREDICTIONS_PATH, index=False, compression="gzip")

    # Neighbour index for "patients like this" (U04): standardized numeric subset
    Xn = X.iloc[tr][NEIGHBOUR_FEATURES].fillna(X.iloc[tr][NEIGHBOUR_FEATURES].median())
    mu, sd = Xn.mean().to_numpy(), Xn.std().replace(0, 1).to_numpy()
    joblib.dump({"features": NEIGHBOUR_FEATURES, "mean": mu, "std": sd,
                 "X": ((Xn.to_numpy() - mu) / sd).astype(np.float32),
                 "y": y[tr].astype(np.int8)}, paths.NEIGHBOURS_PATH, compress=3)

    # Seed pool: real test-split rows across risk deciles (spec §7.7)
    test_raw = raw.iloc[te].copy()
    test_raw["calibrated_p"] = p_te
    test_raw["decile"] = pd.qcut(p_te, 10, labels=False, duplicates="drop")
    keep = (["encounter_id", "patient_nbr", "race", "diag_2", "diag_3", "target",
             "calibrated_p", "decile"] + RAW_COLUMNS + MEDICATION_COLUMNS)
    keep = list(dict.fromkeys(c for c in keep if c in test_raw.columns))
    pool = test_raw.groupby("decile").sample(n=60, random_state=seed)
    pool[keep].to_csv(paths.SEED_POOL_PATH, index=False, compression="gzip")

    log.info("saved %s", version)
    return metadata


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--trees", type=int, default=150)
    ap.add_argument("--seed", type=int, default=42)
    args = ap.parse_args()
    md = main(args.trees, args.seed)
    m = md["metrics"]
    print(json.dumps({
        "model_version": md["model_version"], "cohort": md["cohort"],
        "base_rate_train": round(md["base_rate"], 4),
        "test_base_rate": round(m["test_base_rate"], 4),
        "lr": {k: round(v, 4) for k, v in m["logistic_regression"].items() if k != "top_10pct"},
        "rf": {k: round(m["random_forest"][k], 4) for k in
               ("roc_auc", "pr_auc", "brier_uncalibrated", "brier_sigmoid", "brier_isotonic",
                "max_calibrated_probability", "share_above_0_40", "share_above_0_70")},
        "rf_top10": {k: round(v, 4) if isinstance(v, float) else v
                     for k, v in m["random_forest"]["top_10pct"].items()},
        "bands": md["bands"],
    }, indent=2))
