"""appointments: Front Desk check-up bookings for callers who are not yet patients

Revision ID: e5b2c8d4f1a7
Revises: d1f3a7b9c2e4
Create Date: 2026-11-30 14:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'e5b2c8d4f1a7'
down_revision: Union[str, Sequence[str], None] = 'd1f3a7b9c2e4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('appointments', schema=None) as batch_op:
        batch_op.alter_column('encounter_id', existing_type=sa.Integer(), nullable=True)
        batch_op.add_column(sa.Column('source', sa.String(20), nullable=False,
                                      server_default='follow_up'))
        batch_op.add_column(sa.Column('caller_name', sa.String(120), nullable=True))
        batch_op.add_column(sa.Column('caller_phone', sa.String(20), nullable=True))
        batch_op.add_column(sa.Column('department_id', sa.Integer(), nullable=True))
        batch_op.add_column(sa.Column('reason', sa.String(200), nullable=True))
        batch_op.add_column(sa.Column('booked_by', sa.Integer(), nullable=True))
        batch_op.add_column(sa.Column('created_at', sa.DateTime(timezone=True), nullable=True))
        batch_op.create_foreign_key('fk_appointments_department', 'departments',
                                    ['department_id'], ['id'])
        batch_op.create_foreign_key('fk_appointments_booked_by', 'users', ['booked_by'], ['id'])
        batch_op.create_index('ix_appointments_booked_by', ['booked_by'])


def downgrade() -> None:
    with op.batch_alter_table('appointments', schema=None) as batch_op:
        batch_op.drop_index('ix_appointments_booked_by')
        batch_op.drop_constraint('fk_appointments_booked_by', type_='foreignkey')
        batch_op.drop_constraint('fk_appointments_department', type_='foreignkey')
        for col in ('created_at', 'booked_by', 'reason', 'department_id', 'caller_phone',
                    'caller_name', 'source'):
            batch_op.drop_column(col)
        batch_op.alter_column('encounter_id', existing_type=sa.Integer(), nullable=False)
