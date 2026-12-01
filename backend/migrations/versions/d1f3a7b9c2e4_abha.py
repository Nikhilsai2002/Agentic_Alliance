"""ABHA: profiles, OTP transactions, consents, fetched records; encounter history source

Revision ID: d1f3a7b9c2e4
Revises: c4e8a1f2b6d3
Create Date: 2026-11-30 10:00:00

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'd1f3a7b9c2e4'
down_revision: Union[str, Sequence[str], None] = 'c4e8a1f2b6d3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TS = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.create_table(
        'abha_profiles',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('patient_id', sa.Integer(), sa.ForeignKey('patients.id'), unique=True),
        sa.Column('abha_number', sa.String(17), nullable=False, unique=True),
        sa.Column('abha_address', sa.String(80), unique=True),
        sa.Column('full_name', sa.String(120), nullable=False),
        sa.Column('gender', sa.String(20)),
        sa.Column('year_of_birth', sa.Integer()),
        sa.Column('mobile_masked', sa.String(20)),
        sa.Column('source', sa.String(10), nullable=False),
        sa.Column('kyc_verified', sa.Boolean(), nullable=False),
        sa.Column('sim_aadhaar_hash', sa.String(64)),
        sa.Column('created_by', sa.Integer(), sa.ForeignKey('users.id')),
        sa.Column('created_at', TS, nullable=False),
    )
    op.create_index('ix_abha_profiles_sim_aadhaar_hash', 'abha_profiles', ['sim_aadhaar_hash'])
    op.create_table(
        'abha_txns',
        sa.Column('id', sa.String(36), primary_key=True),
        sa.Column('kind', sa.String(10), nullable=False),
        sa.Column('ref', sa.String(80)),
        sa.Column('otp_hash', sa.String(64), nullable=False),
        sa.Column('payload_json', sa.JSON()),
        sa.Column('attempts', sa.Integer(), nullable=False),
        sa.Column('expires_at', TS, nullable=False),
        sa.Column('used_at', TS),
        sa.Column('created_by', sa.Integer(), sa.ForeignKey('users.id')),
    )
    op.create_table(
        'abha_consents',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('profile_id', sa.Integer(), sa.ForeignKey('abha_profiles.id'), nullable=False),
        sa.Column('patient_id', sa.Integer(), sa.ForeignKey('patients.id')),
        sa.Column('purpose', sa.String(20), nullable=False),
        sa.Column('hi_types', sa.JSON(), nullable=False),
        sa.Column('date_from', TS, nullable=False),
        sa.Column('date_to', TS, nullable=False),
        sa.Column('expires_at', TS, nullable=False),
        sa.Column('erase_at', TS, nullable=False),
        sa.Column('status', sa.String(12), nullable=False),
        sa.Column('requested_by', sa.Integer(), sa.ForeignKey('users.id')),
        sa.Column('requested_at', TS, nullable=False),
        sa.Column('decided_at', TS),
        sa.Column('summary_json', sa.JSON()),
    )
    op.create_index('ix_abha_consents_profile_id', 'abha_consents', ['profile_id'])
    op.create_index('ix_abha_consents_patient_id', 'abha_consents', ['patient_id'])
    op.create_table(
        'abha_records',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('consent_id', sa.Integer(), sa.ForeignKey('abha_consents.id'), nullable=False),
        sa.Column('profile_id', sa.Integer(), sa.ForeignKey('abha_profiles.id'), nullable=False),
        sa.Column('hi_type', sa.String(30), nullable=False),
        sa.Column('encounter_class', sa.String(10)),
        sa.Column('facility', sa.String(120)),
        sa.Column('record_date', TS, nullable=False),
        sa.Column('title', sa.String(200), nullable=False),
        sa.Column('codes', sa.JSON()),
        sa.Column('data_json', sa.JSON()),
        sa.Column('erase_at', TS, nullable=False),
    )
    op.create_index('ix_abha_records_consent_id', 'abha_records', ['consent_id'])
    op.create_index('ix_abha_records_profile_id', 'abha_records', ['profile_id'])
    with op.batch_alter_table('encounters', schema=None) as batch_op:
        batch_op.add_column(sa.Column('abha_consent_id', sa.Integer(), nullable=True))
        batch_op.create_foreign_key('fk_encounters_abha_consent', 'abha_consents',
                                    ['abha_consent_id'], ['id'])


def downgrade() -> None:
    with op.batch_alter_table('encounters', schema=None) as batch_op:
        batch_op.drop_constraint('fk_encounters_abha_consent', type_='foreignkey')
        batch_op.drop_column('abha_consent_id')
    op.drop_table('abha_records')
    op.drop_table('abha_consents')
    op.drop_table('abha_txns')
    op.drop_index('ix_abha_profiles_sim_aadhaar_hash', 'abha_profiles')
    op.drop_table('abha_profiles')
