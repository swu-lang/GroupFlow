"""Add member sessions and activity history

Revision ID: 85fe0218d4a1
Revises: acbd24a65a02
Create Date: 2026-12-09 06:34:19.478203
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '85fe0218d4a1'
down_revision: Union[str, None] = 'acbd24a65a02'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table('member_sessions',
    sa.Column('token_hash', sa.String(length=64), nullable=False),
    sa.Column('member_id', sa.Uuid(), nullable=False),
    sa.Column('expires_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['member_id'], ['members.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('token_hash')
    )
    op.create_index(op.f('ix_member_sessions_member_id'), 'member_sessions', ['member_id'], unique=False)
    op.create_table('activities',
    sa.Column('id', sa.Uuid(), nullable=False),
    sa.Column('project_id', sa.Uuid(), nullable=False),
    sa.Column('actor_id', sa.Uuid(), nullable=True),
    sa.Column('actor_name', sa.String(length=100), nullable=False),
    sa.Column('task_id', sa.Uuid(), nullable=True),
    sa.Column('task_title', sa.String(length=300), nullable=False),
    sa.Column('blocker_id', sa.Uuid(), nullable=True),
    sa.Column('action', sa.String(length=40), nullable=False),
    sa.Column('detail', sa.Text(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
    sa.ForeignKeyConstraint(['actor_id'], ['members.id'], ondelete='SET NULL'),
    sa.ForeignKeyConstraint(['project_id'], ['projects.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['task_id'], ['tasks.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index(op.f('ix_activities_project_id'), 'activities', ['project_id'], unique=False)
    op.add_column('members', sa.Column('access_code_hash', sa.String(length=200), nullable=True))


def downgrade() -> None:
    op.drop_column('members', 'access_code_hash')
    op.drop_index(op.f('ix_activities_project_id'), table_name='activities')
    op.drop_table('activities')
    op.drop_index(op.f('ix_member_sessions_member_id'), table_name='member_sessions')
    op.drop_table('member_sessions')
