"""Replace access codes with passwords and member invitations

Revision ID: 5cf934389ff4
Revises: 85fe0218d4a1
Create Date: 2026-12-09 07:09:52.775796
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = '5cf934389ff4'
down_revision: Union[str, None] = '85fe0218d4a1'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Legacy access codes are not passwords. Retain members as pending and
    # revoke their old sessions; a designated invitation activates each one.
    op.execute(sa.text('DELETE FROM member_sessions'))
    op.add_column('members', sa.Column('password_hash', sa.String(length=200), nullable=True))
    op.add_column('members', sa.Column('invite_token_hash', sa.String(length=64), nullable=True))
    op.create_unique_constraint('uq_members_invite_token_hash', 'members', ['invite_token_hash'])
    op.drop_column('members', 'access_code_hash')


def downgrade() -> None:
    op.execute(sa.text('DELETE FROM member_sessions'))
    op.add_column('members', sa.Column('access_code_hash', sa.VARCHAR(length=200), autoincrement=False, nullable=True))
    op.drop_constraint('uq_members_invite_token_hash', 'members', type_='unique')
    op.drop_column('members', 'invite_token_hash')
    op.drop_column('members', 'password_hash')
