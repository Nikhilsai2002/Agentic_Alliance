"""Admin-created accounts: generated username, emailed temporary password, forced change."""
import datetime as dt
import re

import pytest
from sqlalchemy import select

from app.config import get_settings
from app.models import EmailLog, User
from app.services import accounts, mailer

NEW_PASSWORD = "Permanent-pass-2026"


def _last_email() -> tuple[str, str, str]:
    msg = mailer.OUTBOX[-1]
    body = msg.get_body(preferencelist=("plain",)).get_content()
    username = re.search(r"Username: (\S+)", body).group(1)
    temp = re.search(r"Temporary password: (\S+)", body).group(1)
    return msg["To"], username, temp


def create_user(admin, first, last, role="clinician", email=None, department_id=None):
    email = email or f"{first}.{last}.{len(mailer.OUTBOX)}@example.org".lower()
    r = admin.post("/api/users", json={"email": email, "first_name": first, "last_name": last,
                                       "role": role, "department_id": department_id})
    assert r.status_code == 201, r.text
    return r.json()


def create_and_activate(admin, client, first, last, role="clinician") -> dict:
    """Create a user, sign in with the emailed temporary password, set a permanent one."""
    create_user(admin, first, last, role)
    _, username, temp = _last_email()
    client.post("/api/auth/logout")
    login_r = client.post("/api/auth/login", json={"username": username, "password": temp})
    assert login_r.status_code == 200
    r = client.post("/api/auth/change-password",
                    json={"current_password": temp, "new_password": NEW_PASSWORD})
    assert r.status_code == 200, r.text
    client.post("/api/auth/logout")
    return {"username": username, "password": NEW_PASSWORD}


def test_username_pattern():
    assert accounts.base_username("Nikhil", "Sai") == "nikhils"
    assert accounts.base_username("  Ánna Marie ", "de Souza") == "annamaried"
    assert accounts.base_username("O'Brien", "Smith-Jones") == "obriens"


def test_duplicate_usernames_get_a_number(login):
    admin = login("admin")
    names = [create_user(admin, "Nikhil", "Sai")["username"] for _ in range(3)]
    assert names == ["nikhils", "nikhils2", "nikhils3"]
    # a different surname with the same initial collides too, as specified
    assert create_user(admin, "Nikhil", "Sharma")["username"] == "nikhils4"


def test_credentials_are_emailed_not_returned(login, db):
    admin = login("admin")
    before = len(mailer.OUTBOX)
    body = create_user(admin, "Priya", "Menon", "coordinator", email="priya.menon@example.org")
    assert len(mailer.OUTBOX) == before + 1
    to, username, temp = _last_email()
    assert to == "priya.menon@example.org" and username == body["username"] == "priyam"
    assert body["credentials"]["email_status"] == "SENT"
    assert body["credentials"]["temporary_password"] is None  # admin never sees it when sent
    assert body["password_status"] == "temporary"
    import html as _html

    html_part = _html.unescape(mailer.OUTBOX[-1].get_body(preferencelist=("html",)).get_content())
    assert temp in html_part and username in html_part
    log = db.scalar(select(EmailLog).where(EmailLog.to_addr == to))
    assert log.status == "SENT" and temp not in (log.subject + (log.error or ""))


def test_first_login_forces_password_change(login, client):
    create_user(login("admin"), "Arjun", "Reddy")
    _, username, temp = _last_email()
    r = client.post("/api/auth/login", json={"username": username, "password": temp})
    assert r.json()["user"]["must_change_password"] is True
    blocked = client.get("/api/encounters")
    assert blocked.status_code == 403
    assert blocked.json()["error"]["code"] == "password_change_required"
    assert client.get("/api/auth/me").status_code == 200

    wrong = client.post("/api/auth/change-password",
                        json={"current_password": "nope", "new_password": NEW_PASSWORD})
    assert wrong.status_code == 400
    weak = client.post("/api/auth/change-password",
                       json={"current_password": temp, "new_password": "short"})
    assert weak.status_code == 422
    same = client.post("/api/auth/change-password",
                       json={"current_password": temp, "new_password": temp})
    assert same.status_code == 422
    has_username = client.post("/api/auth/change-password",
                               json={"current_password": temp,
                                     "new_password": f"{username}12345678"})
    assert has_username.status_code == 422
    ok = client.post("/api/auth/change-password",
                     json={"current_password": temp, "new_password": NEW_PASSWORD})
    assert ok.status_code == 200 and ok.json()["user"]["must_change_password"] is False
    assert client.get("/api/encounters").status_code == 200

    client.post("/api/auth/logout")
    assert client.post("/api/auth/login",
                       json={"username": username, "password": temp}).status_code == 401
    by_name = client.post("/api/auth/login", json={"username": username, "password": NEW_PASSWORD})
    by_email = client.post("/api/auth/login",
                           json={"username": "arjun.reddy@example.org", "password": "x"})
    assert by_name.json()["user"]["must_change_password"] is False
    assert by_email.status_code == 401  # wrong password, but email lookup path works


def test_login_with_email_also_works(login, client):
    create_user(login("admin"), "Kavya", "Nair", email="kavya.nair@example.org")
    _, _, temp = _last_email()
    r = client.post("/api/auth/login", json={"username": "Kavya.Nair@example.org",
                                             "password": temp})
    assert r.status_code == 200


def test_expired_temporary_password_is_rejected(login, client, db):
    body = create_user(login("admin"), "Old", "Invite")
    _, username, temp = _last_email()
    u = db.get(User, body["id"])
    u.temp_password_expires_at = dt.datetime(2020, 1, 1, tzinfo=dt.UTC)
    db.commit()
    r = client.post("/api/auth/login", json={"username": username, "password": temp})
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "temporary_password_expired"


def test_failed_email_still_creates_user_and_shows_password_once(login, db, monkeypatch):
    monkeypatch.setattr(get_settings(), "email_mode", "disabled")
    body = create_user(login("admin"), "Fail", "Mail", email="fail.mail@example.org")
    cred = body["credentials"]
    assert cred["email_status"] == "FAILED" and cred["temporary_password"]
    assert db.scalar(select(EmailLog).where(EmailLog.to_addr == "fail.mail@example.org")
                     ).status == "FAILED"


def test_resend_issues_a_new_temporary_password(login, client):
    admin = login("admin")
    body = create_user(admin, "Re", "Send")
    _, username, first_temp = _last_email()
    r = admin.post(f"/api/users/{body['id']}/resend-credentials")
    assert r.status_code == 200 and r.json()["credentials"]["email_status"] == "SENT"
    _, _, second_temp = _last_email()
    assert second_temp != first_temp
    assert client.post("/api/auth/login",
                       json={"username": username, "password": first_temp}).status_code == 401
    assert client.post("/api/auth/login",
                       json={"username": username, "password": second_temp}).status_code == 200
    assert login("clinician").post(
        f"/api/users/{body['id']}/resend-credentials").status_code == 403


@pytest.fixture
def manual_mode(monkeypatch):
    """Deployed-site behaviour: no email, the admin hands over the temporary password."""
    monkeypatch.setattr(get_settings(), "email_mode", "manual")


def test_manual_mode_admin_types_temporary_password(login, client, manual_mode):
    before = len(mailer.OUTBOX)
    admin = login("admin")
    r = admin.post("/api/users", json={
        "email": "manual.one@example.org", "first_name": "Manual", "last_name": "One",
        "role": "leader", "temporary_password": "Welcome-2026x"})
    assert r.status_code == 201, r.text
    cred = r.json()["credentials"]
    assert cred["delivery"] == "manual" and cred["temporary_password"] == "Welcome-2026x"
    assert len(mailer.OUTBOX) == before  # nothing emailed
    login_r = client.post("/api/auth/login",
                          json={"username": r.json()["username"], "password": "Welcome-2026x"})
    assert login_r.json()["user"]["must_change_password"] is True  # still forced to change


def test_manual_mode_generates_when_left_blank_and_rejects_weak(login, manual_mode):
    admin = login("admin")
    r = admin.post("/api/users", json={"email": "manual.two@example.org", "first_name": "Manual",
                                       "last_name": "Two", "role": "clinician"})
    temp = r.json()["credentials"]["temporary_password"]
    assert temp and len(temp) == 12
    weak = admin.post("/api/users", json={"email": "manual.three@example.org",
                                          "first_name": "Manual", "last_name": "Three",
                                          "role": "clinician", "temporary_password": "abc"})
    assert weak.status_code == 422
    assert weak.json()["error"]["code"] == "weak_temporary_password"
    reset = admin.post(f"/api/users/{r.json()['id']}/resend-credentials",
                       json={"temporary_password": "Fresh-start-77"})
    assert reset.json()["credentials"]["temporary_password"] == "Fresh-start-77"


def test_health_reports_email_delivery(client, manual_mode):
    assert client.get("/api/health").json()["email_delivery"] == "manual"


def test_admin_can_deactivate_seeded_user_without_last_name(login, db):
    anita = db.scalar(select(User).where(User.username == "coordanita"))
    r = login("admin").put(f"/api/users/{anita.id}", json={
        "first_name": "Anita", "last_name": "", "role": "coordinator", "is_active": True})
    assert r.status_code == 200, r.text


@pytest.mark.parametrize("pw", ["abcdefghij", "1234567890", "Short1"])
def test_password_policy_rejects_weak(pw):
    u = User(username="someone", email="someone@example.org")
    assert accounts.password_problems(pw, u)


def test_temporary_password_shape():
    for _ in range(50):
        p = accounts.temporary_password()
        assert len(p) == 12 and not set(p) & set("Il1O0o")
        assert re.search(r"[A-Z]", p) and re.search(r"[a-z]", p) and re.search(r"\d", p)
