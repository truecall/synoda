from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends, Request, Response, status
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.api.deps import AuthContext, accessible_workspaces, get_auth, user_settings
from synoda.core.config import get_settings
from synoda.core.crypto import new_csrf_token, new_token, sha256_hex
from synoda.core.database import get_db
from synoda.core.errors import AppError, AppValidationError, AuthRequiredError
from synoda.core.security import hash_password, password_needs_rehash, validate_password_strength, verify_password
from synoda.models import Session, User, utcnow
from synoda.schemas import ChangePasswordRequest, LoginRequest
from synoda.services.audit import add_audit
from synoda.services.presenters import settings_out, user_out, workspace_out

router = APIRouter(prefix="/auth", tags=["auth"])


def _set_session_cookie(response: Response, token: str) -> None:
    cfg = get_settings()
    response.set_cookie(
        key=cfg.session_cookie_name,
        value=token,
        max_age=cfg.session_ttl_hours * 3600,
        httponly=True,
        secure=cfg.cookie_secure,
        samesite="lax",
        path="/",
    )


def _clear_session_cookie(response: Response) -> None:
    cfg = get_settings()
    response.delete_cookie(
        key=cfg.session_cookie_name, path="/", httponly=True, secure=cfg.cookie_secure, samesite="lax"
    )


@router.post("/login")
async def login(
    body: LoginRequest,
    request: Request,
    response: Response,
    db: AsyncSession = Depends(get_db),
) -> dict:
    cfg = get_settings()
    email = str(body.email).strip().lower()
    now = utcnow()
    user = (await db.execute(select(User).where(User.email == email))).scalar_one_or_none()
    generic = AuthRequiredError("INVALID_CREDENTIALS", "Неверный email или пароль.")
    if user is None or user.status != "active":
        raise generic
    if user.locked_until and user.locked_until > now:
        retry = max(1, int((user.locked_until - now).total_seconds()))
        raise AppError(
            429,
            "ACCOUNT_TEMPORARILY_LOCKED",
            "Слишком много неудачных попыток входа. Повторите позже.",
            headers={"Retry-After": str(retry)},
        )
    if not verify_password(user.password_hash, body.password):
        user.failed_login_count = (user.failed_login_count or 0) + 1
        if user.failed_login_count >= cfg.login_max_attempts:
            user.locked_until = now + timedelta(minutes=cfg.login_lock_minutes)
            user.failed_login_count = 0
        await db.commit()
        raise generic
    user.failed_login_count = 0
    user.locked_until = None
    user.last_login_at = now
    if password_needs_rehash(user.password_hash):
        user.password_hash = hash_password(body.password)
    token = new_token(32)
    csrf = new_csrf_token()
    session = Session(
        user_id=user.id,
        token_hash=sha256_hex(token),
        csrf_token=csrf,
        expires_at=now + timedelta(hours=cfg.session_ttl_hours),
        user_agent=(request.headers.get("user-agent") or "")[:300],
    )
    db.add(session)
    await add_audit(db, action="auth.login", object_type="user", actor_id=user.id, object_id=user.id)
    await db.commit()
    _set_session_cookie(response, token)
    response.headers["Cache-Control"] = "no-store"
    workspaces = await accessible_workspaces(db, user)
    settings_row = await user_settings(db, user)
    await db.commit()
    return {
        "user": user_out(user),
        "workspaces": [workspace_out(w) for w in workspaces],
        "settings": settings_out(settings_row),
        "csrf_token": csrf,
        "expires_at": session.expires_at,
    }


@router.post("/logout")
async def logout(
    response: Response,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    auth.session.revoked_at = utcnow()
    await add_audit(
        db,
        action="auth.logout",
        object_type="session",
        actor_id=auth.user.id,
        object_id=auth.session.id,
    )
    await db.commit()
    _clear_session_cookie(response)
    return {"ok": True}


@router.post("/change-password")
async def change_password(
    body: ChangePasswordRequest,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    if not verify_password(auth.user.password_hash, body.old_password):
        raise AppValidationError("Текущий пароль указан неверно.", code="CURRENT_PASSWORD_INVALID")
    problem = validate_password_strength(body.new_password)
    if problem:
        raise AppValidationError(problem, code="PASSWORD_TOO_WEAK")
    auth.user.password_hash = hash_password(body.new_password)
    # Revoke every other active session for this user.
    await db.execute(
        update(Session)
        .where(
            Session.user_id == auth.user.id,
            Session.id != auth.session.id,
            Session.revoked_at.is_(None),
        )
        .values(revoked_at=utcnow())
    )
    auth.session.csrf_token = new_csrf_token()
    await add_audit(
        db,
        action="auth.password_changed",
        object_type="user",
        actor_id=auth.user.id,
        object_id=auth.user.id,
    )
    await db.commit()
    return {"ok": True, "csrf_token": auth.session.csrf_token}


@router.get("/session", status_code=status.HTTP_200_OK)
async def get_session(auth: AuthContext = Depends(get_auth), db: AsyncSession = Depends(get_db)) -> dict:
    row = await user_settings(db, auth.user)
    await db.commit()
    workspaces = await accessible_workspaces(db, auth.user)
    return {
        "user": user_out(auth.user),
        "workspaces": [workspace_out(w) for w in workspaces],
        "settings": settings_out(row),
        "csrf_token": auth.session.csrf_token,
    }
