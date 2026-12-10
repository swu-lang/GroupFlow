"""Small shared helpers for validation, task timing, snapshots and demo data."""

from datetime import timedelta
from uuid import UUID, uuid4
from fastapi import HTTPException
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import schemas as s
from app.models import Activity, BlockerDependency, Decision, Member, Project, Resource, Task, utcnow


def project_activity(db, project_id, action, subject, detail="", *, actor=None, task_id=None, blocker_id=None):
    actor = actor or db.info.get("actor")
    if actor is None:
        return
    db.add(Activity(project_id=project_id, actor_id=actor.id, actor_name=actor.name,
                    task_id=task_id, subject=subject[:300], action=action,
                    blocker_id=blocker_id, detail=detail))


def record_activity(db, task, action, dependency=None, *, detail=None):
    project_activity(db, task.project_id, action, task.title,
                     detail if detail is not None else (dependency.need if dependency else ""),
                     task_id=task.id, blocker_id=dependency.id if dependency else None)


def change_text(label, before, after):
    return f'{label}: "{before if before is not None else "None"}" → "{after if after is not None else "None"}"'


def member_name(db, member_id):
    member = db.get(Member, member_id) if member_id else None
    return member.name if member else "Unassigned"


def dependency_state(db, task_id):
    return [(dep.id, dep.waiting_on_id, dep.need, dep.resolved) for dep in dependencies(db, task_id)]


def commit(db: Session):
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Conflicting name or referenced record") from None


def project_or_404(db, project_id):
    project = db.get(Project, project_id)
    if project is None:
        raise HTTPException(404, "Project not found")
    return project


def scoped(db, model, project_id, item_id):
    item = db.get(model, item_id)
    if item is None or item.project_id != project_id:
        raise HTTPException(404, f"{model.__name__} not found in this project")
    return item


def task_or_404(db, project_id, task_id, *, editable=False):
    task = scoped(db, Task, project_id, task_id)
    if editable and task.deleted_at is not None:
        raise HTTPException(409, "Restore the deleted task before editing it")
    return task


def dependencies(db, task_id):
    return list(db.scalars(select(BlockerDependency).where(BlockerDependency.task_id == task_id)
                           .order_by(BlockerDependency.created_at, BlockerDependency.id)))


def validate_waiting(db, project_id, owner_id, waiting_on_id):
    if waiting_on_id is None:
        raise HTTPException(422, "Choose a teammate for the dependency")
    scoped(db, Member, project_id, waiting_on_id)
    if waiting_on_id == owner_id:
        raise HTTPException(422, "A dependency must wait on someone other than the task owner")


def set_resolution(db, task, dep, resolved, now):
    if dep.resolved == resolved:
        return
    if resolved:
        dep.blocked_seconds += max(0, (now - dep.blocked_since).total_seconds())
        dep.blocked_since = None
        dep.resolved_at = now
    else:
        dep.blocked_since = now
        dep.resolved_at = None
    dep.resolved = resolved
    record_activity(db, task, "blocker.resolved" if resolved else "blocker.reopened", dep)


def add_dependency(db, task, data, now):
    validate_waiting(db, task.project_id, task.owner_id, data.waiting_on_id)
    recorded_at = utcnow()
    dep = BlockerDependency(
        id=uuid4(), task_id=task.id, waiting_on_id=data.waiting_on_id, need=data.need,
        resolved=data.resolved, blocked_since=None if data.resolved else now,
        resolved_at=now if data.resolved else None, blocked_seconds=0,
        created_at=recorded_at, updated_at=recorded_at,
    )
    db.add(dep)
    record_activity(db, task, "blocker.added", dep)
    if data.resolved:
        record_activity(db, task, "blocker.resolved", dep)
    return dep


def replace_dependencies(db, task, items, now, *, reset=False):
    current = {dep.id: dep for dep in dependencies(db, task.id)}
    ids = [item.id for item in items if item.id is not None]
    if len(ids) != len(set(ids)):
        raise HTTPException(422, "Duplicate dependency IDs")
    if reset and ids:
        raise HTTPException(422, "A new blocker requires new dependencies without IDs")
    for item in items:
        if item.id is None:
            add_dependency(db, task, item, now)
            continue
        dep = current.get(item.id)
        if dep is None:
            raise HTTPException(404, "Dependency not found in this task")
        if item.waiting_on_id is None:
            if dep.waiting_on_id is not None:
                raise HTTPException(422, "Choose a teammate for the dependency")
        else:
            validate_waiting(db, task.project_id, task.owner_id, item.waiting_on_id)
        changes = []
        if dep.waiting_on_id != item.waiting_on_id:
            changes.append(change_text("Waiting on", member_name(db, dep.waiting_on_id), member_name(db, item.waiting_on_id)))
        if dep.need != item.need:
            changes.append(change_text("Need", dep.need, item.need))
        dep.waiting_on_id = item.waiting_on_id
        dep.need = item.need
        if changes:
            record_activity(db, task, "blocker.edited", dep, detail="; ".join(changes))
        set_resolution(db, task, dep, item.resolved, now)
    for dep_id, dep in current.items():
        if dep_id not in ids:
            record_activity(db, task, "blocker.removed", dep)
            db.delete(dep)


def update_task(db, task, data: s.TaskPatch):
    now = utcnow()
    values = data.model_dump(exclude_unset=True, exclude={"blockers", "new_blocker"})
    old_status = task.status
    before = {key: getattr(task, key) for key in ("title", "owner_id", "status", "due")}
    old_dependencies = dependency_state(db, task.id)
    for key, value in values.items():
        setattr(task, key, value)
    if task.status != "blocked":
        task.blocked_since = None
    elif old_status != "blocked" or data.new_blocker:
        task.blocked_since = now
    scoped(db, Member, task.project_id, task.owner_id)

    if data.new_blocker and (task.status != "blocked" or not data.blockers):
        raise HTTPException(422, "A new blocker requires blocked status and new dependencies")
    if task.status != "blocked":
        if data.blockers:
            raise HTTPException(422, "Only blocked tasks can have dependencies")
        for dep in dependencies(db, task.id):
            record_activity(db, task, "blocker.removed", dep)
        db.execute(delete(BlockerDependency).where(BlockerDependency.task_id == task.id))
        task.blocked_since = None
    else:
        # Set these before any query can autoflush the task's database CHECK.
        if old_status != "blocked" or data.new_blocker:
            task.blocked_since = now
        if data.blockers is not None:
            if not data.blockers:
                raise HTTPException(422, "Blocked tasks need at least one dependency")
            replace_dependencies(db, task, data.blockers, now, reset=data.new_blocker)
        remaining = dependencies(db, task.id)
        if not remaining:
            raise HTTPException(422, "Blocked tasks need at least one dependency")
        for dep in remaining:
            if dep.waiting_on_id is not None:
                validate_waiting(db, task.project_id, task.owner_id, dep.waiting_on_id)

    if old_status != task.status or data.new_blocker:
        task.status_changed_at = now
    changes = []
    for key, label in [("title", "Task"), ("owner_id", "Owner"), ("status", "Status"), ("due", "Due date")]:
        after = getattr(task, key)
        if before[key] != after:
            old = member_name(db, before[key]) if key == "owner_id" else before[key]
            new = member_name(db, after) if key == "owner_id" else after
            changes.append(change_text(label, old, new))
    if data.new_blocker:
        changes.append("Started a new blocker")
    if changes or old_dependencies != dependency_state(db, task.id):
        task.updated_at = now
    if changes:
        record_activity(db, task, "task.edited", detail="; ".join(changes))


def blocker_read(dep, now=None):
    now = now or utcnow()
    result = s.BlockerRead.model_validate(dep)
    if dep.blocked_since is not None:
        result.blocked_seconds += max(0, (now - dep.blocked_since).total_seconds())
    return result


def task_read(db, task):
    now = utcnow()
    values = {column.name: getattr(task, column.name) for column in Task.__table__.columns}
    values["blocked_seconds"] = max(0, (now - task.blocked_since).total_seconds()) if task.blocked_since else 0
    values["blockers"] = [blocker_read(dep, now) for dep in dependencies(db, task.id)]
    return s.TaskRead(**values)


def decision_read(db, decision):
    deciders = decision_deciders(db, decision)
    ids = [item["id"] for item in deciders if item["id"]]
    by = "team" if not deciders else "former" if not ids else ids[0] if len(deciders) == 1 else ids
    return s.DecisionRead(
        id=decision.id, project_id=decision.project_id, what=decision.what, why=decision.why,
        by=by, by_name=", ".join(item["name"] for item in deciders) if deciders else "The team",
        deciders=deciders,
        created_at=decision.created_at, updated_at=decision.updated_at,
        external_link=decision.external_link,
        attachment=s.AttachmentRead(filename=decision.attachment_name, media_type=decision.attachment_type,
                                    size=decision.attachment_size,
                                    url=f"/api/projects/{decision.project_id}/decisions/{decision.id}/attachment")
        if decision.attachment_key else None,
    )


def decision_deciders(db, decision):
    entries = decision.decided_members or []
    if not entries and (decision.by_member_id or decision.by_name):
        entries = [{"id": str(decision.by_member_id) if decision.by_member_id else None, "name": decision.by_name or "Former member"}]
    result = []
    for entry in entries:
        member = db.get(Member, UUID(entry["id"])) if entry.get("id") else None
        result.append({"id": str(member.id) if member else None, "name": member.name if member else entry["name"]})
    return result


def store_deciders(decision, entries):
    decision.decided_members = entries
    first = entries[0] if entries else None
    decision.by_member_id = UUID(first["id"]) if first and first["id"] else None
    decision.by_name = first["name"] if first else None


def decision_author_state(db, decision):
    return sorted((entry["id"] or "", entry["name"] if not entry["id"] else "") for entry in decision_deciders(db, decision))


def set_decision_author(db, project_id, decision, author):
    if author == "team":
        store_deciders(decision, [])
        return
    ids = author if isinstance(author, list) else [author]
    if len(ids) != len(set(ids)):
        raise HTTPException(422, "Choose each member only once")
    entries = [{"id": str(member.id), "name": member.name} for member in
               [scoped(db, Member, project_id, member_id) for member_id in ids]]
    # Preserve attribution to removed members unless the whole team is selected.
    former = [entry for entry in decision_deciders(db, decision) if entry["id"] is None] if isinstance(author, list) else []
    if not entries and not former:
        raise HTTPException(422, "Choose at least one member or The whole team")
    store_deciders(decision, entries + former)


def preserve_decision_authors(db, project_id, removed_member):
    for decision in db.scalars(select(Decision).where(Decision.project_id == project_id)):
        entries = decision_deciders(db, decision)
        if any(entry["id"] == str(removed_member.id) for entry in entries):
            store_deciders(decision, [{"id": None, "name": removed_member.name} if entry["id"] == str(removed_member.id) else entry for entry in entries])


def project_read(db, project):
    tasks = list(db.scalars(select(Task).where(Task.project_id == project.id).order_by(Task.created_at, Task.id)))
    return s.ProjectRead(
        **s.ProjectSummary.model_validate(project).model_dump(),
        members=list(db.scalars(select(Member).where(Member.project_id == project.id).order_by(Member.created_at, Member.id))),
        tasks=[task_read(db, t) for t in tasks if t.deleted_at is None],
        deleted_tasks=[task_read(db, t) for t in tasks if t.deleted_at is not None],
        decisions=[decision_read(db, d) for d in db.scalars(select(Decision).where(Decision.project_id == project.id)
                                                           .order_by(Decision.created_at.desc(), Decision.id))],
        resources=list(db.scalars(select(Resource).where(Resource.project_id == project.id).order_by(Resource.created_at, Resource.id))),
        activities=list(db.scalars(select(Activity).where(Activity.project_id == project.id)
                                   .order_by(Activity.created_at.desc(), Activity.id.desc()).limit(100))),
    )


def seed_demo(db, project, members):
    """Mirror v9's optional examples, using real timestamps instead of day counters."""
    now = utcnow()
    rows = [
        ("Write the interview guide", 1, "done", 12, None, "", -14),
        ("Draft the problem statement", 0, "done", 9, None, "", -10),
        ("Run four interviews", 2, "done", 6, None, "", -7),
        ("Build the login page", 2, "doing", 1, None, "", 5),
        ("Design the database schema", 3, "doing", 5, None, "", 6),
        ("Connect the login page to the API", 2, "blocked", 2, 3, "Needs the API response format", 7),
        ("Write the usability test script", 1, "todo", 0, None, "", 9),
        ("Write the report introduction", 0, "doing", 1, None, "", 12),
        ("Record the demo video", 0, "todo", 0, None, "", 20),
    ]
    for title, owner, status, days, waiting, need, due_days in rows:
        # v9's modulo assignment can produce a self-blocker with one member.
        # Keep the example task in progress until another teammate exists.
        if status == "blocked" and len(members) == 1:
            status = "doing"
        changed = now - timedelta(days=days)
        task = Task(project_id=project.id, title=title, owner_id=members[owner % len(members)].id,
                    status=status, due=now.date() + timedelta(days=due_days),
                    status_changed_at=changed, updated_at=changed, created_at=now - timedelta(days=30),
                    blocked_since=changed if status == "blocked" else None)
        db.add(task)
        db.flush()
        if status == "blocked":
            dep = add_dependency(db, task, s.BlockerCreate(waiting_on_id=members[waiting % len(members)].id, need=need), changed)
            dep.created_at = dep.updated_at = changed
    for what, why, by, days in [
        ("Use React for the front end", "Two of us already know it, so nobody needs to learn a new tool.", members[0].id, 8),
        ("Weekly sync on Tuesdays at 8 pm", "It is the only slot when all four of us are free.", "team", 11),
        ("All files go in the shared folder, named with the date and a short description", "We lost time last project looking for the latest version.", "team", 13),
    ]:
        decision = Decision(project_id=project.id, what=what, why=why,
                            created_at=now - timedelta(days=days), updated_at=now - timedelta(days=days))
        set_decision_author(db, project.id, decision, by)
        db.add(decision)
    for label, kind in [("Team chat", "Chat"), ("Shared folder", "Files"), ("Code repository", "Code")]:
        db.add(Resource(project_id=project.id, label=label, kind=kind, url=""))
