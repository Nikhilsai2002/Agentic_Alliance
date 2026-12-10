"""CareBot multi-agent system: an orchestrator plus Outreach, Worklist and Escalation agents.

Entry points used by services/assistant.py:
- enabled(db, user): Claude or Groq is configured, agents are on, and AI Governance allows the
  assistant for this user. Otherwise CareBot keeps working on keyword rules.
- run(...): one request through the orchestrator -> AgentRun (answer + prepared actions).
- execute(db, user, action): perform a confirmed action (re-validated on the server).
"""
from sqlalchemy.orm import Session

from app.config import get_settings
from app.models import User
from app.services import ai_governance as gov
from app.services.agents.actions import execute
from app.services.agents.core import AgentUnavailable, available, model_label
from app.services.agents.orchestrator import AgentRun, run, specialists_for

__all__ = ["AgentRun", "AgentUnavailable", "enabled", "execute", "model_label", "run",
           "specialists_for"]


def enabled(db: Session, user: User) -> bool:
    return bool(get_settings().agents_enabled and available()
                and gov.allowed(db, "assistant", user))
