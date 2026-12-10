"""Track session inactivity."""

from alembic import op
import sqlalchemy as sa


revision = "92b604e08a31"
down_revision = "2444435e9abf"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("member_sessions", sa.Column("last_activity_at", sa.DateTime(timezone=True),
                                              nullable=False, server_default=sa.func.now()))
    op.alter_column("member_sessions", "last_activity_at", server_default=None)


def downgrade():
    op.drop_column("member_sessions", "last_activity_at")
