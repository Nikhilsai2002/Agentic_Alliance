"""Staff assistant (floating chatbot) API. Available only to roles ticked for "Staff
assistant (chatbot)" in Admin → AI Governance (and only while it is on); what it can read is
limited by role and department (services/assistant_tools.py)."""
from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import Role, User
from app.security import require_role
from app.services import ai_governance, assistant

router = APIRouter(prefix="/api/assistant", tags=["assistant"])
_STAFF = require_role(Role.ADMIN, Role.CLINICIAN, Role.COORDINATOR, Role.FRONT_DESK,
                      Role.LEADER)


def ANY_STAFF(db: Session = Depends(get_db), user: User = Depends(_STAFF)) -> User:
    ai_governance.require(db, assistant.FEATURE, user)
    return user


class ChatIn(BaseModel):
    # Generous transport limit; the guard enforces the 1,000-character rule with a reply
    message: str = Field(min_length=1, max_length=4000)
    conversation_id: str | None = Field(None, max_length=36)


@router.get("/status")
def status(db: Session = Depends(get_db), user: User = Depends(ANY_STAFF)):
    return assistant.status(db, user)


@router.post("/chat")
def chat(body: ChatIn, db: Session = Depends(get_db), user: User = Depends(ANY_STAFF)):
    return assistant.chat(db, user, body.message, body.conversation_id)


class ActionIn(BaseModel):
    decision: str = Field(pattern="^(confirm|cancel)$")


@router.post("/actions/{message_id}")
def resolve_action(message_id: int, body: ActionIn, db: Session = Depends(get_db),
                   user: User = Depends(ANY_STAFF)):
    """Human-in-the-loop: a prepared action runs only when its owner confirms it."""
    return assistant.resolve_action(db, user, message_id, body.decision)


@router.get("/history")
def history(conversation_id: str = Query(min_length=36, max_length=36),
            db: Session = Depends(get_db), user: User = Depends(ANY_STAFF)):
    return {"conversation_id": conversation_id,
            "messages": assistant.history(db, user, conversation_id)}
