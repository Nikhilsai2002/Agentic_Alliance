"""U35 Time Machine: move the app clock forward to test overdue work, SLAs and 30-day outcomes.

Admin only, DEMO_MODE only. The offset is stored in `sim_clock` so it survives restarts.
JWT sessions use real time, so moving the clock never signs anyone out.
"""
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.db import get_db
from app.models import Role, SimClock, User
from app.security import STAFF, require_role
from app.services import audit_chain

router = APIRouter(prefix="/api/demo", tags=["demo"])


def _require_demo():
    if not get_settings().demo_mode:
        raise HTTPException(403, {"code": "demo_only",
                                  "message": "The Time Machine is only available in demo mode"})


def _state() -> dict:
    off = clock.get_offset_seconds()
    return {"offset_seconds": off, "offset_hours": round(off / 3600, 2),
            "real_now": clock.real_now().isoformat(), "now": clock.now().isoformat(),
            "simulated": off != 0, "demo_mode": get_settings().demo_mode}


def save_offset(db: Session, user: User | None) -> None:
    row = db.scalar(select(SimClock).order_by(SimClock.id).limit(1))
    if row is None:
        row = SimClock()
        db.add(row)
    row.offset_seconds = clock.get_offset_seconds()
    row.updated_by = user.id if user else None
    row.updated_at = clock.real_now()


_restored = False


def load_offset(db: Session) -> None:
    """Called at startup so a server restart keeps the simulated time (once per process)."""
    global _restored
    if _restored:
        return
    _restored = True
    row = db.scalar(select(SimClock).order_by(SimClock.id).limit(1))
    if row and get_settings().demo_mode:
        clock.set_offset_seconds(row.offset_seconds)


@router.get("/clock")
def get_clock(_: User = Depends(require_role(*STAFF))):
    return _state()


class AdvanceIn(BaseModel):
    hours: float = Field(gt=0, le=24 * 90)


@router.post("/advance")
def advance(body: AdvanceIn, db: Session = Depends(get_db),
            user: User = Depends(require_role(Role.ADMIN))):
    _require_demo()
    clock.advance(body.hours * 3600)
    save_offset(db, user)
    audit_chain.record(db, user, "demo.clock_advance", "clock", None,
                       {"hours": body.hours, "offset_seconds": clock.get_offset_seconds()})
    db.commit()
    return _state()


@router.post("/clock/reset")
def reset(db: Session = Depends(get_db), user: User = Depends(require_role(Role.ADMIN))):
    _require_demo()
    clock.reset()
    save_offset(db, user)
    audit_chain.record(db, user, "demo.clock_reset", "clock", None, {})
    db.commit()
    return _state()
