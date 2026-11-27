"""Probability calibrators fitted on the calibration split only (spec §7.3 step 3).

Platt (sigmoid) is the default because it is strictly monotonic, so percentile bands and
the threshold tuner never hit large ties. Isotonic is fitted too and its Brier score is
reported in metadata for comparison.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from sklearn.isotonic import IsotonicRegression
from sklearn.linear_model import LogisticRegression

_EPS = 1e-6


def _logit(p: np.ndarray) -> np.ndarray:
    p = np.clip(np.asarray(p, dtype=float), _EPS, 1 - _EPS)
    return np.log(p / (1 - p))


@dataclass
class PlattCalibrator:
    a: float
    b: float
    method: str = "sigmoid"

    @classmethod
    def fit(cls, raw: np.ndarray, y: np.ndarray) -> PlattCalibrator:
        lr = LogisticRegression(C=1e6, max_iter=1000)
        lr.fit(_logit(raw).reshape(-1, 1), y)
        return cls(a=float(lr.coef_[0, 0]), b=float(lr.intercept_[0]))

    def transform(self, raw) -> np.ndarray:
        z = self.a * _logit(np.atleast_1d(raw)) + self.b
        return 1.0 / (1.0 + np.exp(-z))


@dataclass
class IsotonicCalibrator:
    model: IsotonicRegression
    method: str = "isotonic"

    @classmethod
    def fit(cls, raw: np.ndarray, y: np.ndarray) -> IsotonicCalibrator:
        iso = IsotonicRegression(out_of_bounds="clip", y_min=0.0, y_max=1.0)
        iso.fit(np.asarray(raw, dtype=float), y)
        return cls(model=iso)

    def transform(self, raw) -> np.ndarray:
        return self.model.predict(np.atleast_1d(np.asarray(raw, dtype=float)))
