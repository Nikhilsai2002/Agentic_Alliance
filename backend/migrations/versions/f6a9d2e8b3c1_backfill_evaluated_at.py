"""data: record the doctor's evaluation time for stays that already have a care plan

Risk is now shown only after a doctor evaluates the patient (Encounter.evaluated_at).
Older demo data scored and planned stays without recording that moment; a care plan only
exists after an evaluation, so its creation time is used. Stays without a plan stay
"awaiting evaluation".

Revision ID: f6a9d2e8b3c1
Revises: e5b2c8d4f1a7
Create Date: 2026-12-01 10:00:00

"""
from typing import Sequence, Union

from alembic import op

revision: str = 'f6a9d2e8b3c1'
down_revision: Union[str, Sequence[str], None] = 'e5b2c8d4f1a7'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("""
        UPDATE encounters
        SET evaluated_at = (SELECT MIN(cp.created_at) FROM care_plans cp
                            WHERE cp.encounter_id = encounters.id),
            evaluated_by = COALESCE(evaluated_by, attending_clinician_id)
        WHERE evaluated_at IS NULL
          AND EXISTS (SELECT 1 FROM care_plans cp WHERE cp.encounter_id = encounters.id)
    """)


def downgrade() -> None:
    pass  # data backfill; nothing to undo
