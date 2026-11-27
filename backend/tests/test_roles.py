"""Exactly four roles; the seed creates one account per role; only Admin creates users."""
from sqlalchemy import select

from app.models import Role, User
from app.seed import DEMO_USERS


def test_exactly_four_roles_and_one_seed_account_each():
    assert {r.value for r in Role} == {"admin", "clinician", "coordinator", "leader"}
    seeded_roles = [u[4] for u in DEMO_USERS]
    assert sorted(r.value for r in seeded_roles) == ["admin", "clinician", "coordinator", "leader"]


def test_admin_can_create_every_role_and_others_cannot(login, db):
    admin = login("admin")
    for role in ("admin", "clinician", "coordinator", "leader"):
        r = admin.post("/api/users", json={
            "email": f"new.{role}@careguard.demo", "first_name": "New", "last_name": role,
            "role": role})
        assert r.status_code == 201, r.text
        assert r.json()["role"] == role
    bad_role = admin.post("/api/users", json={
        "email": "x@careguard.demo", "first_name": "X", "last_name": "Y", "role": "nurse"})
    assert bad_role.status_code == 422
    for role in ("clinician", "coordinator", "leader"):
        assert login(role).post("/api/users", json={
            "email": f"blocked.{role}@careguard.demo", "first_name": "Blocked", "last_name": "B",
            "role": "admin"}).status_code == 403
    assert db.scalar(select(User).where(User.email == "blocked.leader@careguard.demo")) is None
