"""Auth: login (username or email), me, logout, forced password change, tour flag."""
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.db import get_db
from app.models import User
from app.security import COOKIE_NAME, TOKEN_HOURS, create_token, current_user, verify_password
from app.services import accounts, audit_chain

router = APIRouter(prefix="/api/auth", tags=["auth"])


class LoginIn(BaseModel):
    """`username` may be a username or an email; `email` is accepted for older clients."""

    username: str | None = None
    email: str | None = None
    password: str


def user_out(u: User) -> dict:
    return {
        "id": u.id, "email": u.email, "username": u.username, "full_name": u.full_name,
        "first_name": u.first_name, "last_name": u.last_name, "role": u.role.value,
        "department_id": u.department_id,
        "department_name": u.department.name if u.department else None,
        "is_senior": u.is_senior,
        "must_change_password": u.must_change_password,
        "tour_completed": u.tour_completed_at is not None,
    }


def _find(db: Session, identifier: str) -> User | None:
    ident = identifier.strip().lower()
    col = User.email if "@" in ident else User.username
    return db.scalar(select(User).where(func.lower(col) == ident))


@router.post("/login")
def login(body: LoginIn, response: Response, db: Session = Depends(get_db)):
    ident = (body.username or body.email or "").strip()
    user = _find(db, ident) if ident else None
    if not user or not user.is_active or not verify_password(body.password, user.password_hash):
        raise HTTPException(401, {"code": "invalid_credentials",
                                  "message": "Username or password is incorrect"})
    if accounts.temp_password_expired(user):
        raise HTTPException(401, {"code": "temporary_password_expired",
                                  "message": "Your temporary password has expired. Ask your "
                                             "administrator to resend your sign-in details."})
    token = create_token(user)
    response.set_cookie(
        COOKIE_NAME, token, httponly=True, secure=get_settings().cookie_secure,
        samesite="lax", max_age=TOKEN_HOURS * 3600, path="/",
    )
    audit_chain.record(db, user, "auth.login", "user", user.id,
                       {"temporary_password": user.must_change_password})
    db.commit()
    return {"user": user_out(user)}


@router.get("/me")
def me(user: User = Depends(current_user)):
    return {"user": user_out(user)}


class ChangePasswordIn(BaseModel):
    current_password: str
    new_password: str = Field(max_length=128)


@router.post("/change-password")
def change_password(body: ChangePasswordIn, db: Session = Depends(get_db),
                    user: User = Depends(current_user)):
    u = db.get(User, user.id)
    was_temporary = u.must_change_password
    problems = accounts.change_password(db, u, body.current_password, body.new_password)
    if problems:
        code = "wrong_password" if problems[0].startswith("current") else "weak_password"
        raise HTTPException(400 if code == "wrong_password" else 422, {
            "code": code, "message": "New password: " + "; ".join(problems)
            if code == "weak_password" else "Current password is incorrect"})
    audit_chain.record(db, u, "user.password_changed", "user", u.id,
                       {"from_temporary": was_temporary})
    db.commit()
    return {"user": user_out(u)}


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
