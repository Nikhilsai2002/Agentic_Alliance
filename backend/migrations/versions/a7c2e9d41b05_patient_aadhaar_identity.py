"""patient identity: Aadhaar fingerprint + last 4 digits

Revision ID: a7c2e9d41b05
Revises: f12d341cb637
Create Date: 2026-11-28 03:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'a7c2e9d41b05'
down_revision: Union[str, Sequence[str], None] = 'f12d341cb637'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('patients', schema=None) as batch_op:
        batch_op.add_column(sa.Column('aadhaar_hash', sa.String(length=64), nullable=True))
        batch_op.add_column(sa.Column('aadhaar_last4', sa.String(length=4), nullable=True))
        batch_op.create_index('ix_patients_aadhaar_hash', ['aadhaar_hash'], unique=True)


def downgrade() -> None:
    with op.batch_alter_table('patients', schema=None) as batch_op:
        batch_op.drop_index('ix_patients_aadhaar_hash')
        batch_op.drop_column('aadhaar_last4')
        batch_op.drop_column('aadhaar_hash')
