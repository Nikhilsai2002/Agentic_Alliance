"""PRD auth endpoints: POST /api/auth/login, GET /api/auth/me, POST /api/auth/logout."""
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.db import get_db
from app.models import User
from app.security import COOKIE_NAME, TOKEN_HOURS, create_token, current_user, verify_password
from app.services import audit_chain

router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginIn(BaseModel):
    email: str
    password: str


def user_out(u: User) -> dict:
    return {
        "id": u.id, "email": u.email, "full_name": u.full_name, "role": u.role.value,
        "department_id": u.department_id,
        "department_name": u.department.name if u.department else None,
        "is_senior": u.is_senior,
        "tour_completed": u.tour_completed_at is not None,
    }


@router.post("/login")
def login(body: LoginIn, response: Response, db: Session = Depends(get_db)):
    user = db.scalar(select(User).where(User.email == body.email.strip().lower()))
    if not user or not user.is_active or not verify_password(body.password, user.password_hash):
        raise HTTPException(401, {"code": "invalid_credentials",
                                  "message": "Email or password is incorrect"})
    token = create_token(user)
    response.set_cookie(
        COOKIE_NAME, token, httponly=True, secure=get_settings().cookie_secure,
        samesite="lax", max_age=TOKEN_HOURS * 3600, path="/",
    )
    audit_chain.record(db, user, "auth.login", "user", user.id)
    db.commit()
    return {"user": user_out(user)}


@router.get("/me")
def me(user: User = Depends(current_user)):
    return {"user": user_out(user)}


class TourIn(BaseModel):
    completed: bool = True


@router.post("/tour")
def tour(body: TourIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Mark the first-login guide finished/skipped (or reset it so it shows again)."""
    u = db.get(User, user.id)
    u.tour_completed_at = clock.real_now() if body.completed else None
    db.commit()
    return {"user": user_out(u)}


@router.post("/logout")
def logout(response: Response):
    response.delete_cookie(COOKIE_NAME, path="/")
    return {"ok": True}
