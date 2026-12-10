"""Add multiple decision members

Revision ID: 2444435e9abf
Revises: c8a202da0845
Create Date: 2026-12-09 09:06:06.705443
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = '2444435e9abf'
down_revision: Union[str, None] = 'c8a202da0845'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('decisions', sa.Column('decided_members', postgresql.JSONB(astext_type=sa.Text()), server_default='[]', nullable=False))
    # Carry forward both current members and the names of members already removed.
    op.execute(sa.text("""
        UPDATE decisions AS d SET decided_members = CASE
            WHEN d.by_member_id IS NOT NULL THEN jsonb_build_array(jsonb_build_object(
                'id', d.by_member_id::text,
                'name', COALESCE((SELECT m.name FROM members AS m WHERE m.id = d.by_member_id), d.by_name, 'Former member')))
            WHEN d.by_name IS NOT NULL THEN jsonb_build_array(jsonb_build_object('id', NULL, 'name', d.by_name))
            ELSE '[]'::jsonb
        END
    """))


def downgrade() -> None:
    op.drop_column('decisions', 'decided_members')
