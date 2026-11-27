"""GET /api/health: version, model, DB, memory, queue depth, last tick, clock offset (§9.5)."""
import json
import os

import psutil
from fastapi import APIRouter
from sqlalchemy import text

from app import __version__, clock
from app.config import get_settings
from app.db import engine
from app.ml.paths import METADATA_PATH
from app.state import runtime

router = APIRouter()


def _rss_mb() -> float:
    return round(psutil.Process(os.getpid()).memory_info().rss / (1024 * 1024), 1)


def _model_version() -> str | None:
    if METADATA_PATH.exists():
        try:
            return json.loads(METADATA_PATH.read_text(encoding="utf-8")).get("model_version")
        except (OSError, ValueError):
            return None
    return None


@router.get("/api/health")
def health():
    db_status = "ok"
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
    except Exception:  # noqa: BLE001 - health must never raise
        db_status = "unavailable"

    s = get_settings()
    return {
        "status": "ok" if db_status == "ok" else "degraded",
        "version": __version__,
        "model_version": _model_version(),
        "explainer": s.explainer,
        "channel_mode": s.channel_mode,
        # "email": sign-in details are emailed (localhost); "manual": admin hands them over
        "email_delivery": "manual" if s.email_mode.lower() == "manual" else "email",
        "demo_mode": s.demo_mode,
        "database": {"status": db_status, "dialect": engine.dialect.name},
        "memory_rss_mb": _rss_mb(),
        "memory_rss_mb_after_model_load": runtime.rss_after_model_load_mb,
        "queue_depth": runtime.queue_depth,
        "last_tick_at": runtime.last_tick_at.isoformat() if runtime.last_tick_at else None,
        "clock_offset_seconds": clock.get_offset_seconds(),
        "now": clock.now().isoformat(),
    }
