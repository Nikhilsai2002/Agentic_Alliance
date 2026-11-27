"""Clear all data except the four role accounts (Admin, Clinician, Care coordinator, Leadership).

Removes patients, encounters, predictions, plans, activities, follow-ups, escalations,
outcomes, departments, extra users, audit history, email log, settings and the simulated
clock. The four accounts are restored to a clean first-login state: demo password,
'All departments', active, no forced password change, guided tour not yet seen.

Run from backend/:  python -m app.reset_data --yes
Refuses to run unless DEMO_MODE=true.
"""
from __future__ import annotations

import argparse

from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app import clock
from app.config import get_settings
from app.db import Base, SessionLocal, engine
from app.models import User
from app.security import hash_password
from app.seed import DEMO_USERS, _password, seed_reference

KEEP_TABLES = {"users", "alembic_version"}


def reset_to_roles(db: Session) -> dict:
    if not get_settings().demo_mode:
        raise RuntimeError("Refusing to reset: DEMO_MODE must be true")
    keep_emails = {u[0] for u in DEMO_USERS}

    # Users reference departments; detach before deleting departments.
    db.execute(update(User).values(department_id=None))
    counts: dict[str, int] = {}
    for table in reversed(Base.metadata.sorted_tables):  # children first
        if table.name in KEEP_TABLES:
            continue
        counts[table.name] = db.execute(delete(table)).rowcount or 0
    removed_users = db.execute(delete(User).where(User.email.not_in(keep_emails))).rowcount or 0
    db.flush()

    seed_reference(db, with_departments=False)  # recreate any missing role account
    for email, username, first, last, role, _dept, senior, attr in DEMO_USERS:
        u = db.scalar(select(User).where(User.email == email))
        u.username, u.first_name, u.last_name = username, first, last or None
        u.full_name = f"{first} {last}".strip()
        u.role, u.is_senior, u.department_id, u.is_active = role, senior, None, True
        u.password_hash = hash_password(_password(attr))
        u.must_change_password = False
        u.temp_password_expires_at = None
        u.tour_completed_at = None  # the guide shows again on first sign-in
    clock.reset()
    db.commit()
    return {"tables_cleared": {k: v for k, v in counts.items() if v},
            "extra_users_removed": removed_users,
            "accounts_kept": sorted(u[1] for u in DEMO_USERS),
            "database": engine.url.render_as_string(hide_password=True).split("@")[-1]}


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--yes", action="store_true", help="confirm: delete all data")
    args = ap.parse_args()
    if not args.yes:
        raise SystemExit("Add --yes to confirm. This deletes all data except the 4 role accounts.")
    with SessionLocal() as session:
        print(reset_to_roles(session))
