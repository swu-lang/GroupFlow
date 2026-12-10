from uuid import UUID

from fastapi import APIRouter, Depends, File, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import func, select, update
from sqlalchemy.orm import Session

from app import schemas as s
from app import services as svc
from app import auth
from app import attachments as files
from app.db.session import get_db
from app.models import Activity, BlockerDependency, Decision, Member, Project, Resource, Task, utcnow


router = APIRouter(prefix="/api/projects", tags=["projects"], dependencies=[Depends(auth.require_editor)])


@router.post("", response_model=s.ProjectCreated, status_code=201)
def create_project(data: s.ProjectCreate, request: Request, response: Response, db: Session = Depends(get_db)):
    project = Project(name=data.name, deadline=data.deadline, agreement=data.agreement)
    db.add(project)
    db.flush()
    creator = Member(project_id=project.id, name=data.creator_name, color=s.PALETTE[0],
                     password_hash=auth.hash_password(data.password))
    members = [creator] + [Member(project_id=project.id, name=name, color=s.PALETTE[(i+1) % len(s.PALETTE)])
                           for i, name in enumerate(data.members)]
    db.add_all(members)
    db.flush()
    if data.demo:
        svc.seed_demo(db, project, members)
    svc.project_activity(db, project.id, "project.created", project.name, f"Deadline: {project.deadline}", actor=creator)
    for member in members[1:]:
        svc.project_activity(db, project.id, "member.added", member.name, "Pending member", actor=creator)
    auth.start_session(db, request, response, creator)
    svc.commit(db)
    return s.ProjectCreated(**svc.project_read(db, project).model_dump(), authenticated_member=creator)


@router.get("", response_model=list[s.ProjectSummary])
def list_projects(db: Session = Depends(get_db)):
    return list(db.scalars(select(Project).order_by(Project.created_at.desc(), Project.id)))


@router.get("/{project_id}", response_model=s.ProjectRead)
def get_project(project_id: UUID, db: Session = Depends(get_db)):
    return svc.project_read(db, svc.project_or_404(db, project_id))


@router.patch("/{project_id}", response_model=s.ProjectRead)
def edit_project(project_id: UUID, data: s.ProjectPatch, db: Session = Depends(get_db)):
    project = svc.project_or_404(db, project_id)
    for key, value in data.model_dump(exclude_unset=True).items():
        before = getattr(project, key)
        if before == value:
            continue
        setattr(project, key, value)
        action, label = {"name": ("project.renamed", "Project name"),
                         "deadline": ("project.deadline_changed", "Deadline"),
                         "agreement": ("project.agreement_changed", "Team agreement")}[key]
        svc.project_activity(db, project.id, action, project.name, svc.change_text(label, before, value))
    svc.commit(db)
    return svc.project_read(db, project)


@router.delete("/{project_id}", status_code=204)
def delete_project(project_id: UUID, db: Session = Depends(get_db)):
    project = svc.project_or_404(db, project_id)
    keys = list(db.scalars(select(Decision.attachment_key).where(Decision.project_id == project_id, Decision.attachment_key.is_not(None))))
    db.delete(project)
    svc.commit(db)
    for key in keys:
        files.remove_file(key)
    return Response(status_code=204)


@router.get("/{project_id}/members", response_model=list[s.MemberRead], tags=["members"])
def list_members(project_id: UUID, db: Session = Depends(get_db)):
    svc.project_or_404(db, project_id)
    return list(db.scalars(select(Member).where(Member.project_id == project_id).order_by(Member.created_at, Member.id)))


@router.post("/{project_id}/members", response_model=s.MemberRead, status_code=201, tags=["members"])
def add_member(project_id: UUID, data: s.MemberCreate, response: Response, db: Session = Depends(get_db)):
    svc.project_or_404(db, project_id)
    count = db.scalar(select(func.count()).select_from(Member).where(Member.project_id == project_id))
    member = Member(project_id=project_id, name=data.name, color=data.color or s.PALETTE[count % len(s.PALETTE)])
    db.add(member)
    svc.project_activity(db, project_id, "member.added", member.name, "Pending member")
    svc.commit(db)
    response.headers["Cache-Control"] = "no-store"
    return member


@router.post("/{project_id}/members/{member_id}/invite", response_model=s.InvitationCreated, tags=["members"])
def create_invitation(project_id: UUID, member_id: UUID, response: Response, db: Session = Depends(get_db)):
    member = db.scalar(select(Member).where(Member.id == member_id, Member.project_id == project_id).with_for_update())
    if member is None:
        raise HTTPException(404, "Member not found in this project")
    token = auth.issue_invitation(member)
    svc.commit(db)
    response.headers["Cache-Control"] = "no-store"
    return {"member": member, "token": token}


@router.get("/{project_id}/members/{member_id}", response_model=s.MemberRead, tags=["members"])
def get_member(project_id: UUID, member_id: UUID, db: Session = Depends(get_db)):
    return svc.scoped(db, Member, project_id, member_id)


@router.patch("/{project_id}/members/{member_id}", response_model=s.MemberRead, tags=["members"])
def edit_member(project_id: UUID, member_id: UUID, data: s.MemberPatch, db: Session = Depends(get_db)):
    member = svc.scoped(db, Member, project_id, member_id)
    changes = []
    for key, value in data.model_dump(exclude_unset=True).items():
        if getattr(member, key) != value:
            changes.append(svc.change_text(key.capitalize(), getattr(member, key), value))
        setattr(member, key, value)
    if changes:
        svc.project_activity(db, project_id, "member.edited", member.name, "; ".join(changes))
    svc.commit(db)
    return member


@router.delete("/{project_id}/members/{member_id}", status_code=204, tags=["members"])
def remove_member(project_id: UUID, member_id: UUID, reassign_to: UUID = Query(...), db: Session = Depends(get_db)):
    member = svc.scoped(db, Member, project_id, member_id)
    count = db.scalar(select(func.count()).select_from(Member).where(Member.project_id == project_id))
    if count <= 1:
        raise HTTPException(409, "A project must retain at least one member")
    if member.password_hash and db.scalar(select(func.count()).select_from(Member).where(
        Member.project_id == project_id, Member.password_hash.is_not(None))) <= 1:
        raise HTTPException(409, "Activate another member before removing the last active member")
    recipient = svc.scoped(db, Member, project_id, reassign_to)
    if reassign_to == member_id:
        raise HTTPException(422, "Choose another member to receive the tasks")
    transferred = list(db.scalars(select(Task).where(Task.project_id == project_id, Task.owner_id == member_id)))
    svc.project_activity(db, project_id, "member.removed", member.name,
                         f"Reassigned {len(transferred)} task(s) to {recipient.name}. Affected dependencies remain unassigned.")
    for task in transferred:
        svc.record_activity(db, task, "task.reassigned", detail=svc.change_text("Owner", member.name, recipient.name)
                            + (" (deleted task)" if task.deleted_at else ""))
    # All changes are one transaction, including tasks in the trash.
    db.execute(update(Task).where(Task.project_id == project_id, Task.owner_id == member_id).values(owner_id=reassign_to))
    db.execute(update(BlockerDependency).where(BlockerDependency.waiting_on_id == member_id).values(waiting_on_id=None))
    svc.preserve_decision_authors(db, project_id, member)
    # Reassignment can make an existing dependency point at its own new owner.
    # Keep that dependency visible and unassigned as well.
    owned_ids = select(Task.id).where(Task.project_id == project_id, Task.owner_id == reassign_to)
    db.execute(update(BlockerDependency).where(BlockerDependency.task_id.in_(owned_ids),
                                              BlockerDependency.waiting_on_id == reassign_to).values(waiting_on_id=None))
    db.delete(member)
    svc.commit(db)
    return Response(status_code=204)


@router.get("/{project_id}/tasks", response_model=list[s.TaskRead], tags=["tasks"])
def list_tasks(project_id: UUID, deleted: bool = False, status: s.TaskStatus | None = None,
               owner_id: UUID | None = None, waiting_on_id: UUID | None = None,
               db: Session = Depends(get_db)):
    svc.project_or_404(db, project_id)
    query = select(Task).where(Task.project_id == project_id,
                               Task.deleted_at.is_not(None) if deleted else Task.deleted_at.is_(None))
    if status is not None:
        query = query.where(Task.status == status)
    if owner_id is not None:
        svc.scoped(db, Member, project_id, owner_id)
        query = query.where(Task.owner_id == owner_id)
    if waiting_on_id is not None:
        svc.scoped(db, Member, project_id, waiting_on_id)
        query = query.where(select(BlockerDependency.id).where(
            BlockerDependency.task_id == Task.id, BlockerDependency.waiting_on_id == waiting_on_id,
            BlockerDependency.resolved.is_(False)).exists())
    return [svc.task_read(db, t) for t in db.scalars(query.order_by(Task.created_at, Task.id))]


@router.post("/{project_id}/tasks", response_model=s.TaskRead, status_code=201, tags=["tasks"])
def create_task(project_id: UUID, data: s.TaskCreate, db: Session = Depends(get_db)):
    svc.project_or_404(db, project_id)
    svc.scoped(db, Member, project_id, data.owner_id)
    if data.status == "blocked" and not data.blockers:
        raise HTTPException(422, "Blocked tasks need at least one dependency")
    if data.status != "blocked" and data.blockers:
        raise HTTPException(422, "Only blocked tasks can have dependencies")
    now = utcnow()
    task = Task(project_id=project_id, title=data.title, owner_id=data.owner_id,
                status=data.status, due=data.due, status_changed_at=now,
                blocked_since=now if data.status == "blocked" else None)
    db.add(task)
    db.flush()
    svc.record_activity(db, task, "task.created")
    for dep in data.blockers:
        svc.add_dependency(db, task, dep, now)
    svc.commit(db)
    return svc.task_read(db, task)


@router.get("/{project_id}/tasks/{task_id}", response_model=s.TaskRead, tags=["tasks"])
def get_task(project_id: UUID, task_id: UUID, db: Session = Depends(get_db)):
    return svc.task_read(db, svc.task_or_404(db, project_id, task_id))


@router.patch("/{project_id}/tasks/{task_id}", response_model=s.TaskRead, tags=["tasks"])
def edit_task(project_id: UUID, task_id: UUID, data: s.TaskPatch, db: Session = Depends(get_db)):
    task = svc.task_or_404(db, project_id, task_id, editable=True)
    svc.update_task(db, task, data)
    svc.commit(db)
    return svc.task_read(db, task)


@router.delete("/{project_id}/tasks/{task_id}", status_code=204, tags=["tasks"])
def delete_task(project_id: UUID, task_id: UUID, db: Session = Depends(get_db)):
    task = svc.task_or_404(db, project_id, task_id)
    if task.deleted_at is None:
        task.deleted_at = utcnow()
        svc.record_activity(db, task, "task.deleted")
    svc.commit(db)
    return Response(status_code=204)


@router.post("/{project_id}/tasks/{task_id}/restore", response_model=s.TaskRead, tags=["tasks"])
def restore_task(project_id: UUID, task_id: UUID, db: Session = Depends(get_db)):
    task = svc.task_or_404(db, project_id, task_id)
    if task.deleted_at is not None:
        task.deleted_at = None
        svc.record_activity(db, task, "task.restored")
    svc.commit(db)
    return svc.task_read(db, task)


def editable_blocked_task(db, project_id, task_id):
    task = svc.task_or_404(db, project_id, task_id, editable=True)
    if task.status != "blocked":
        raise HTTPException(409, "Dependencies can only be edited on blocked tasks")
    return task


def dependency_or_404(db, task_id, dependency_id):
    dep = db.get(BlockerDependency, dependency_id)
    if dep is None or dep.task_id != task_id:
        raise HTTPException(404, "Dependency not found in this task")
    return dep


@router.get("/{project_id}/tasks/{task_id}/blockers", response_model=list[s.BlockerRead], tags=["blockers"])
def list_blockers(project_id: UUID, task_id: UUID, db: Session = Depends(get_db)):
    svc.task_or_404(db, project_id, task_id)
    return [svc.blocker_read(dep) for dep in svc.dependencies(db, task_id)]


@router.post("/{project_id}/tasks/{task_id}/blockers", response_model=s.BlockerRead, status_code=201, tags=["blockers"])
def add_blocker(project_id: UUID, task_id: UUID, data: s.BlockerCreate, db: Session = Depends(get_db)):
    task = editable_blocked_task(db, project_id, task_id)
    now = utcnow()
    dep = svc.add_dependency(db, task, data, now)
    task.updated_at = now
    svc.commit(db)
    return svc.blocker_read(dep)


@router.get("/{project_id}/tasks/{task_id}/blockers/{dependency_id}", response_model=s.BlockerRead, tags=["blockers"])
def get_blocker(project_id: UUID, task_id: UUID, dependency_id: UUID, db: Session = Depends(get_db)):
    svc.task_or_404(db, project_id, task_id)
    return svc.blocker_read(dependency_or_404(db, task_id, dependency_id))


@router.patch("/{project_id}/tasks/{task_id}/blockers/{dependency_id}", response_model=s.BlockerRead, tags=["blockers"])
def edit_blocker(project_id: UUID, task_id: UUID, dependency_id: UUID, data: s.BlockerPatch, db: Session = Depends(get_db)):
    task = editable_blocked_task(db, project_id, task_id)
    dep = dependency_or_404(db, task_id, dependency_id)
    changes = []
    if data.waiting_on_id is not None:
        svc.validate_waiting(db, project_id, task.owner_id, data.waiting_on_id)
        if dep.waiting_on_id != data.waiting_on_id:
            changes.append(svc.change_text("Waiting on", svc.member_name(db, dep.waiting_on_id), svc.member_name(db, data.waiting_on_id)))
        dep.waiting_on_id = data.waiting_on_id
    if data.need is not None:
        if dep.need != data.need:
            changes.append(svc.change_text("Need", dep.need, data.need))
        dep.need = data.need
    if changes:
        svc.record_activity(db, task, "blocker.edited", dep, detail="; ".join(changes))
    now = utcnow()
    if data.resolved is not None:
        svc.set_resolution(db, task, dep, data.resolved, now)
    task.updated_at = now
    svc.commit(db)
    return svc.blocker_read(dep)


@router.delete("/{project_id}/tasks/{task_id}/blockers/{dependency_id}", status_code=204, tags=["blockers"])
def remove_blocker(project_id: UUID, task_id: UUID, dependency_id: UUID, db: Session = Depends(get_db)):
    task = editable_blocked_task(db, project_id, task_id)
    dep = dependency_or_404(db, task_id, dependency_id)
    if len(svc.dependencies(db, task_id)) <= 1:
        raise HTTPException(409, "Unblock the task or replace its last dependency")
    db.delete(dep)
    svc.record_activity(db, task, "blocker.removed", dep)
    task.updated_at = utcnow()
    svc.commit(db)
    return Response(status_code=204)


@router.get("/{project_id}/decisions", response_model=list[s.DecisionRead], tags=["decisions"])
def list_decisions(project_id: UUID, q: str = "", db: Session = Depends(get_db)):
    svc.project_or_404(db, project_id)
    query = select(Decision).where(Decision.project_id == project_id)
    if q.strip():
        query = query.where((Decision.what + " " + Decision.why).icontains(q.strip(), autoescape=True))
    return [svc.decision_read(db, d) for d in db.scalars(query.order_by(Decision.created_at.desc(), Decision.id))]


@router.post("/{project_id}/decisions", response_model=s.DecisionRead, status_code=201, tags=["decisions"])
def create_decision(project_id: UUID, data: s.DecisionCreate, db: Session = Depends(get_db)):
    svc.project_or_404(db, project_id)
    decision = Decision(project_id=project_id, what=data.what, why=data.why, external_link=data.external_link)
    svc.set_decision_author(db, project_id, decision, data.by)
    db.add(decision)
    svc.project_activity(db, project_id, "decision.created", decision.what,
                         "Decided by: " + (", ".join(entry["name"] for entry in svc.decision_deciders(db, decision)) or "The team"))
    svc.commit(db)
    return svc.decision_read(db, decision)


@router.get("/{project_id}/decisions/{decision_id}", response_model=s.DecisionRead, tags=["decisions"])
def get_decision(project_id: UUID, decision_id: UUID, db: Session = Depends(get_db)):
    return svc.decision_read(db, svc.scoped(db, Decision, project_id, decision_id))


@router.patch("/{project_id}/decisions/{decision_id}", response_model=s.DecisionRead, tags=["decisions"])
def edit_decision(project_id: UUID, decision_id: UUID, data: s.DecisionPatch, db: Session = Depends(get_db)):
    decision = svc.scoped(db, Decision, project_id, decision_id)
    changes = []
    old_author = svc.decision_author_state(db, decision)
    old_author_name = svc.decision_read(db, decision).by_name
    for key, value in data.model_dump(exclude_unset=True, exclude={"by"}).items():
        if getattr(decision, key) != value:
            changes.append(svc.change_text({"what": "Decision", "why": "Reason", "external_link": "External link"}[key], getattr(decision, key), value))
        setattr(decision, key, value)
    if data.by is not None:
        svc.set_decision_author(db, project_id, decision, data.by)
    if old_author != svc.decision_author_state(db, decision):
        changes.append(svc.change_text("Decided by", old_author_name, svc.decision_read(db, decision).by_name))
    if changes:
        svc.project_activity(db, project_id, "decision.edited", decision.what, "; ".join(changes))
    svc.commit(db)
    return svc.decision_read(db, decision)


@router.delete("/{project_id}/decisions/{decision_id}", status_code=204, tags=["decisions"])
def delete_decision(project_id: UUID, decision_id: UUID, db: Session = Depends(get_db)):
    decision = files.decision_for_update(db, project_id, decision_id)
    svc.project_activity(db, project_id, "decision.deleted", decision.what)
    key = decision.attachment_key
    db.delete(decision)
    svc.commit(db)
    files.remove_file(key)
    return Response(status_code=204)


@router.put("/{project_id}/decisions/{decision_id}/attachment", response_model=s.DecisionRead, tags=["decisions"])
def upload_decision_attachment(project_id: UUID, decision_id: UUID, file: UploadFile = File(...), db: Session = Depends(get_db)):
    decision = files.decision_for_update(db, project_id, decision_id)
    try:
        data = file.file.read(files.MAX_SIZE + 1)
        name, suffix, media_type = files.validate_file(file.filename, data)
    finally:
        file.file.close()
    old_key, old_name = decision.attachment_key, decision.attachment_name
    new_key = files.write_file(suffix, data)
    try:
        decision.attachment_key = new_key
        decision.attachment_name = name
        decision.attachment_type = media_type
        decision.attachment_size = len(data)
        svc.project_activity(db, project_id, "decision.attachment_replaced" if old_key else "decision.attachment_added",
                             decision.what, svc.change_text("Attachment", old_name, name))
        svc.commit(db)
    except Exception:
        db.rollback()
        files.remove_file(new_key)
        raise
    files.remove_file(old_key)
    return svc.decision_read(db, decision)


@router.get("/{project_id}/decisions/{decision_id}/attachment", tags=["decisions"])
def get_decision_attachment(project_id: UUID, decision_id: UUID, download: bool = False, db: Session = Depends(get_db)):
    decision = svc.scoped(db, Decision, project_id, decision_id)
    if not decision.attachment_key or not files.file_path(decision.attachment_key).is_file():
        raise HTTPException(404, "Attachment not found")
    return FileResponse(files.file_path(decision.attachment_key), media_type=decision.attachment_type,
                        filename=decision.attachment_name, content_disposition_type="attachment" if download else "inline",
                        headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "no-store",
                                 "Content-Security-Policy": "default-src 'none'; sandbox"})


@router.delete("/{project_id}/decisions/{decision_id}/attachment", status_code=204, tags=["decisions"])
def remove_decision_attachment(project_id: UUID, decision_id: UUID, db: Session = Depends(get_db)):
    decision = files.decision_for_update(db, project_id, decision_id)
    key = decision.attachment_key
    if key:
        svc.project_activity(db, project_id, "decision.attachment_removed", decision.what, decision.attachment_name)
        decision.attachment_key = decision.attachment_name = decision.attachment_type = decision.attachment_size = None
        svc.commit(db)
        files.remove_file(key)
    return Response(status_code=204)


@router.get("/{project_id}/resources", response_model=list[s.ResourceRead], tags=["resources"])
def list_resources(project_id: UUID, db: Session = Depends(get_db)):
    svc.project_or_404(db, project_id)
    return list(db.scalars(select(Resource).where(Resource.project_id == project_id).order_by(Resource.created_at, Resource.id)))


@router.post("/{project_id}/resources", response_model=s.ResourceRead, status_code=201, tags=["resources"])
def create_resource(project_id: UUID, data: s.ResourceCreate, db: Session = Depends(get_db)):
    svc.project_or_404(db, project_id)
    resource = Resource(project_id=project_id, **data.model_dump())
    db.add(resource)
    svc.project_activity(db, project_id, "resource.created", resource.label, f"Type: {resource.kind}; URL: {resource.url or 'None'}")
    svc.commit(db)
    return resource


@router.get("/{project_id}/resources/{resource_id}", response_model=s.ResourceRead, tags=["resources"])
def get_resource(project_id: UUID, resource_id: UUID, db: Session = Depends(get_db)):
    return svc.scoped(db, Resource, project_id, resource_id)


@router.patch("/{project_id}/resources/{resource_id}", response_model=s.ResourceRead, tags=["resources"])
def edit_resource(project_id: UUID, resource_id: UUID, data: s.ResourcePatch, db: Session = Depends(get_db)):
    resource = svc.scoped(db, Resource, project_id, resource_id)
    changes = []
    for key, value in data.model_dump(exclude_unset=True).items():
        if getattr(resource, key) != value:
            changes.append(svc.change_text({"label": "Name", "url": "URL", "kind": "Type"}[key], getattr(resource, key), value))
        setattr(resource, key, value)
    if changes:
        svc.project_activity(db, project_id, "resource.edited", resource.label, "; ".join(changes))
    svc.commit(db)
    return resource


@router.delete("/{project_id}/resources/{resource_id}", status_code=204, tags=["resources"])
def delete_resource(project_id: UUID, resource_id: UUID, db: Session = Depends(get_db)):
    resource = svc.scoped(db, Resource, project_id, resource_id)
    svc.project_activity(db, project_id, "resource.deleted", resource.label)
    db.delete(resource)
    svc.commit(db)
    return Response(status_code=204)


@router.get("/{project_id}/activities", response_model=list[s.ActivityRead], tags=["activity"])
def list_activities(project_id: UUID, limit: int = Query(100, ge=1, le=500), db: Session = Depends(get_db)):
    svc.project_or_404(db, project_id)
    return list(db.scalars(select(Activity).where(Activity.project_id == project_id)
                           .order_by(Activity.created_at.desc(), Activity.id.desc()).limit(limit)))
