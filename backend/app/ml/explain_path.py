"""Path-based contributions for the Random Forest (spec §7.5, mode `path`).

An exact decomposition of the forest's raw (uncalibrated) probability along each
tree's decision path: raw = bias + sum(contributions). Uses only scikit-learn and
NumPy. Must be labelled "path-based contributions (SHAP-style approximation)",
never "SHAP".
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pandas as pd

from app.ml.features import build_features

LABEL = "Path-based contributions (SHAP-style approximation)"
SCOPE_NOTE = (
    "Contributions explain the Random Forest's raw score before calibration. "
    "They describe model behaviour, not medical causes."
)


@dataclass
class _Tree:
    feature: np.ndarray
    left: np.ndarray
    right: np.ndarray
    threshold: np.ndarray
    p1: np.ndarray  # P(class 1) at each node


_cache: dict[int, list[_Tree]] = {}


def _trees(rf) -> list[_Tree]:
    key = id(rf)
    if key not in _cache:
        pos = list(rf.classes_).index(1)
        out = []
        for est in rf.estimators_:
            t = est.tree_
            v = t.value[:, 0, :]
            p1 = v[:, pos] / np.clip(v.sum(axis=1), 1e-12, None)
            out.append(_Tree(t.feature, t.children_left, t.children_right, t.threshold, p1))
        _cache.clear()
        _cache[key] = out
    return _cache[key]


def _walk(tree: _Tree, x: np.ndarray, contrib: np.ndarray) -> float:
    node = 0
    while tree.left[node] != -1:
        f = tree.feature[node]
        # sklearn routes x <= threshold to the left child
        child = tree.left[node] if x[f] <= tree.threshold[node] else tree.right[node]
        contrib[f] += tree.p1[child] - tree.p1[node]
        node = child
    return float(tree.p1[node])


def explain(pipeline, metadata: dict, raw_row: dict) -> dict:
    """Return bias, per-original-feature contributions and per-tree spread."""
    pre, rf = pipeline.named_steps["pre"], pipeline.named_steps["rf"]
    X = build_features(pd.DataFrame([raw_row]))
    # Trees route on float32 inputs; match that exactly so the path equals predict_proba.
    xt = np.asarray(pre.transform(X), dtype=np.float32)[0]
    trees = _trees(rf)

    contrib_t = np.zeros(xt.shape[0])
    leaf_probs = np.empty(len(trees))
    bias = 0.0
    for i, tree in enumerate(trees):
        bias += tree.p1[0]
        leaf_probs[i] = _walk(tree, xt, contrib_t)
    n = len(trees)
    bias /= n
    contrib_t /= n

    by_feature: dict[str, float] = {}
    for idx, feat in enumerate(metadata["transformed_to_original"]):
        by_feature[feat] = by_feature.get(feat, 0.0) + float(contrib_t[idx])

    return {
        "bias": float(bias),
        "raw_score": float(leaf_probs.mean()),
        "contributions": by_feature,
        "tree_mean": float(leaf_probs.mean()),
        "tree_std": float(leaf_probs.std()),
        "engineered": X.iloc[0].to_dict(),
    }


def tree_spread_batch(pipeline, X: pd.DataFrame) -> np.ndarray:
    """Coefficient of variation of per-tree probabilities, for confidence calibration."""
    pre, rf = pipeline.named_steps["pre"], pipeline.named_steps["rf"]
    Xt = np.asarray(pre.transform(X), dtype=np.float32)
    pos = list(rf.classes_).index(1)
    probs = np.stack([est.predict_proba(Xt)[:, pos] for est in rf.estimators_])
    return probs.std(axis=0) / np.clip(probs.mean(axis=0), 1e-6, None)
