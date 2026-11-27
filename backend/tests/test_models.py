import datetime as dt

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app import clock
from app.db import Base
from app.models import Department, Encounter, Patient, ScheduledMessage


@pytest.fixture
def db():
    eng = create_engine("sqlite://")
    Base.metadata.create_all(eng)
    with Session(eng) as s:
        yield s


def test_timestamps_round_trip_as_aware_utc(db):
    d = Department(name="Cardiology")
    p = Patient(mrn="P1", full_name="Test", is_synthetic=True)
    db.add_all([d, p])
    db.flush()
    e = Encounter(patient_id=p.id, department_id=d.id)
    db.add(e)
    db.commit()
    db.expire_all()
    got = db.get(Encounter, e.id)
    assert got.admitted_at.tzinfo is not None
    assert got.is_synthetic is True


def test_naive_datetime_rejected(db):
    d = Department(name="X")
    p = Patient(mrn="P2", full_name="T")
    db.add_all([d, p])
    db.flush()
    e = Encounter(patient_id=p.id, department_id=d.id)
    db.add(e)
    db.flush()
    db.add(ScheduledMessage(
        encounter_id=e.id, patient_id=p.id, channel="simulator", template_key="daily_checkin",
        language="en", send_at=dt.datetime(2026, 1, 1), idempotency_key="k1"))
    with pytest.raises(Exception, match="naive"):
        db.flush()


def test_idempotency_key_unique(db):
    d = Department(name="Y")
    p = Patient(mrn="P3", full_name="T")
    db.add_all([d, p])
    db.flush()
    e = Encounter(patient_id=p.id, department_id=d.id)
    db.add(e)
    db.flush()
    for _ in range(2):
        db.add(ScheduledMessage(
            encounter_id=e.id, patient_id=p.id, channel="simulator", template_key="t",
            language="en", send_at=clock.now(), idempotency_key="same"))
    with pytest.raises(Exception, match="UNIQUE"):
        db.flush()
