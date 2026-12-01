"""Plan rationales must fit Intervention.rationale (String(300)).

SQLite ignores VARCHAR lengths, so only Postgres (Neon) caught this: a Medium-band patient
with two long medication flags produced a 318-character rationale and plan generation failed.
"""
from types import SimpleNamespace

from app.models import Intervention
from app.services import recommend


def test_rationale_fits_column_with_long_drivers_and_flags():
    limit = Intervention.__table__.c.rationale.type.length
    drivers = [{"feature": f, "label": "A long driver label " * 3, "value": 29, "contribution": 0.1}
               for f in ("num_medications", "med_change", "insulin", "age_mid")]
    flags = [{"text": "Insulin dose changed during stay: confirm the discharge instructions "
                      "match the new schedule and reconcile every medicine " * 2}] * 2
    for band in ("LOW", "MEDIUM", "HIGH"):
        pred = SimpleNamespace(band=band, drivers_json=drivers, medication_flags_json=flags)
        for action in recommend.recommend(pred):
            assert len(action["rationale"]) <= limit, (band, action["intervention_type"])
            assert action["rationale"].startswith(band.title())
