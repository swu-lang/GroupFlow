"""GroupFlow persistence models and Alembic metadata."""

from datetime import date, datetime, timezone
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, Date, DateTime, ForeignKey, Index, Integer, String, Text, UniqueConstraint, Uuid, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Entity(Base):
    __abstract__ = True

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow, onupdate=utcnow)


class Project(Entity):
    __tablename__ = "projects"

    name: Mapped[str] = mapped_column(String(200))
    deadline: Mapped[date] = mapped_column(Date)
    agreement: Mapped[list[str]] = mapped_column(JSONB, default=list)


class Member(Entity):
    __tablename__ = "members"

    project_id: Mapped[UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(100))
    color: Mapped[str] = mapped_column(String(7))
    password_hash: Mapped[str | None] = mapped_column(String(200))
    invite_token_hash: Mapped[str | None] = mapped_column(String(64))

    @property
    def status(self) -> str:
        return "active" if self.password_hash else "pending"

    __table_args__ = (Index("uq_member_project_name", project_id, func.lower(name), unique=True),
                      UniqueConstraint("invite_token_hash", name="uq_members_invite_token_hash"))


class Task(Entity):
    __tablename__ = "tasks"

    project_id: Mapped[UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(300))
    owner_id: Mapped[UUID] = mapped_column(ForeignKey("members.id", ondelete="NO ACTION"), index=True)
    status: Mapped[str] = mapped_column(String(16), default="todo")
    due: Mapped[date | None] = mapped_column(Date)
    status_changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    blocked_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        CheckConstraint("status IN ('todo', 'doing', 'blocked', 'done')", name="ck_task_status"),
        CheckConstraint("(status = 'blocked') = (blocked_since IS NOT NULL)", name="ck_task_blocked_since"),
    )


class BlockerDependency(Entity):
    __tablename__ = "blocker_dependencies"

    task_id: Mapped[UUID] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"), index=True)
    waiting_on_id: Mapped[UUID | None] = mapped_column(ForeignKey("members.id", ondelete="SET NULL"), index=True)
    need: Mapped[str] = mapped_column(Text)
    resolved: Mapped[bool] = mapped_column(default=False)
    blocked_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    resolved_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Accumulated seconds from completed pending intervals. The response adds
    # the current interval while pending, so reopening never loses prior time.
    blocked_seconds: Mapped[float] = mapped_column(default=0.0)

    __table_args__ = (
        CheckConstraint("blocked_seconds >= 0", name="ck_dependency_seconds"),
        CheckConstraint(
            "(resolved AND blocked_since IS NULL AND resolved_at IS NOT NULL) OR "
            "(NOT resolved AND blocked_since IS NOT NULL AND resolved_at IS NULL)",
            name="ck_dependency_resolution",
        ),
    )


class Decision(Entity):
    __tablename__ = "decisions"

    project_id: Mapped[UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    what: Mapped[str] = mapped_column(Text)
    why: Mapped[str] = mapped_column(Text, default="")
    by_member_id: Mapped[UUID | None] = mapped_column(ForeignKey("members.id", ondelete="SET NULL"))
    # NULL name + NULL member = whole team; a retained name = former member.
    by_name: Mapped[str | None] = mapped_column(String(100))
    decided_members: Mapped[list[dict]] = mapped_column(JSONB, default=list, server_default="[]")
    external_link: Mapped[str] = mapped_column(Text, default="", server_default="")
    attachment_name: Mapped[str | None] = mapped_column(String(200))
    attachment_key: Mapped[str | None] = mapped_column(String(64))
    attachment_type: Mapped[str | None] = mapped_column(String(64))
    attachment_size: Mapped[int | None] = mapped_column(Integer)

    __table_args__ = (CheckConstraint(
        "(attachment_key IS NULL AND attachment_name IS NULL AND attachment_type IS NULL AND attachment_size IS NULL) OR "
        "(attachment_key IS NOT NULL AND attachment_name IS NOT NULL AND attachment_type IS NOT NULL "
        "AND attachment_size IS NOT NULL AND attachment_size BETWEEN 0 AND 5242880)",
        name="ck_decision_attachment_metadata",
    ),)


class Resource(Entity):
    __tablename__ = "resources"

    project_id: Mapped[UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    label: Mapped[str] = mapped_column(String(200))
    url: Mapped[str] = mapped_column(Text, default="")
    kind: Mapped[str] = mapped_column(String(16), default="Link")

    __table_args__ = (CheckConstraint("kind IN ('Link', 'Chat', 'Files', 'Code')", name="ck_resource_kind"),)


class MemberSession(Base):
    __tablename__ = "member_sessions"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    member_id: Mapped[UUID] = mapped_column(ForeignKey("members.id", ondelete="CASCADE"), index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_activity_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class Activity(Base):
    __tablename__ = "activities"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, default=uuid4)
    project_id: Mapped[UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), index=True)
    actor_id: Mapped[UUID | None] = mapped_column(ForeignKey("members.id", ondelete="SET NULL"))
    actor_name: Mapped[str] = mapped_column(String(100))
    task_id: Mapped[UUID | None] = mapped_column(ForeignKey("tasks.id", ondelete="SET NULL"))
    # Keep the existing storage column so earlier task history is preserved.
    subject: Mapped[str] = mapped_column("task_title", String(300))
    blocker_id: Mapped[UUID | None] = mapped_column(Uuid)
    action: Mapped[str] = mapped_column(String(40))
    detail: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
