import os
import tempfile
from pathlib import Path

# Configure an isolated SQLite database before the app (and its engine) is imported.
_tmp = Path(tempfile.mkdtemp(prefix="careguard_test_"))
os.environ["DATABASE_URL"] = f"sqlite:///{(_tmp / 'test_demo.db').as_posix()}"
os.environ["DEMO_MODE"] = "true"
os.environ["CRON_SECRET"] = "test-cron-secret"
os.environ["JWT_SECRET"] = "test-jwt-secret"
os.environ["EXPLAINER"] = "path"
os.environ["EMAIL_MODE"] = "memory"  # never send real email from tests
os.environ["LLM_PROVIDER"] = ""  # never call the real AI provider; tests fake it when needed
os.environ["LLM_API_KEY"] = ""
os.environ["ANTHROPIC_API_KEY"] = ""  # never call Claude from tests either
os.environ["PATIENT_EMAIL_REDIRECT"] = ""  # a local .env must not change test emails

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

import app.models  # noqa: E402,F401
from app import clock  # noqa: E402
from app.db import Base, SessionLocal, engine  # noqa: E402
from app.main import app  # noqa: E402
from app.seed import DEMO_DEFAULT_PASSWORD, seed_reference  # noqa: E402

Base.metadata.create_all(engine)
with SessionLocal() as _s:
    seed_reference(_s)
    # Department-scoped staff are created by an admin in the real app; tests add two directly.
    from app.models import Department, Role, User  # noqa: E402
    from app.security import hash_password  # noqa: E402

    _cardio = _s.query(Department).filter_by(name="Cardiology").one()
    for _email, _name, _role in (("dr.ravi@careguard.demo", "Dr. Ravi", Role.CLINICIAN),
                                 ("suresh@careguard.demo", "Suresh", Role.COORDINATOR)):
        _s.add(User(email=_email, username=_email.split("@")[0].replace(".", ""),
                    full_name=_name, role=_role, department_id=_cardio.id,
                    password_hash=hash_password(DEMO_DEFAULT_PASSWORD)))
    _s.commit()

EMAILS = {
    "admin": "admin@careguard.demo",
    "clinician": "dr.rao@careguard.demo",
    "coordinator": "coord.anita@careguard.demo",
    "leader": "leader@careguard.demo",
    "frontdesk": "frontdesk@careguard.demo",
    "ravi": "dr.ravi@careguard.demo",  # Cardiology-scoped clinician
    "suresh": "suresh@careguard.demo",  # Cardiology-scoped coordinator
}


@pytest.fixture
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture
def login():
    """login('clinician') -> a TestClient carrying that role's session cookie."""
    clients = []

    def _login(role: str) -> TestClient:
        c = TestClient(app)
        c.__enter__()
        clients.append(c)
        creds = {"email": EMAILS[role], "password": DEMO_DEFAULT_PASSWORD}
        r = c.post("/api/auth/login", json=creds)
        assert r.status_code == 200, r.text
        return c

    yield _login
    for c in clients:
        c.__exit__(None, None, None)


@pytest.fixture
def db():
    with SessionLocal() as s:
        yield s


@pytest.fixture(autouse=True)
def _reset_clock():
    clock.reset()
    yield
    clock.reset()
