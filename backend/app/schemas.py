from datetime import date, datetime, timezone
from typing import Annotated, ClassVar, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, HttpUrl, StringConstraints, TypeAdapter, field_validator, model_validator


Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Password = Annotated[str, StringConstraints(strip_whitespace=False, min_length=8, max_length=128)]
LoginPassword = Annotated[str, StringConstraints(strip_whitespace=False, min_length=1, max_length=128)]
ProjectName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=300)]
Content = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=10000)]
Color = Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")]
TaskStatus = Literal["todo", "doing", "blocked", "done"]
ResourceKind = Literal["Link", "Chat", "Files", "Code"]


def nonblank_password(value):
    if not value.strip():
        raise ValueError("Password cannot contain only whitespace")
    return value

AGREEMENT = [
    "Every task has one named owner before work starts",
    "Reply to project messages within one day",
    "Post a blocker as soon as you have one",
    "Write decisions in the decision log",
    "Keep files in one shared folder, named with a date and a short description",
]
PALETTE = ["#0b7476", "#5b3aa6", "#9a5a00", "#a82f5e", "#2f6b24", "#2352b0"]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class Patch(Input):
    nullable: ClassVar[set[str]] = set()

    @model_validator(mode="before")
    @classmethod
    def reject_invalid_nulls(cls, value):
        if isinstance(value, dict):
            for key, item in value.items():
                if item is None and key not in cls.nullable:
                    raise ValueError(f"{key} cannot be null; omit it to keep the existing value")
        return value


class ProjectCreate(Input):
    name: ProjectName
    deadline: date
    creator_name: Name
    password: Password
    members: list[Name] = Field(default_factory=list)
    agreement: list[Content] = Field(default_factory=lambda: AGREEMENT.copy())
    demo: bool = False
    _password = field_validator("password")(nonblank_password)

    @field_validator("deadline")
    @classmethod
    def future_deadline(cls, value):
        if value < datetime.now(timezone.utc).date():
            raise ValueError("Choose today or a future deadline")
        return value

    @field_validator("members")
    @classmethod
    def unique_names(cls, value):
        if len({name.lower() for name in value}) != len(value):
            raise ValueError("Member names must be unique, ignoring case")
        return value

    @model_validator(mode="after")
    def distinct_creator(self):
        if self.creator_name.lower() in {name.lower() for name in self.members}:
            raise ValueError("Your name is already included as the creator; add only other teammates")
        return self


class ProjectPatch(Patch):
    name: ProjectName | None = None
    deadline: date | None = None
    agreement: list[Content] | None = None


class MemberCreate(Input):
    name: Name
    color: Color | None = None


class MemberPatch(Patch):
    name: Name | None = None
    color: Color | None = None


class BlockerCreate(Input):
    waiting_on_id: UUID
    need: Content
    resolved: bool = False


class BlockerItem(BlockerCreate):
    id: UUID | None = None
    # Only existing dependencies made unassigned by member removal may retain NULL.
    waiting_on_id: UUID | None


class BlockerPatch(Patch):
    waiting_on_id: UUID | None = None
    need: Content | None = None
    resolved: bool | None = None


class TaskCreate(Input):
    title: Title
    owner_id: UUID
    status: TaskStatus = "todo"
    due: date | None = None
    blockers: list[BlockerCreate] = Field(default_factory=list)


class TaskPatch(Patch):
    nullable: ClassVar[set[str]] = {"due"}
    title: Title | None = None
    owner_id: UUID | None = None
    status: TaskStatus | None = None
    due: date | None = None
    blockers: list[BlockerItem] | None = None
    new_blocker: bool = False


def validate_external_link(value):
    if value:
        url = TypeAdapter(HttpUrl).validate_python(value)
        if url.scheme != "https" or url.username or url.password:
            raise ValueError("Use an HTTPS URL without embedded credentials")
    return value


class DecisionCreate(Input):
    what: Content
    why: str = Field(default="", max_length=10000)
    by: UUID | Literal["team"] | list[UUID] = "team"
    external_link: str = Field(default="", max_length=4096)
    _link = field_validator("external_link")(validate_external_link)


class DecisionPatch(Patch):
    what: Content | None = None
    why: str | None = Field(default=None, max_length=10000)
    by: UUID | Literal["team"] | list[UUID] | None = None
    external_link: str | None = Field(default=None, max_length=4096)
    _link = field_validator("external_link")(validate_external_link)


def validate_resource_url(value):
    if value:
        TypeAdapter(HttpUrl).validate_python(value)
    return value


class ResourceCreate(Input):
    label: ProjectName
    url: str = Field(default="", max_length=4096)
    kind: ResourceKind = "Link"

    _url = field_validator("url")(validate_resource_url)


class ResourcePatch(Patch):
    label: ProjectName | None = None
    url: str | None = Field(default=None, max_length=4096)
    kind: ResourceKind | None = None

    _url = field_validator("url")(validate_resource_url)


class Output(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    created_at: datetime
    updated_at: datetime


class MemberRead(Output):
    project_id: UUID
    name: str
    color: str
    status: Literal["pending", "active"]


class MemberLogin(Input):
    name: Name
    password: LoginPassword


class SessionRead(BaseModel):
    member: MemberRead | None


class InvitationToken(Input):
    token: str = Field(min_length=20, max_length=200)


class MemberActivation(InvitationToken):
    password: Password
    _password = field_validator("password")(nonblank_password)


class InvitationRead(BaseModel):
    member: MemberRead
    project_name: str


class InvitationCreated(BaseModel):
    member: MemberRead
    token: str


class ActivityRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    id: UUID
    actor_id: UUID | None
    actor_name: str
    task_id: UUID | None
    subject: str
    blocker_id: UUID | None
    action: str
    detail: str
    created_at: datetime


class BlockerRead(Output):
    task_id: UUID
    waiting_on_id: UUID | None
    need: str
    resolved: bool
    blocked_since: datetime | None
    resolved_at: datetime | None
    blocked_seconds: float


class TaskRead(Output):
    project_id: UUID
    title: str
    owner_id: UUID
    status: TaskStatus
    due: date | None
    status_changed_at: datetime
    blocked_since: datetime | None
    blocked_seconds: float
    deleted_at: datetime | None
    blockers: list[BlockerRead]


class AttachmentRead(BaseModel):
    filename: str
    media_type: str
    size: int
    url: str


class DecisionMemberRead(BaseModel):
    id: UUID | None
    name: str


class DecisionRead(Output):
    project_id: UUID
    what: str
    why: str
    by: str | list[str]
    by_name: str
    deciders: list[DecisionMemberRead]
    external_link: str
    attachment: AttachmentRead | None


class ResourceRead(Output):
    project_id: UUID
    label: str
    url: str
    kind: ResourceKind


class ProjectSummary(Output):
    name: str
    deadline: date
    agreement: list[str]


class ProjectRead(ProjectSummary):
    members: list[MemberRead]
    tasks: list[TaskRead]
    deleted_tasks: list[TaskRead]
    decisions: list[DecisionRead]
    resources: list[ResourceRead]
    activities: list[ActivityRead]


class ProjectCreated(ProjectRead):
    authenticated_member: MemberRead
