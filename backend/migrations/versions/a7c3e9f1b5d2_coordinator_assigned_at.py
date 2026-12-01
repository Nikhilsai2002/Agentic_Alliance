"""encounters.coordinator_assigned_at: when the care coordinator was assigned

The coordinator's patient list is ordered newest assignment first, so a patient the front
desk has just admitted (and routed to them) is at the top. Existing stays use their
admission time, which is when the front desk routed them.

Revision ID: a7c3e9f1b5d2
Revises: f6a9d2e8b3c1
Create Date: 2026-12-01 18:00:00

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = 'a7c3e9f1b5d2'
down_revision: Union[str, Sequence[str], None] = 'f6a9d2e8b3c1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("encounters") as b:
        b.add_column(sa.Column("coordinator_assigned_at", sa.DateTime(timezone=True), nullable=True))
    op.execute("""
        UPDATE encounters SET coordinator_assigned_at = admitted_at
        WHERE assigned_coordinator_id IS NOT NULL AND coordinator_assigned_at IS NULL
    """)


def downgrade() -> None:
    with op.batch_alter_table("encounters") as b:
        b.drop_column("coordinator_assigned_at")
