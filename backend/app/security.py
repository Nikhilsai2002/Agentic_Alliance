"""F01: bcrypt password hashes, JWT in an httpOnly cookie, role-based access dependencies."""
from __future__ import annotations

import datetime as dt

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Request
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.db import get_db
from app.models import Role, User

COOKIE_NAME = "cg_session"
TOKEN_HOURS = 12
ALGORITHM = "HS256"


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt(rounds=12)).decode()


def verify_password(password: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode(), hashed.encode())
    except ValueError:
        return False


def create_token(user: User) -> str:
    # Token expiry uses real time (not the demo clock) so the Time Machine never logs people out.
    issued = clock.real_now()
    payload = {
        "sub": str(user.id), "role": user.role.value,
        "iat": int(issued.timestamp()),
        "exp": int((issued + dt.timedelta(hours=TOKEN_HOURS)).timestamp()),
    }
    return jwt.encode(payload, get_settings().jwt_secret, algorithm=ALGORITHM)


def _token_from_request(request: Request) -> str | None:
    token = request.cookies.get(COOKIE_NAME)
    if token:
        return token
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:]
    return None


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    token = _token_from_request(request)
    if not token:
        raise HTTPException(401, {"code": "not_authenticated", "message": "Login required"})
    try:
        payload = jwt.decode(token, get_settings().jwt_secret, algorithms=[ALGORITHM])
    except jwt.PyJWTError:
        raise HTTPException(
            401, {"code": "invalid_session", "message": "Session expired"}) from None
    user = db.get(User, int(payload["sub"]))
    if not user or not user.is_active:
        raise HTTPException(401, {"code": "invalid_session", "message": "Session expired"})
    # A temporary password only lets the user set a permanent one.
    if user.must_change_password and request.url.path not in PASSWORD_CHANGE_ALLOWED:
        raise HTTPException(403, {"code": "password_change_required",
                                  "message": "Set a new password to continue"})
    return user


PASSWORD_CHANGE_ALLOWED = {"/api/auth/me", "/api/auth/change-password", "/api/auth/logout"}


def require_role(*roles: Role):
    """Dependency factory. 403 responses never reveal record contents."""
    allowed = set(roles)

    def _dep(user: User = Depends(current_user)) -> User:
        if user.role not in allowed:
            raise HTTPException(
                403, {"code": "forbidden", "message": "Not permitted for your role"})
        return user

    return _dep


STAFF = (Role.ADMIN, Role.CLINICIAN, Role.COORDINATOR, Role.LEADER)
