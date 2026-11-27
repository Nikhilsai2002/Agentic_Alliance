"""U11 Decision Receipts: hash-chained audit log.

hash = SHA-256(prev_hash + canonical_json(event)). Verification detects edits and deletions
after the fact; it does not stop a database owner from rewriting the whole chain.
"""
from __future__ import annotations

import hashlib
import json

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app import clock
from app.models import AuditLog, User

GENESIS = "0" * 64
LIMITATION = ("Detects edits and deletions after the fact; it does not stop a database "
              "owner from rewriting the whole chain.")


def _canonical(event: dict) -> str:
    return json.dumps(event, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str)


def _event(row: AuditLog) -> dict:
    return {
        "at": row.at.isoformat(), "actor_id": row.actor_id, "actor_role": row.actor_role,
        "action": row.action, "entity": row.entity, "entity_id": row.entity_id,
        "data": row.data_json,
    }


def _digest(prev_hash: str, event: dict) -> str:
    return hashlib.sha256((prev_hash + _canonical(event)).encode()).hexdigest()


def record(db: Session, actor: User | None, action: str, entity: str,
           entity_id: str | int | None = None, data: dict | None = None) -> AuditLog:
    if db.get_bind().dialect.name == "postgresql":
        # Serialise chain appends across workers for the rest of this transaction.
        db.execute(text("SELECT pg_advisory_xact_lock(424242)"))
    last = db.scalar(select(AuditLog).order_by(AuditLog.id.desc()).limit(1))
    prev = last.hash if last else GENESIS
    row = AuditLog(
        at=clock.now(), actor_id=actor.id if actor else None,
        actor_role=actor.role.value if actor else "system",
        action=action, entity=entity, entity_id=str(entity_id) if entity_id is not None else None,
        data_json=data, prev_hash=prev, hash="",
    )
    row.hash = _digest(prev, _event(row))
    db.add(row)
    db.flush()
    return row


def verify(db: Session) -> dict:
    prev = GENESIS
    count = 0
    for row in db.scalars(select(AuditLog).order_by(AuditLog.id)):
        count += 1
        if row.prev_hash != prev or _digest(prev, _event(row)) != row.hash:
            return {"valid": False, "checked": count, "broken_at_id": row.id,
                    "limitation": LIMITATION}
        prev = row.hash
    return {"valid": True, "checked": count, "broken_at_id": None, "limitation": LIMITATION}
