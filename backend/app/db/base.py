from sqlalchemy.orm import DeclarativeBase


class Base(DeclarativeBase):
    """Shared model metadata for Alembic migrations."""
