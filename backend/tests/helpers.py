import math

import pandas as pd

from app.ml import paths
from app.ml.features import MEDICATION_COLUMNS, RAW_COLUMNS
from app.models import Department, Encounter, Patient

_counter = {"n": 0}


def seed_pool() -> pd.DataFrame:
    return pd.read_csv(paths.SEED_POOL_PATH)


def _clean(v):
    if v is None or (isinstance(v, float) and math.isnan(v)):
        return None
    if hasattr(v, "item"):
        v = v.item()
    return v


def pool_row(i: int = 0) -> dict:
    row = seed_pool().iloc[i].to_dict()
    return {k: _clean(v) for k, v in row.items()}


def make_encounter(db, i: int = 0, department: str | None = None, **overrides) -> Encounter:
    _counter["n"] += 1
    row = pool_row(i)
    dept = (db.query(Department).filter_by(name=department).one() if department
            else db.query(Department).filter_by(name="General Medicine").one())
    p = Patient(mrn=f"T{_counter['n']:05d}-{i}", full_name="Test Patient (synthetic)")
    db.add(p)
    db.flush()
    fields = {c: row.get(c) for c in RAW_COLUMNS}
    for k in ("diag_1",):
        fields[k] = None if fields[k] is None else str(fields[k])
    fields.update(overrides)
    enc = Encounter(patient_id=p.id, department_id=dept.id,
                    medications_json={m: row.get(m) for m in MEDICATION_COLUMNS}, **fields)
    db.add(enc)
    db.commit()
    return enc
