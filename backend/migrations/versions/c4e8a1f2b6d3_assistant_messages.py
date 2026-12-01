"""staff assistant chat log: CHECK constraints + append-only trigger

Revision ID: c4e8a1f2b6d3
Revises: a7c2e9d41b05
Create Date: 2026-11-28 07:00:00

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

from app.models import ASSISTANT_NO_UPDATE_PG, ASSISTANT_NO_UPDATE_SQLITE

revision: str = 'c4e8a1f2b6d3'
down_revision: Union[str, Sequence[str], None] = 'a7c2e9d41b05'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'assistant_messages',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('conversation_id', sa.String(length=36), nullable=False),
        sa.Column('sender', sa.String(length=10), nullable=False),
        sa.Column('content', sa.Text(), nullable=False),
        sa.Column('mode', sa.String(length=10), nullable=False),
        sa.Column('tools_json', sa.JSON(), nullable=True),
        sa.Column('guardrails_json', sa.JSON(), nullable=True),
        sa.Column('links_json', sa.JSON(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("sender IN ('user', 'assistant')", name='ck_assistant_sender'),
        sa.CheckConstraint("mode IN ('ai', 'rules', 'blocked')", name='ck_assistant_mode'),
        sa.CheckConstraint('length(content) BETWEEN 1 AND 4000',
                           name='ck_assistant_content_len'),
        sa.ForeignKeyConstraint(['user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_assistant_messages_conversation_id', 'assistant_messages',
                    ['conversation_id'])
    op.create_index('ix_assistant_user_time', 'assistant_messages', ['user_id', 'created_at'])
    if op.get_bind().dialect.name == 'postgresql':
        for stmt in ASSISTANT_NO_UPDATE_PG:
            op.execute(stmt)
    else:
        op.execute(ASSISTANT_NO_UPDATE_SQLITE)


def downgrade() -> None:
    if op.get_bind().dialect.name == 'postgresql':
        op.execute('DROP TRIGGER IF EXISTS assistant_messages_append_only ON assistant_messages')
        op.execute('DROP FUNCTION IF EXISTS assistant_messages_append_only()')
    op.drop_index('ix_assistant_user_time', table_name='assistant_messages')
    op.drop_index('ix_assistant_messages_conversation_id', table_name='assistant_messages')
    op.drop_table('assistant_messages')
