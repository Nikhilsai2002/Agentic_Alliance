"""AI Governance: one admin-managed place that switches every AI feature on/off and
decides which roles may use it. Enforced on the server for every AI call.

The ML risk model (score + explanation) is the core clinical tool and is always on; its
thresholds are governed separately (bands). Generative AI features are optional.
"""
from __future__ import annotations

from fastapi import HTTPException
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.models import AppSetting, Role, User

KEY = "ai_governance"

FEATURES = {
    "plan_drafting": {
        "label": "AI care-plan drafting",
        "description": "During Evaluate for discharge, the AI explains each planned action and "
                       "may add up to two actions from the approved catalogue, each citing a "
                       "hospital guideline. The doctor approves or edits.",
        "default_roles": ["clinician"]},
    "discharge_guide": {
        "label": "Discharge guide drafting",
        "description": "The AI drafts the plain-language discharge guide for the doctor to edit "
                       "and approve. Off: a fixed template is used.",
        "default_roles": ["clinician"]},
    "report_summary": {
        "label": "Uploaded report summaries",
        "description": "The AI summarises an uploaded lab report or clinical note into short "
                       "findings, shown in the report viewer to every role ticked here, and "
                       "in the doctor's discharge review. Off: staff read the extracted text "
                       "and the original only.",
        "default_roles": ["clinician"]},
    "guideline_grounding": {
        "label": "Guideline grounding (knowledge base)",
        "description": "Relevant passages from the hospital guideline library are retrieved and "
                       "given to the AI, and shown to the doctor as citations.",
        "default_roles": ["clinician"]},
    "translation": {
        "label": "Discharge guide translation",
        "description": "Translation of the approved guide into regional languages.",
        "default_roles": ["coordinator", "clinician"]},
    "code_lookup": {
        "label": "ICD-9 code finder (AI suggestions)",
        "description": "When a typed disease is not found in the ICD-9 dictionary, the AI "
                       "suggests likely codes. Only codes that exist in the dictionary are "
                       "shown; staff confirm before use. The dictionary search itself is "
                       "always available.",
        "default_roles": ["front_desk", "clinician"]},
    "assistant": {
        "label": "Staff assistant (chatbot)",
        "description": "The AI understands questions in the floating assistant and writes the "
                       "answer from read-only, role-scoped data. Names and MRNs are replaced by "
                       "tokens before anything is sent. Off, or for roles not ticked: the "
                       "assistant still answers with fixed rules and templates (no AI).",
        "default_roles": ["front_desk", "clinician", "coordinator", "admin", "leader"]},
}
ROLE_CHOICES = [Role.FRONT_DESK.value, Role.CLINICIAN.value, Role.COORDINATOR.value,
                Role.ADMIN.value, Role.LEADER.value]
MODELS = ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"]


def defaults() -> dict:
    return {
        "enabled": True,
        "model": get_settings().llm_model,
        "features": {k: {"enabled": True, "roles": list(v["default_roles"])}
                     for k, v in FEATURES.items()},
        "send_identifiers": False,  # names/MRNs/phones are never sent; fixed, shown for audit
    }


def get(db: Session) -> dict:
    cfg = defaults()
    row = db.get(AppSetting, KEY)
    if row:
        saved = row.value_json or {}
        cfg["enabled"] = bool(saved.get("enabled", cfg["enabled"]))
        if saved.get("model") in MODELS:
            cfg["model"] = saved["model"]
        for k, v in (saved.get("features") or {}).items():
            if k in cfg["features"]:
                cfg["features"][k] = {"enabled": bool(v.get("enabled", True)),
                                      "roles": [r for r in v.get("roles", []) if r in ROLE_CHOICES]}
    return cfg


def save(db: Session, cfg: dict, user: User) -> dict:
    row = db.get(AppSetting, KEY)
    if row is None:
        row = AppSetting(key=KEY, value_json={})
        db.add(row)
    row.value_json, row.updated_by, row.updated_at = cfg, user.id, clock.now()
    db.flush()
    return get(db)


def provider_ready() -> bool:
    """Groq (primary) or Claude (fallback) is configured."""
    from app.services import llm  # local import: llm imports settings only
    return llm.enabled()


def permitted(db: Session, feature: str, user: User | None) -> bool:
    """Admin → AI Governance decision alone: the feature is on and the role is ticked.

    This decides whether the feature exists for the user at all (UI shown, API allowed),
    whether or not an AI provider is configured.
    """
    cfg = get(db)
    f = cfg["features"].get(feature)
    if not (cfg["enabled"] and f and f["enabled"]):
        return False
    return user is None or user.role.value in f["roles"]


def allowed(db: Session, feature: str, user: User | None) -> bool:
    """Permitted AND a provider is configured: the AI itself may be called. When permitted
    but no provider is ready, features fall back to fixed rules and templates."""
    return provider_ready() and permitted(db, feature, user)


def require(db: Session, feature: str, user: User) -> None:
    if not permitted(db, feature, user):
        raise HTTPException(403, {"code": "ai_feature_disabled",
                                  "message": f"{FEATURES[feature]['label']} is turned off or not "
                                             "allowed for your role (Admin → AI Governance)"})


def model(db: Session) -> str:
    return get(db)["model"]


def for_user(db: Session, user: User) -> dict:
    """What the current user may use (drives which AI features the UI shows)."""
    return {k: permitted(db, k, user) for k in FEATURES}
