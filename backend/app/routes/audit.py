from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import AuditLog, Role, User
from app.security import require_role
from app.services import audit_chain

router = APIRouter(prefix="/api/audit-logs", tags=["audit"])


@router.get("")
def list_logs(page: int = Query(1, ge=1), page_size: int = Query(50, ge=1, le=200),
              db: Session = Depends(get_db), _: User = Depends(require_role(Role.ADMIN))):
    total = db.scalar(select(func.count(AuditLog.id)))
    rows = db.scalars(select(AuditLog).order_by(AuditLog.id.desc())
                      .offset((page - 1) * page_size).limit(page_size))
    return {
        "page": page, "page_size": page_size, "total": total,
        "items": [{"id": r.id, "at": r.at.isoformat(), "actor_id": r.actor_id,
                   "actor_role": r.actor_role, "action": r.action, "entity": r.entity,
                   "entity_id": r.entity_id, "data": r.data_json, "hash": r.hash}
                  for r in rows],
    }


@router.get("/verify")
def verify(db: Session = Depends(get_db),
           _: User = Depends(require_role(Role.ADMIN, Role.LEADER))):
    return audit_chain.verify(db)
