"""Load artifacts once and score raw encounter rows (spec §7, F03)."""
from __future__ import annotations

import json
import os
import threading
from dataclasses import dataclass
from typing import Any

import joblib
import numpy as np
import pandas as pd
import psutil

from app.ml import paths
from app.ml.features import build_features, completeness


class ModelUnavailable(RuntimeError):
    pass


@dataclass
class LoadedModel:
    pipeline: Any
    calibrator: Any
    metadata: dict

    @property
    def version(self) -> str:
        return self.metadata["model_version"]

    @property
    def base_rate(self) -> float:
        return float(self.metadata["base_rate"])


_lock = threading.Lock()
_model: LoadedModel | None = None


def load(force: bool = False) -> LoadedModel:
    global _model
    with _lock:
        if _model is not None and not force:
            return _model
        if not paths.MODEL_PATH.exists():
            raise ModelUnavailable("model artifact missing; run python -m app.ml.train")
        _model = LoadedModel(
            pipeline=joblib.load(paths.MODEL_PATH),
            calibrator=joblib.load(paths.CALIBRATOR_PATH),
            metadata=json.loads(paths.METADATA_PATH.read_text(encoding="utf-8")),
        )
        return _model


def rss_mb() -> float:
    return round(psutil.Process(os.getpid()).memory_info().rss / (1024 * 1024), 1)


def band_for(p: float, metadata: dict, overrides: dict | None = None) -> str:
    bands = dict(metadata["bands"])
    if overrides:
        bands.update(overrides)
    if bands.get("mode") == "fixed":
        fixed = bands["fixed_alternative"]
        hi, med = fixed["high_cutoff"], fixed["medium_cutoff"]
    else:
        hi, med = bands["high_cutoff"], bands["medium_cutoff"]
    if p >= hi:
        return "HIGH"
    if p >= med:
        return "MEDIUM"
    return "LOW"


def score_raw(rows: list[dict], band_overrides: dict | None = None) -> list[dict]:
    m = load()
    X = build_features(pd.DataFrame(rows))
    raw = m.pipeline.predict_proba(X)[:, 1]
    cal = np.asarray(m.calibrator.transform(raw), dtype=float)
    out = []
    for row, r, p in zip(rows, raw, cal, strict=True):
        out.append({
            "probability": float(p),
            "raw_score": float(r),
            "times_baseline": float(p / m.base_rate),
            "band": band_for(float(p), m.metadata, band_overrides),
            "model_version": m.version,
            "completeness": completeness(row),
        })
    return out
