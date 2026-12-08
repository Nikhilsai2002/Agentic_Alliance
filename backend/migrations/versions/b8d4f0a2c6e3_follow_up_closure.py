"""encounters.follow_up_closed_*: the coordinator closes the 30-day follow-up plan

Day 30 after discharge the coordinator closes the plan as "completed" or
"lost_to_follow_up"; a readmission closes it as "readmitted".

Revision ID: b8d4f0a2c6e3
Revises: a7c3e9f1b5d2
Create Date: 2026-12-08 10:00:00

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = 'b8d4f0a2c6e3'
down_revision: Union[str, Sequence[str], None] = 'a7c3e9f1b5d2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("encounters") as b:
        b.add_column(sa.Column("follow_up_closed_at", sa.DateTime(timezone=True), nullable=True))
        b.add_column(sa.Column("follow_up_closed_by", sa.Integer(),
                               sa.ForeignKey("users.id", name="fk_encounters_follow_up_closed_by"),
                               nullable=True))
        b.add_column(sa.Column("follow_up_closure", sa.String(length=30), nullable=True))
        b.add_column(sa.Column("follow_up_closure_note", sa.Text(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("encounters") as b:
        b.drop_column("follow_up_closure_note")
        b.drop_column("follow_up_closure")
        b.drop_constraint("fk_encounters_follow_up_closed_by", type_="foreignkey")
        b.drop_column("follow_up_closed_by")
        b.drop_column("follow_up_closed_at")
