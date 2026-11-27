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

# (email, full name, role, department, senior, settings attribute for password)
DEMO_USERS = [
    ("admin@careguard.demo", "Admin (demo)", Role.ADMIN, None, False, "seed_admin_password"),
    ("dr.rao@careguard.demo", "Dr. Rao (demo clinician)", Role.CLINICIAN, None, False,
     "seed_clinician_password"),
    ("dr.iyer@careguard.demo", "Dr. Iyer (demo senior clinician)", Role.CLINICIAN, None, True,
     "seed_clinician_password"),
    ("coord.anita@careguard.demo", "Anita (demo coordinator)", Role.COORDINATOR, None, False,
     "seed_coordinator_password"),
    ("leader@careguard.demo", "Hospital lead (demo)", Role.LEADER, None, False,
     "seed_leader_password"),
    # Department-scoped staff (see only their department)
    ("dr.ravi@careguard.demo", "Dr. Ravi (Cardiology)", Role.CLINICIAN, "Cardiology", False,
     "seed_clinician_password"),
    ("dr.priya@careguard.demo", "Dr. Priya (Neurology)", Role.CLINICIAN, "Neurology", False,
     "seed_clinician_password"),
    ("suresh@careguard.demo", "Suresh (Cardiology coordinator)", Role.COORDINATOR, "Cardiology",
     False, "seed_coordinator_password"),
    ("karthik@careguard.demo", "Karthik (General Medicine coordinator)", Role.COORDINATOR,
     "General Medicine", False, "seed_coordinator_password"),
]


def _password(attr: str) -> str:
    s = get_settings()
    value = getattr(s, attr)
    if value:
        return value
    if s.demo_mode:
        return DEMO_DEFAULT_PASSWORD
    raise RuntimeError(f"{attr.upper()} must be set when DEMO_MODE is false")


def seed_reference(db: Session) -> dict:
    created = {"departments": 0, "users": 0}
    depts = {d.name: d for d in db.scalars(select(Department))}
    for name, desc in DEPARTMENTS.items():
        if name not in depts:
            depts[name] = Department(name=name, description=desc)
            db.add(depts[name])
            created["departments"] += 1
        elif not depts[name].description:
            depts[name].description = desc
    db.flush()
    for email, name, role, dept, senior, attr in DEMO_USERS:
        if db.scalar(select(User).where(User.email == email)):
            continue
        db.add(User(
            email=email, full_name=name, role=role, is_senior=senior,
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
