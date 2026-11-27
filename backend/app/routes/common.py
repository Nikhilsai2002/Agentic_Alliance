from fastapi import HTTPException
from sqlalchemy.orm import Session

from app.models import Encounter, User
from app.services import scoping


def get_encounter(db: Session, encounter_id: int, user: User) -> Encounter:
    enc = db.get(Encounter, encounter_id)
    # Out-of-scope records look exactly like missing ones: no contents are revealed.
    if not enc or not scoping.can_see(user, enc):
        raise HTTPException(404, {"code": "not_found", "message": "Encounter not found"})
    return enc


def paginate(page: int, page_size: int, total: int, items: list) -> dict:
    return {"page": page, "page_size": page_size, "total": total, "items": items}
