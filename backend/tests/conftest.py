import os
import tempfile
from pathlib import Path

# Configure an isolated SQLite database before the app (and its engine) is imported.
_tmp = Path(tempfile.mkdtemp(prefix="careguard_test_"))
os.environ["DATABASE_URL"] = f"sqlite:///{(_tmp / 'test_demo.db').as_posix()}"
os.environ.setdefault("DEMO_MODE", "true")
os.environ.setdefault("CRON_SECRET", "test-cron-secret")
os.environ.setdefault("JWT_SECRET", "test-jwt-secret")

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app import clock  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture(autouse=True)
def _reset_clock():
    clock.reset()
    yield
    clock.reset()
