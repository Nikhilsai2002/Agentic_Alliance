"""Score an encounter and store the prediction with drivers, confidence and medication flags."""
from __future__ import annotations

import math

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app import clock
from app.ml import predict
from app.ml.features import RAW_COLUMNS, completeness
from app.models import Encounter, RiskPrediction
from app.services import abha, bands, explain, icd9

STAGES = ("ADMISSION", "PRE_DISCHARGE", "POST_DISCHARGE_D7")

# Inputs known at admission (docs/feature_timing.md). Everything else is missing, not zero.
ADMISSION_COLUMNS = {
    "age", "gender", "admission_type_id", "admission_source_id",
    "number_outpatient", "number_emergency", "number_inpatient", "diag_1",
}


MAX_STAY_DAYS = 14  # the training data's range for length of stay
MAX_DIAGNOSES = 16


def stay_days(enc: Encounter) -> int:
    """Length of stay so far (or in total once discharged), in the model's 1-14 range."""
    end = enc.discharged_at or clock.now()
    days = math.ceil((end - enc.admitted_at).total_seconds() / 86400)
    return min(MAX_STAY_DAYS, max(1, days))


def derived_inputs(db: Session | None, enc: Encounter) -> dict:
    """Inputs the front desk no longer enters, worked out from what the system knows.
    Only used when the stored value is empty (imported/UCI rows keep their own)."""
    out = {}
    if enc.time_in_hospital is None:
        out["time_in_hospital"] = stay_days(enc)
    if enc.number_diagnoses is None:
        found = {icd9.normalize(c) for c in (enc.diag_1, enc.diag_2, enc.diag_3) if c}
        if db is not None:
            found |= set(abha.condition_codes(db, enc.abha_consent_id))
        out["number_diagnoses"] = min(MAX_DIAGNOSES, max(1, len(found)))
    return out


def raw_row(enc: Encounter, stage: str = "PRE_DISCHARGE", db: Session | None = None) -> dict:
    row = {c: getattr(enc, c) for c in RAW_COLUMNS}
    if stage == "ADMISSION":
        return {c: (v if c in ADMISSION_COLUMNS else None) for c, v in row.items()}
    row.update(derived_inputs(db, enc))
    return row


def score_encounter(db: Session, enc: Encounter, stage: str = "PRE_DISCHARGE") -> RiskPrediction:
    if stage not in STAGES:
        raise ValueError(f"unknown stage {stage}")
    model = predict.load()
    row = raw_row(enc, stage, db)
    band_cfg = bands.current(db)
    scored = predict.score_raw([row], band_overrides=band_cfg)[0]
    exp = explain.explain(model.pipeline, model.metadata, row)
    conf = explain.confidence(model.metadata, exp["tree_mean"], exp["tree_std"], completeness(row))
    flags = explain.medication_flags(row, enc.medications_json)

    db.execute(update(RiskPrediction)
               .where(RiskPrediction.encounter_id == enc.id, RiskPrediction.is_latest.is_(True))
               .values(is_latest=False))
    pred = RiskPrediction(
        encounter_id=enc.id, prediction_stage=stage,
        probability=scored["probability"], raw_score=scored["raw_score"],
        times_baseline=scored["times_baseline"], band=scored["band"],
        model_version=scored["model_version"], explainer=exp["mode"],
        drivers_json=exp["drivers"], confidence_json=conf, medication_flags_json=flags,
        is_latest=True,
    )
    db.add(pred)
    db.flush()
    return pred


def refresh_explanations(db: Session) -> int:
    """Recompute the factors of every latest prediction with the current explainer.
    Probability, band and model are untouched (same model); only the explanation changes."""
    model = predict.load()
    n = 0
    for pred in db.scalars(select(RiskPrediction).where(RiskPrediction.is_latest.is_(True))):
        enc = db.get(Encounter, pred.encounter_id)
        if enc is None:
            continue
        exp = explain.explain(model.pipeline, model.metadata,
                              raw_row(enc, pred.prediction_stage or "PRE_DISCHARGE", db))
        pred.drivers_json, pred.explainer = exp["drivers"], exp["mode"]
        n += 1
    return n


def main() -> None:
    import argparse

    from app.db import SessionLocal

    ap = argparse.ArgumentParser(description="Recompute risk factors for saved scores")
    ap.add_argument("--refresh-explanations", action="store_true", required=True)
    ap.add_argument("--dry-run", action="store_true", help="only count, change nothing")
    args = ap.parse_args()
    with SessionLocal() as db:
        print(f"Database: {db.get_bind().url.render_as_string(hide_password=True)}")
        count = db.scalar(select(func.count(RiskPrediction.id))
                          .where(RiskPrediction.is_latest.is_(True)))
        print(f"Saved scores to refresh: {count}")
        if args.dry_run:
            return
        print(f"Refreshed {refresh_explanations(db)} explanations.")
        db.commit()


def to_api(pred: RiskPrediction, base_rate: float) -> dict:
    """PRD §9.3 response shape plus the build-doc additions."""
    drivers = pred.drivers_json or []
    return {
        "prediction_id": pred.id,
        "encounter_id": pred.encounter_id,
        "probability": pred.probability,
        "risk_category": pred.band,
        "times_baseline": pred.times_baseline,
        "base_rate": base_rate,
        "model_version": pred.model_version,
        "prediction_stage": pred.prediction_stage,
        "prediction_timestamp": pred.created_at.isoformat(),
        "is_latest": pred.is_latest,
        "confidence": pred.confidence_json,
        "medication_flags": pred.medication_flags_json or [],
        "risk_drivers": [
            {"feature": d["feature"], "direction": d["direction"], "label": d["label"],
             "value": d["value"], "sentence": d["sentence"]}
            for d in drivers[:5]
        ],
        "labels": {
            "probability": "Calibrated probability of readmission within 30 days",
            "bands": "Prototype bands, not clinically validated",
        },
    }


if __name__ == "__main__":
    main()
