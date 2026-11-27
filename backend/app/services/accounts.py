"""Account lifecycle: usernames, temporary passwords, credential emails, password changes."""
from __future__ import annotations

import datetime as dt
import html
import re
import secrets
import string
import unicodedata
from pathlib import Path
from string import Template

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.models import EmailLog, Role, User
from app.security import hash_password, verify_password
from app.services import mailer

ROLE_LABEL = {Role.ADMIN: "Admin", Role.FRONT_DESK: "Front Desk", Role.CLINICIAN: "Doctor",
              Role.COORDINATOR: "Care coordinator", Role.LEADER: "Leadership"}
_HTML_TEMPLATE = Template(
    (Path(__file__).resolve().parent.parent / "templates" / "credentials_email.html")
    .read_text(encoding="utf-8"))


# ------------------------------------------------------------------ usernames
def _slug(s: str) -> str:
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]", "", s.lower())


def base_username(first_name: str, last_name: str) -> str:
    """first name + first letter of last name: Nikhil Sai -> nikhils."""
    base = (_slug(first_name) + _slug(last_name)[:1])[:30]
    return base or "user"


def unique_username(db: Session, first_name: str, last_name: str) -> str:
    """nikhils, then nikhils2, nikhils3, ... if taken."""
    base = base_username(first_name, last_name)
    taken = {u.lower() for u in db.scalars(
        select(User.username).where(func.lower(User.username).like(f"{base}%")))}
    if base not in taken:
        return base
    n = 2
    while f"{base}{n}" in taken:
        n += 1
    return f"{base}{n}"


# ------------------------------------------------------------------ passwords
_AMBIGUOUS = set("Il1O0o")
_UPPER = [c for c in string.ascii_uppercase if c not in _AMBIGUOUS]
_LOWER = [c for c in string.ascii_lowercase if c not in _AMBIGUOUS]
_DIGIT = [c for c in string.digits if c not in _AMBIGUOUS]
_SYMBOL = list("@#$%&*?")


def temporary_password(length: int = 12) -> str:
    """Random, easy to type (no look-alike characters), always mixed character types."""
    pools = [_UPPER, _LOWER, _DIGIT, _SYMBOL]
    chars = [secrets.choice(p) for p in pools]
    everything = _UPPER + _LOWER + _DIGIT
    chars += [secrets.choice(everything) for _ in range(length - len(chars))]
    secrets.SystemRandom().shuffle(chars)
    return "".join(chars)


def password_problems(new: str, user: User) -> list[str]:
    problems = []
    if len(new) < 10:
        problems.append("at least 10 characters")
    if not re.search(r"[A-Za-z]", new) or not re.search(r"\d", new):
        problems.append("at least one letter and one number")
    if user.username and user.username.lower() in new.lower():
        problems.append("must not contain your username")
    if new.lower() == (user.email or "").lower():
        problems.append("must not be your email address")
    return problems


# ------------------------------------------------------------------ credential emails
def _credentials_email(user: User, temp: str, expires: dt.datetime, resent: bool) -> tuple:
    s = get_settings()
    login_url = s.app_base_url.rstrip("/") + "/"
    hours = s.temp_password_hours
    first = user.first_name or user.full_name
    role = ROLE_LABEL[user.role]
    dept = user.department.name if user.department else "All departments"
    subject = ("Your CareGuard AI sign-in details have been reset" if resent
               else "Your CareGuard AI account has been created")
    intro = ("An administrator has issued you a new temporary password." if resent
             else "An administrator has created a CareGuard AI account for you.")
    text = (
        f"Hello {first},\n\n{intro}\n\n"
        f"Username: {user.username}\n"
        f"Temporary password: {temp}\n"
        f"Role: {role}\nDepartment: {dept}\n\n"
        f"Sign in at {login_url}\n"
        f"The temporary password expires in {hours} hours. When you sign in you will be asked "
        "to choose your own password, which you will use from then on.\n\n"
        "If you were not expecting this email, contact your hospital administrator.\n\n"
        "CareGuard AI — decision support prototype. Do not reply to this email."
    )
    e = html.escape
    html_body = _HTML_TEMPLATE.substitute(
        first=e(first), intro=e(intro), username=e(user.username), temp=e(temp), role=e(role),
        dept=e(dept), login_url=e(login_url), hours=hours)
    return subject, text, html_body


def email_delivery() -> str:
    """'email' when sign-in details are emailed, else 'manual' (admin hands them over)."""
    return "manual" if get_settings().email_mode.lower() == "manual" else "email"


def issue_credentials(db: Session, user: User, resent: bool = False,
                      temp: str | None = None) -> dict:
    """Give the user a temporary password and deliver it.

    Email mode: the password is emailed and NOT returned (the admin never sees it),
    unless delivery fails. Manual mode: nothing is sent; the password (typed by the
    admin, or generated) is returned once so the admin can hand it over.
    """
    s = get_settings()
    temp = temp or temporary_password()
    expires = clock.real_now() + dt.timedelta(hours=s.temp_password_hours)
    user.password_hash = hash_password(temp)
    user.must_change_password = True
    user.temp_password_expires_at = expires
    db.flush()
    if email_delivery() == "manual":
        return {"delivery": "manual", "email_status": "MANUAL", "email_error": None,
                "temporary_password": temp,
                "temporary_password_expires_at": expires.isoformat()}
    subject, text, html_body = _credentials_email(user, temp, expires, resent)
    result = mailer.send(user.email, subject, text, html_body)
    db.add(EmailLog(user_id=user.id, to_addr=user.email, subject=subject,
                    kind="credentials_resent" if resent else "account_created",
                    status=result.status, error=result.error))
    return {
        "delivery": "email",
        "email_status": result.status,
        "email_error": result.error,
        "temporary_password": None if result.ok and result.status == "SENT" else temp,
        "temporary_password_expires_at": expires.isoformat(),
    }


def temp_password_problems(temp: str, username: str) -> list[str]:
    """Rules for a temporary password typed by the admin (manual mode)."""
    problems = []
    if len(temp) < 10:
        problems.append("at least 10 characters")
    if not re.search(r"[A-Za-z]", temp) or not re.search(r"\d", temp):
        problems.append("at least one letter and one number")
    if username and username.lower() in temp.lower():
        problems.append("must not contain the username")
    return problems


def temp_password_expired(user: User) -> bool:
    return bool(user.must_change_password and user.temp_password_expires_at
                and user.temp_password_expires_at < clock.real_now())


def change_password(db: Session, user: User, current: str, new: str) -> list[str]:
    """Returns a list of problems; empty means the password was changed."""
    if not verify_password(current, user.password_hash):
        return ["current password is incorrect"]
    if new == current:
        return ["must be different from the current (temporary) password"]
    problems = password_problems(new, user)
    if problems:
        return problems
    user.password_hash = hash_password(new)
    user.must_change_password = False
    user.temp_password_expires_at = None
    user.password_changed_at = clock.real_now()
    return []
