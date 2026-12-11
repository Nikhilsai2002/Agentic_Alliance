"""Explainer adapter (EXPLAINER=shap|path), driver sentences, confidence (U03), med flags (U05)."""
from __future__ import annotations

import json
import math
from functools import lru_cache
from pathlib import Path

from app.config import get_settings
from app.ml import data_rates, explain_path
from app.ml.features import MEDICATION_COLUMNS

_LABELS_PATH = Path(__file__).resolve().parent.parent / "ml" / "driver_labels.json"


@lru_cache
def _labels() -> dict:
    return json.loads(_LABELS_PATH.read_text(encoding="utf-8"))


def _display_value(feature: str, engineered: dict, raw_row: dict) -> str:
    labels = _labels()
    meta = labels["features"].get(feature, {})
    if meta.get("raw"):
        v = raw_row.get(meta["raw"])
        return str(v) if v not in (None, "") else "missing"
    v = engineered.get(feature)
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return "missing"
    if isinstance(v, float) and v.is_integer():
        return str(int(v))
    return labels["values"].get(str(v), str(v).replace("_", " "))


# "This stay" counts the front desk does not enter: when empty the model uses a typical
# value, so they are not this patient's own facts and are not listed as factors.
NOT_ENTERED_SKIP = {"time_in_hospital", "num_lab_procedures", "num_procedures",
                    "num_medications", "number_diagnoses"}  # same names as the raw inputs
# Contributions smaller than this (0.2 percentage points of raw score) are noise, not reasons
MIN_EFFECT = 0.002


def _missing(v) -> bool:
    return v is None or v == "" or (isinstance(v, float) and math.isnan(v))


def explain(pipeline, metadata: dict, raw_row: dict, top_n: int = 5) -> dict:
    """Returns the explanation payload. SHAP is used only when configured AND installed;
    otherwise the path method runs and is labelled honestly.

    Only this patient's real reasons are listed: a factor needs a contribution of at least
    MIN_EFFECT, a value actually entered for the stay, and a direction that agrees with the
    historical readmission rate for this patient's value (data_rates). A disagreeing
    contribution comes from an interaction with other factors and is counted in `mixed`."""
    mode, fallback_reason = get_settings().explainer, None
    if mode == "shap":
        try:
            import shap  # noqa: F401
        except ImportError:
            mode, fallback_reason = "path", "shap library not installed on this host"
        else:  # pragma: no cover - optional dependency
            mode, fallback_reason = "path", "shap adapter not enabled in this build"

    res = explain_path.explain(pipeline, metadata, raw_row)
    labels = _labels()
    drivers, mixed = [], []
    for feat, c in res["contributions"].items():
        if abs(c) < MIN_EFFECT:
            continue
        if feat in NOT_ENTERED_SKIP and _missing(raw_row.get(feat)):
            continue
        seen = data_rates.direction(feat, res["engineered"].get(feat))
        if seen and seen != (1 if c > 0 else -1):
            mixed.append(labels["features"].get(feat, {}).get("label", feat))
            continue
        direction = "increases_predicted_risk" if c > 0 else "decreases_predicted_risk"
        label = labels["features"].get(feat, {}).get("label", feat)
        value = _display_value(feat, res["engineered"], raw_row)
        tpl = labels["templates"]["up" if c > 0 else "down"]
        item = {
            "feature": feat, "label": label, "value": value, "contribution": c,
            "direction": direction, "sentence": tpl.format(label=label, value=value),
        }
        note = (labels.get("notes") or {}).get(f"{feat}:{'up' if c > 0 else 'down'}")
        if note and not (feat == "a1c_result" and value == "not measured"):
            item["note"] = note
        drivers.append(item)
    drivers.sort(key=lambda d: abs(d["contribution"]), reverse=True)
    return {
        "mode": mode,
        "label": explain_path.LABEL,
        "scope_note": explain_path.SCOPE_NOTE,
        "mixed": mixed,
        # Every factor's contribution, unfiltered: bias + sum == raw score (exact)
        "contributions": res["contributions"],
        "fallback_reason": fallback_reason,
        "bias": res["bias"],
        "raw_score": res["raw_score"],
        "drivers": drivers,
        "top_up": [d for d in drivers if d["contribution"] > 0][:top_n],
        "top_down": [d for d in drivers if d["contribution"] < 0][:top_n],
        "tree_mean": res["tree_mean"],
        "tree_std": res["tree_std"],
    }


def confidence(metadata: dict, tree_mean: float, tree_std: float, completeness: float) -> dict:
    """U03: model self-agreement + input completeness. Not clinical certainty."""
    ref = metadata.get("confidence") or {}
    spread = tree_std / max(tree_mean, 1e-6)
    p50, p80 = ref.get("p50", float("inf")), ref.get("p80", float("inf"))
    if completeness < ref.get("min_completeness_moderate", 0.75) or spread > p80:
        level = "Low"
    elif completeness >= ref.get("min_completeness_higher", 0.90) and spread <= p50:
        level = "Higher"
    else:
        level = "Moderate"
    return {
        "level": level,
        "tree_spread": spread,
        "completeness": completeness,
        "review_recommended": level == "Low",
        "note": "Confidence describes the model's agreement with itself and input "
                "completeness, not clinical certainty.",
    }


def medication_flags(raw_row: dict, medications: dict | None) -> list[dict]:
    """U05: prompts for clinician review only; never names a drug to start, stop or dose."""
    meds = medications or {}
    flags = []
    changed = [m for m in MEDICATION_COLUMNS if str(meds.get(m, "")).strip() in ("Up", "Down")]
    if str(raw_row.get("change", "")) == "Ch" or changed:
        flags.append({"key": "med_changed",
                      "text": "Medication changed during stay: reconciliation review suggested"})
    insulin = str(raw_row.get("insulin") or meds.get("insulin") or "")
    if insulin in ("Up", "Down"):
        flags.append({"key": "insulin_dose_change",
                      "text": "Insulin dose changed during stay: confirm the discharge "
                              "instructions match the new schedule"})
    if len(changed) >= 2:
        flags.append({"key": "multiple_changes",
                      "text": f"{len(changed)} medications changed: consider teach-back "
                              "on the new schedule"})
    n_meds = raw_row.get("num_medications")
    if isinstance(n_meds, (int, float)) and n_meds >= 20:
        flags.append({"key": "high_med_count",
                      "text": f"{int(n_meds)} medications this stay: complexity review suggested"})
    return flags
