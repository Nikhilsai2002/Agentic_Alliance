"""patients.email: patient outreach by email (Outreach agent)

Revision ID: c1e7a9d3f5b2
Revises: b8d4f0a2c6e3
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = 'c1e7a9d3f5b2'
down_revision: Union[str, Sequence[str], None] = 'b8d4f0a2c6e3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table("patients") as batch:
        batch.add_column(sa.Column("email", sa.String(length=200), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("patients") as batch:
        batch.drop_column("email")
