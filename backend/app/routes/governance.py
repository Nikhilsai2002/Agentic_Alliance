"""Admin → AI Governance: one place to manage every AI feature and who may use it."""
import time

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import AuditLog, GuidelineDoc, Role, User
from app.security import require_role
from app.services import ai_governance as gov
from app.services import audit_chain, bands, llm, present

router = APIRouter(tags=["ai governance"])
ADMIN = require_role(Role.ADMIN)
AI_ACTIONS = ["encounter.evaluate", "plan.translate", "ai.code_lookup", "assistant.chat",
              "settings.ai_governance.update",
              "settings.bands.update", "guideline.upload", "guideline.update", "guideline.delete"]


def _view(db: Session) -> dict:
    s = get_settings()
    cfg = gov.get(db)
    key = s.llm_api_key
    return {
        **cfg,
        "provider": {"name": s.llm_provider or "not configured", "configured": gov.provider_ready(),
                     "key_hint": f"…{key[-4:]}" if key else None, "base_url": s.llm_base_url,
                     "fallback": {"name": "claude", "model": s.claude_model,
                                  "configured": llm.claude_enabled()}},
        "models": gov.MODELS,
        "catalogue": [{"key": k, **v} for k, v in gov.FEATURES.items()],
        "role_choices": gov.ROLE_CHOICES,
        "risk_model": {"always_on": True, "bands": bands.current(db),
                       "note": "The ML risk score and its explanation always run when a doctor "
                               "evaluates; thresholds are set here."},
        "knowledge_base": {
            "documents": db.scalar(select(func.count(GuidelineDoc.id))),
            "active": db.scalar(select(func.count(GuidelineDoc.id))
                                .where(GuidelineDoc.is_active.is_(True)))},
        "safeguards": [
            "AI never sets risk, triage, readiness or discharge; doctors decide.",
            "AI-drafted plans and guides must be reviewed and approved by a doctor.",
            "Only de-identified clinical fields are sent (no names, MRNs or phone numbers).",
            "Medicine doses in AI output are rejected automatically.",
            "If the AI is off or fails, fixed rules and templates are used instead.",
        ],
    }


@router.get("/api/admin/ai-governance")
def get_governance(db: Session = Depends(get_db), _: User = Depends(ADMIN)):
    return _view(db)


class FeatureIn(BaseModel):
    enabled: bool
    roles: list[str] = []


class GovernanceIn(BaseModel):
    enabled: bool
    model: str
    features: dict[str, FeatureIn]


@router.put("/api/admin/ai-governance")
def put_governance(body: GovernanceIn, db: Session = Depends(get_db), user: User = Depends(ADMIN)):
    before = gov.get(db)
    cfg = {"enabled": body.enabled,
           "model": body.model if body.model in gov.MODELS else before["model"],
           "features": {k: {"enabled": v.enabled,
                            "roles": [r for r in v.roles if r in gov.ROLE_CHOICES]}
                        for k, v in body.features.items() if k in gov.FEATURES}}
    after = gov.save(db, cfg, user)
    audit_chain.record(db, user, "settings.ai_governance.update", "app_setting", gov.KEY,
                       {"before": before, "after": after})
    db.commit()
    return _view(db)


@router.post("/api/admin/ai-governance/test")
def test_connection(db: Session = Depends(get_db), _: User = Depends(ADMIN)):
    """Send a harmless prompt to check the provider and selected model respond."""
    started = time.perf_counter()
    try:
        out = llm.chat_json("Reply with JSON only.", 'Return {"ok": true}', max_tokens=200,
                            model=gov.model(db))
        ok = bool(out.get("ok"))
        return {"ok": ok, "model": gov.model(db),
                "latency_ms": round((time.perf_counter() - started) * 1000)}
    except llm.LLMUnavailable as exc:
        return {"ok": False, "model": gov.model(db), "error": str(exc),
                "latency_ms": round((time.perf_counter() - started) * 1000)}


@router.get("/api/ai/features")
def my_features(db: Session = Depends(get_db),
                user: User = Depends(require_role(Role.ADMIN, Role.CLINICIAN, Role.COORDINATOR,
                                                  Role.FRONT_DESK, Role.LEADER))):
    ready = gov.provider_ready()
    return {"features": gov.for_user(db, user), "ai_available": ready,
            "model": gov.model(db) if ready else None}


@router.get("/api/admin/ai-activity")
def ai_activity(page: int = Query(1, ge=1), page_size: int = Query(50, ge=1, le=200),
                db: Session = Depends(get_db), _: User = Depends(ADMIN)):
    q = select(AuditLog).where(AuditLog.action.in_(AI_ACTIONS))
    total = db.scalar(select(func.count()).select_from(q.subquery()))
    rows = db.scalars(q.order_by(AuditLog.id.desc()).offset((page - 1) * page_size)
                      .limit(page_size))
    evals = list(db.scalars(select(AuditLog).where(AuditLog.action == "encounter.evaluate")))
    ai_evals = [e for e in evals if (e.data_json or {}).get("ai_used")]
    failed = [e for e in evals if (e.data_json or {}).get("ai_error")]
    return {
        "summary": {"evaluations": len(evals), "with_ai": len(ai_evals),
                    "ai_failures_fell_back": len(failed),
                    "translations": db.scalar(select(func.count(AuditLog.id))
                                              .where(AuditLog.action == "plan.translate"))},
        "page": page, "page_size": page_size, "total": total,
        "items": [{"id": r.id, "at": present.iso(r.at), "user": present.user_name(db, r.actor_id),
                   "action": r.action, "entity": r.entity, "entity_id": r.entity_id,
                   "details": r.data_json} for r in rows],
    }
