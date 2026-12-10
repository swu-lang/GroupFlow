"""Add decision attachments and external links

Revision ID: c8a202da0845
Revises: 5cf934389ff4
Create Date: 2026-12-09 08:40:05.428378
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'c8a202da0845'
down_revision: Union[str, None] = '5cf934389ff4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('decisions', sa.Column('external_link', sa.Text(), server_default='', nullable=False))
    op.add_column('decisions', sa.Column('attachment_name', sa.String(length=200), nullable=True))
    op.add_column('decisions', sa.Column('attachment_key', sa.String(length=64), nullable=True))
    op.add_column('decisions', sa.Column('attachment_type', sa.String(length=64), nullable=True))
    op.add_column('decisions', sa.Column('attachment_size', sa.Integer(), nullable=True))
    op.create_check_constraint('ck_decision_attachment_metadata', 'decisions',
        '(attachment_key IS NULL AND attachment_name IS NULL AND attachment_type IS NULL AND attachment_size IS NULL) OR '
        '(attachment_key IS NOT NULL AND attachment_name IS NOT NULL AND attachment_type IS NOT NULL '
        'AND attachment_size IS NOT NULL AND attachment_size BETWEEN 0 AND 5242880)')


def downgrade() -> None:
    op.drop_constraint('ck_decision_attachment_metadata', 'decisions', type_='check')
    op.drop_column('decisions', 'attachment_size')
    op.drop_column('decisions', 'attachment_type')
    op.drop_column('decisions', 'attachment_key')
    op.drop_column('decisions', 'attachment_name')
    op.drop_column('decisions', 'external_link')
