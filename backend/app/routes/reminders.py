"""Care coordinator → WhatsApp follow-up reminders (preview, then send)."""
from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_db
from app.models import Role, User
from app.security import require_role
from app.services import channels, reminders

router = APIRouter(prefix="/api/reminders", tags=["reminders"])
COORD = require_role(Role.COORDINATOR)


@router.get("/preview")
def preview(band: str | None = Query(None, pattern="^(HIGH|MEDIUM|LOW)$"),
            db: Session = Depends(get_db), user: User = Depends(COORD)):
    batch = reminders.build(db, user, band)
    s = get_settings()
    ready, problem = True, None
    try:
        channels.check_ready()
    except channels.ChannelNotReady as exc:
        ready, problem = False, str(exc)
    return {"channel": channels.mode(), "channel_label": channels.LABELS[channels.mode()],
            "channel_ready": ready, "channel_problem": problem,
            "scope": user.department.name if user.department_id else "All departments",
            "eligible": [reminders.candidate_out(c) for c in batch.eligible],
            "skipped": [reminders.candidate_out(c) for c in batch.skipped],
            "limits": {"batch_max": s.reminder_batch_max, "daily_max": s.reminder_daily_max}}


class SendIn(BaseModel):
    encounter_ids: list[int] = Field(min_length=1, max_length=200)


@router.post("/send")
def send(body: SendIn, db: Session = Depends(get_db), user: User = Depends(COORD)):
    return reminders.send(db, user, body.encounter_ids, via="dashboard")
