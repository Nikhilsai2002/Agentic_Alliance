"""Prediction-time feature engineering shared by training, scoring, import and seeding (spec §7.2).

Input: a DataFrame with UCI-style raw columns (see RAW_COLUMNS).
Output: the engineered model frame (NUMERIC + CATEGORICAL), with NaN where an input
is not available (e.g. at an earlier care stage). Missing is never silently zero.
"""
from __future__ import annotations

import re

import numpy as np
import pandas as pd

RAW_COLUMNS = [
    "age", "gender", "admission_type_id", "admission_source_id", "time_in_hospital",
    "num_lab_procedures", "num_procedures", "num_medications", "number_outpatient",
    "number_emergency", "number_inpatient", "diag_1", "number_diagnoses",
    "max_glu_serum", "A1Cresult", "change", "diabetesMed", "insulin",
]

NUMERIC = [
    "age_mid", "time_in_hospital", "num_lab_procedures", "num_procedures", "num_medications",
    "number_diagnoses", "number_outpatient", "number_emergency", "number_inpatient",
]
CATEGORICAL = [
    "gender", "admission_type", "admission_source", "primary_diag_group",
    "glucose_serum", "a1c_result", "med_change", "diabetes_med", "insulin",
]
MODEL_FEATURES = NUMERIC + CATEGORICAL

# Columns excluded on purpose (spec §7.2): target, identifiers, discharge disposition,
# weight, payer code, race. A test asserts none of these are model inputs.
EXCLUDED = [
    "readmitted", "encounter_id", "patient_nbr", "discharge_disposition_id",
    "weight", "payer_code", "race",
]

# UCI discharge dispositions: expired or hospice (cannot be readmitted) — spec §7.1
DEATH_OR_HOSPICE_DISPOSITIONS = {11, 13, 14, 19, 20, 21}

# The 23 UCI medication columns, used for the medication-change radar (U05), not the model.
MEDICATION_COLUMNS = [
    "metformin", "repaglinide", "nateglinide", "chlorpropamide", "glimepiride",
    "acetohexamide", "glipizide", "glyburide", "tolbutamide", "pioglitazone",
    "rosiglitazone", "acarbose", "miglitol", "troglitazone", "tolazamide", "examide",
    "citoglipton", "insulin", "glyburide-metformin", "glipizide-metformin",
    "glimepiride-pioglitazone", "metformin-rosiglitazone", "metformin-pioglitazone",
]

_AGE_RE = re.compile(r"\[(\d+)-(\d+)\)")


def age_midpoint(band) -> float:
    if band is None or (isinstance(band, float) and np.isnan(band)):
        return np.nan
    m = _AGE_RE.match(str(band).strip())
    if not m:
        return np.nan
    lo, hi = int(m.group(1)), int(m.group(2))
    return (lo + hi) / 2


def admission_type_group(v) -> str:
    try:
        v = int(v)
    except (TypeError, ValueError):
        return "unknown"
    return {1: "emergency", 7: "emergency", 2: "urgent", 3: "elective"}.get(v, "unknown")


def admission_source_group(v) -> str:
    try:
        v = int(v)
    except (TypeError, ValueError):
        return "other"
    if v == 7:
        return "emergency_room"
    if v in (1, 2, 3):
        return "referral"
    if v in (4, 5, 6, 10, 18, 22, 25, 26):
        return "transfer"
    return "other"


def icd9_chapter(code) -> str:
    """Group a primary ICD-9 code into the chapters listed in spec §7.2."""
    if code is None or (isinstance(code, float) and np.isnan(code)):
        return "other"
    s = str(code).strip()
    if not s or s[0] in "VvEe" or s == "?":
        return "other"
    try:
        x = float(s)
    except ValueError:
        return "other"
    if int(x) == 250:
        return "diabetes"
    if 390 <= x <= 459 or int(x) == 785:
        return "circulatory"
    if 460 <= x <= 519 or int(x) == 786:
        return "respiratory"
    if 520 <= x <= 579 or int(x) == 787:
        return "digestive"
    if 800 <= x <= 999:
        return "injury"
    if 710 <= x <= 739:
        return "musculoskeletal"
    if 580 <= x <= 629 or int(x) == 788:
        return "genitourinary"
    if 140 <= x <= 239:
        return "neoplasms"
    return "other"


def department_for_diag(code) -> str:
    """Demo department assignment by ICD-9 range (spec §7.7)."""
    chapter = icd9_chapter(code)
    if chapter == "circulatory":
        return "Cardiology"
    if chapter == "diabetes":
        return "Endocrinology"
    if chapter == "respiratory":
        return "Pulmonology"
    try:
        x = float(str(code))
        if 320 <= x <= 389:
            return "Neurology"
    except ValueError:
        pass
    return "General Medicine"


def _cat(series: pd.Series, mapping: dict | None = None,
         missing: str = "not_measured") -> pd.Series:
    s = series.astype("object")
    s = s.where(~s.isin(["?", "None", "", None]), np.nan)
    if mapping:
        s = s.map(lambda v: mapping.get(v, v) if isinstance(v, str) else v)
    return s.fillna(missing).astype(str)


def build_features(raw: pd.DataFrame) -> pd.DataFrame:
    """Raw UCI-style rows -> engineered model frame (index preserved)."""
    df = raw.copy()
    for col in RAW_COLUMNS:
        if col not in df.columns:
            df[col] = np.nan

    out = pd.DataFrame(index=df.index)
    out["age_mid"] = df["age"].map(age_midpoint).astype(float)
    for col in NUMERIC[1:]:
        out[col] = pd.to_numeric(df[col], errors="coerce").astype(float)

    out["gender"] = _cat(df["gender"], missing="unknown").str.lower()
    out["admission_type"] = df["admission_type_id"].map(admission_type_group)
    out["admission_source"] = df["admission_source_id"].map(admission_source_group)
    out["primary_diag_group"] = df["diag_1"].map(icd9_chapter)
    # 'not_measured' is a real value for labs (spec §7.2)
    out["glucose_serum"] = _cat(df["max_glu_serum"])
    out["a1c_result"] = _cat(df["A1Cresult"])
    out["med_change"] = _cat(df["change"], {"Ch": "changed", "No": "no_change"}, "unknown")
    out["diabetes_med"] = _cat(df["diabetesMed"], {"Yes": "yes", "No": "no"}, "unknown")
    out["insulin"] = _cat(df["insulin"], missing="unknown").str.lower()
    return out[MODEL_FEATURES]


def completeness(raw_row: dict) -> float:
    """Share of raw model inputs that are present (U03)."""
    present = 0
    for col in RAW_COLUMNS:
        v = raw_row.get(col)
        if v is None or v == "" or v == "?" or (isinstance(v, float) and np.isnan(v)):
            continue
        present += 1
    return present / len(RAW_COLUMNS)


def medication_change_count(raw_row: dict) -> int:
    return sum(1 for c in MEDICATION_COLUMNS if str(raw_row.get(c, "")).strip() in ("Up", "Down"))
