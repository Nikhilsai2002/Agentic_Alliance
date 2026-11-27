"""Seed departments and demo accounts (F01). Idempotent.

Run from backend/:  python -m app.seed
Passwords come from SEED_*_PASSWORD env vars. Only when DEMO_MODE=true and a variable is
unset does the documented demo default apply.
"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import SessionLocal
from app.models import Department, Role, User
from app.security import hash_password

DEMO_DEFAULT_PASSWORD = "CareGuard-Demo-2026"
DEPARTMENTS = {
    "Cardiology": "Heart failure, arrhythmia and other circulatory conditions",
    "Endocrinology": "Diabetes and metabolic conditions",
    "Pulmonology": "Respiratory conditions",
    "Neurology": "Nervous system conditions",
    "General Medicine": "All other admissions",
}

# Exactly one account per role. The administrator creates every other user
# (any role, any department) from Users and roles.
# Demo accounts keep a known password and do not need a first-login change. Real users are
# created by the admin with first/last name, get a generated username and an emailed
# temporary password (services/accounts.py).
# (email, username, first, last, role, department, senior, settings attribute for password)
DEMO_USERS = [
    ("admin@careguard.demo", "admin", "Admin", "", Role.ADMIN, None, False,
     "seed_admin_password"),
    ("frontdesk@careguard.demo", "frontdesk", "Front", "Desk", Role.FRONT_DESK, None, False,
     "seed_admin_password"),
    ("dr.rao@careguard.demo", "drrao", "Dr.", "Rao", Role.CLINICIAN, None, False,
     "seed_clinician_password"),
    ("coord.anita@careguard.demo", "coordanita", "Anita", "", Role.COORDINATOR, None, False,
     "seed_coordinator_password"),
    ("leader@careguard.demo", "leader", "Hospital", "Lead", Role.LEADER, None, False,
     "seed_leader_password"),
]


def _password(attr: str) -> str:
    s = get_settings()
    value = getattr(s, attr)
    if value:
        return value
    if s.demo_mode:
        return DEMO_DEFAULT_PASSWORD
    raise RuntimeError(f"{attr.upper()} must be set when DEMO_MODE is false")


def seed_reference(db: Session, with_departments: bool = True) -> dict:
    created = {"departments": 0, "users": 0}
    depts = {d.name: d for d in db.scalars(select(Department))}
    for name, desc in (DEPARTMENTS.items() if with_departments else []):
        if name not in depts:
            depts[name] = Department(name=name, description=desc)
            db.add(depts[name])
            created["departments"] += 1
        elif not depts[name].description:
            depts[name].description = desc
    db.flush()
    for email, username, first, last, role, dept, senior, attr in DEMO_USERS:
        if db.scalar(select(User).where(User.email == email)):
            continue
        db.add(User(
            email=email, username=username, first_name=first, last_name=last or None,
            full_name=f"{first} {last}".strip(), role=role, is_senior=senior,
            department_id=depts[dept].id if dept else None,
            password_hash=hash_password(_password(attr)),
        ))
        created["users"] += 1
    db.flush()
    return created


if __name__ == "__main__":
    with SessionLocal() as session:
        result = seed_reference(session)
        session.commit()
    print(result)
