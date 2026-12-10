"""Password hashing, member-specific invitations and project-scoped sessions."""

import hashlib
import hmac
import secrets
from datetime import timedelta
from uuid import UUID

from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.core.config import get_settings
from app.models import Member, MemberSession, Project, utcnow


SESSION_SECONDS = 7 * 24 * 60 * 60
SESSION_EXPIRED_MESSAGE = "Your session expired due to inactivity. Please sign in again."


def hash_password(password):
    salt = secrets.token_hex(16)
    digest = hashlib.scrypt(password.encode(), salt=salt.encode(), n=32768, r=8, p=1, maxmem=64*1024*1024).hex()
    return salt + ":" + digest


def verify_password(password, stored):
    if not stored:
        return False
    salt, expected = stored.split(":", 1)
    actual = hashlib.scrypt(password.encode(), salt=salt.encode(), n=32768, r=8, p=1, maxmem=64*1024*1024).hex()
    return hmac.compare_digest(actual, expected)


def issue_invitation(member):
    if member.password_hash is not None:
        raise HTTPException(409, "This member is already active; sign in with their name and password")
    token = secrets.token_urlsafe(32)
    member.invite_token_hash = token_hash(token)
    return token


def cookie_name(project_id):
    return "groupflow_session_" + project_id.hex


def token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def session_member(db, request, project_id, *, lock=False):
    token = request.cookies.get(cookie_name(project_id))
    if not token:
        return None
    if lock:
        session = db.scalar(select(MemberSession).where(MemberSession.token_hash == token_hash(token)).with_for_update())
    else:
        session = db.get(MemberSession, token_hash(token))
    if not session:
        return None
    now = utcnow()
    if session.last_activity_at + timedelta(seconds=get_settings().session_idle_seconds) <= now:
        request.state.session_expired = True
        return None
    if session.expires_at <= now:
        return None
    member = db.get(Member, session.member_id)
    request.state.member_session = session
    return member if member and member.project_id == project_id and member.password_hash else None


def session_headers(response, session):
    deadline = min(session.expires_at, session.last_activity_at + timedelta(seconds=get_settings().session_idle_seconds))
    response.headers["X-Session-Expires-At"] = deadline.isoformat()
    response.headers["X-Session-Server-Time"] = utcnow().isoformat()
    response.headers["Cache-Control"] = "no-store"


def revoke_session(db, request, project_id):
    token = request.cookies.get(cookie_name(project_id))
    if token:
        db.execute(delete(MemberSession).where(MemberSession.token_hash == token_hash(token)))


def start_session(db, request, response, member):
    revoke_session(db, request, member.project_id)
    db.execute(delete(MemberSession).where(MemberSession.expires_at <= utcnow()))
    token = secrets.token_urlsafe(32)
    now = utcnow()
    session = MemberSession(token_hash=token_hash(token), member_id=member.id,
                            expires_at=now + timedelta(seconds=SESSION_SECONDS), last_activity_at=now)
    db.add(session)
    response.set_cookie(cookie_name(member.project_id), token, max_age=SESSION_SECONDS,
                        httponly=True, secure=request.url.scheme == "https", samesite="strict",
                        path=f"/api/projects/{member.project_id}")
    session_headers(response, session)


def same_origin(request: Request):
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        origin = request.headers.get("origin")
        if origin and origin != str(request.base_url).rstrip("/"):
            raise HTTPException(403, "Requests must come from the same origin")


def require_project(project_id: UUID, db: Session = Depends(get_db)):
    if db.get(Project, project_id) is None:
        raise HTTPException(404, "Project not found")


def require_editor(request: Request, db: Session = Depends(get_db)):
    """Protect every project mutation, independent of frontend controls."""
    same_origin(request)
    if request.method in {"GET", "HEAD", "OPTIONS"} or "project_id" not in request.path_params:
        return
    try:
        project_id = UUID(str(request.path_params["project_id"]))
    except ValueError:
        raise HTTPException(422, "Invalid project ID") from None
    require_project(project_id, db)
    actor = session_member(db, request, project_id)
    if actor is None:
        detail = SESSION_EXPIRED_MESSAGE if getattr(request.state, "session_expired", False) else "Sign in with your name and password before making changes"
        raise HTTPException(401, detail)
    if request.headers.get("x-viewing-member") != str(actor.id):
        raise HTTPException(403, "Other member views are read-only. Return to your own view to make changes.")
    db.info["actor"] = actor
