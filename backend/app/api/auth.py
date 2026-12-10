from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import auth, schemas as s, services as svc
from app.db.session import get_db
from app.models import Member, utcnow


router = APIRouter(prefix="/api/projects/{project_id}/auth", tags=["member login"],
                   dependencies=[Depends(auth.same_origin), Depends(auth.require_project)])


@router.get("/session", response_model=s.SessionRead)
def get_session(project_id: UUID, request: Request, response: Response, db: Session = Depends(get_db)):
    response.headers["Cache-Control"] = "no-store"
    member = auth.session_member(db, request, project_id)
    if getattr(request.state, "session_expired", False):
        raise HTTPException(401, auth.SESSION_EXPIRED_MESSAGE)
    if member:
        auth.session_headers(response, request.state.member_session)
    return {"member": member}


@router.post("/activity", response_model=s.SessionRead)
def record_activity(project_id: UUID, request: Request, response: Response, db: Session = Depends(get_db)):
    """Called only for user interactions; ordinary requests never extend a session."""
    member = auth.session_member(db, request, project_id, lock=True)
    if not member:
        detail = auth.SESSION_EXPIRED_MESSAGE if getattr(request.state, "session_expired", False) else "Sign in with your name and password before making changes"
        raise HTTPException(401, detail)
    session = request.state.member_session
    session.last_activity_at = utcnow()
    svc.commit(db)
    auth.session_headers(response, session)
    return {"member": member}


@router.post("/login", response_model=s.SessionRead)
def login(project_id: UUID, data: s.MemberLogin, request: Request, response: Response, db: Session = Depends(get_db)):
    member = db.scalar(select(Member).where(Member.project_id == project_id, func.lower(Member.name) == data.name.lower()))
    if not member or not auth.verify_password(data.password, member.password_hash):
        raise HTTPException(401, "Invalid name or password. Pending members must activate their invitation first.")
    auth.start_session(db, request, response, member)
    svc.commit(db)
    return {"member": member}


def invited_member(db, project_id, token, *, lock=False):
    query = select(Member).where(Member.project_id == project_id,
                                 Member.invite_token_hash == auth.token_hash(token), Member.password_hash.is_(None))
    if lock:
        query = query.with_for_update()
    member = db.scalar(query)
    if member is None:
        raise HTTPException(410, "This invitation is no longer valid. Ask a signed-in teammate for a new link.")
    return member


@router.post("/invitation", response_model=s.InvitationRead)
def inspect_invitation(project_id: UUID, data: s.InvitationToken, response: Response, db: Session = Depends(get_db)):
    member = invited_member(db, project_id, data.token)
    project = svc.project_or_404(db, project_id)
    response.headers["Cache-Control"] = "no-store"
    return {"member": member, "project_name": project.name}


@router.post("/activate", response_model=s.SessionRead)
def activate(project_id: UUID, data: s.MemberActivation, request: Request, response: Response, db: Session = Depends(get_db)):
    member = invited_member(db, project_id, data.token, lock=True)
    member.password_hash = auth.hash_password(data.password)
    member.invite_token_hash = None
    svc.project_activity(db, project_id, "member.activated", member.name, "Activated membership through an invitation", actor=member)
    auth.start_session(db, request, response, member)
    svc.commit(db)
    return {"member": member}


@router.post("/logout", status_code=204)
def logout(project_id: UUID, request: Request, db: Session = Depends(get_db)):
    auth.revoke_session(db, request, project_id)
    svc.commit(db)
    response = Response(status_code=204)
    response.delete_cookie(auth.cookie_name(project_id), path=f"/api/projects/{project_id}")
    return response
