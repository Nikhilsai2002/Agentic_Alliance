"""F03 prediction endpoints (PRD §API: predictions)."""
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.ml import predict
from app.models import Encounter, RiskPrediction, Role, User
from app.security import STAFF, require_role
from app.services import audit_chain, scoring, workflow

router = APIRouter(prefix="/api/predictions", tags=["predictions"])


def _encounter(db: Session, encounter_id: int) -> Encounter:
    enc = db.get(Encounter, encounter_id)
    if not enc:
        raise HTTPException(404, {"code": "not_found", "message": "Encounter not found"})
    return enc


def _model():
    try:
        return predict.load()
    except predict.ModelUnavailable:
        raise HTTPException(503, {"code": "model_unavailable",
                                  "message": "Score unavailable: model artifact missing"}) from None


def _latest(db: Session, encounter_id: int) -> RiskPrediction | None:
    """Risk is readable only after the doctor's evaluation (workflow.latest_prediction)."""
    return workflow.latest_prediction(db, encounter_id)


@router.post("/score/{encounter_id}")
def score(encounter_id: int, stage: str = Query("PRE_DISCHARGE"),
          db: Session = Depends(get_db),
          user: User = Depends(require_role(Role.CLINICIAN, Role.ADMIN))):
    if stage not in scoring.STAGES:
        raise HTTPException(422, {"code": "invalid_stage",
                                  "message": f"stage must be one of {scoring.STAGES}"})
    model = _model()
    enc = _encounter(db, encounter_id)
    if not enc.evaluated_at:
        raise HTTPException(409, {"code": "not_evaluated",
                                  "message": "Risk is scored when the doctor selects Evaluate "
                                             "for discharge"})
    pred = scoring.score_encounter(db, enc, stage)
    audit_chain.record(db, user, "prediction.score", "encounter", enc.id, {
        "prediction_id": pred.id, "probability": round(pred.probability, 6),
        "band": pred.band, "stage": stage, "model_version": pred.model_version})
    db.commit()
    return scoring.to_api(pred, model.base_rate)


@router.post("/score-batch")
def score_batch(stage: str = Query("PRE_DISCHARGE"), only_unscored: bool = True,
                db: Session = Depends(get_db), user: User = Depends(require_role(Role.ADMIN))):
    _model()
    encs = list(db.scalars(select(Encounter)))
    scored = 0
    for enc in encs:
        if not enc.evaluated_at or (only_unscored and _latest(db, enc.id)):
            continue  # unevaluated stays are scored by the doctor's evaluation
        scoring.score_encounter(db, enc, stage)
        scored += 1
    audit_chain.record(db, user, "prediction.score_batch", "encounter", None,
                       {"scored": scored, "stage": stage})
    db.commit()
    return {"scored": scored, "total_encounters": len(encs)}


@router.get("/{encounter_id}")
def latest(encounter_id: int, db: Session = Depends(get_db),
           _: User = Depends(require_role(*STAFF))):
    model = _model()
    _encounter(db, encounter_id)
    pred = _latest(db, encounter_id)
    if not pred:
        raise HTTPException(404, {"code": "not_scored", "message": "Encounter not scored yet"})
    return scoring.to_api(pred, model.base_rate)


@router.get("/{encounter_id}/explanations")
def explanations(encounter_id: int, db: Session = Depends(get_db),
                 _: User = Depends(require_role(*STAFF))):
    _encounter(db, encounter_id)
    pred = _latest(db, encounter_id)
    if not pred:
        raise HTTPException(404, {"code": "not_scored", "message": "Encounter not scored yet"})
    from app.ml.explain_path import LABEL, SCOPE_NOTE

    drivers = pred.drivers_json or []
    return {
        "prediction_id": pred.id, "explainer": pred.explainer,
        "label": LABEL if pred.explainer == "path" else "SHAP (TreeExplainer)",
        "scope_note": SCOPE_NOTE,
        "units": "Change in raw forest probability (before calibration)",
        "increases": [d for d in drivers if d["contribution"] > 0][:5],
        "decreases": [d for d in drivers if d["contribution"] < 0][:5],
        "all": drivers,
        "plain_language_summary": _summary(drivers),
    }


def _summary(drivers: list[dict]) -> str:
    up = [d["sentence"] for d in drivers if d["contribution"] > 0][:2]
    down = [d["sentence"] for d in drivers if d["contribution"] < 0][:1]
    parts = []
    if up:
        parts.append("The main factors raising the model's score: " + "; ".join(up) + ".")
    if down:
        parts.append("Lowering it: " + down[0] + ".")
    parts.append("This describes the model, not a medical cause.")
    return " ".join(parts)
