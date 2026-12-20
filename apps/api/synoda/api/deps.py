from __future__ import annotations

import uuid
from dataclasses import dataclass
from datetime import UTC, datetime

from fastapi import Depends, Header, Query, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.core.config import get_settings
from synoda.core.crypto import sha256_hex
from synoda.core.database import get_db
from synoda.core.errors import AppError, AuthRequiredError, NotFoundError
from synoda.core.security import constant_time_equals
from synoda.models import Session, User, UserSettings, Workspace, WorkspaceMember


@dataclass
class AuthContext:
    user: User
    session: Session


def _unauthorized() -> AuthRequiredError:
    return AuthRequiredError()


async def get_auth(
    request: Request,
    db: AsyncSession = Depends(get_db),
    x_csrf_token: str | None = Header(default=None, alias="X-CSRF-Token"),
) -> AuthContext:
    settings = get_settings()
    raw = request.cookies.get(settings.session_cookie_name)
    if not raw:
        raise _unauthorized()
    token_hash = sha256_hex(raw)
    now = datetime.now(UTC)
    result = await db.execute(
        select(Session, User)
        .join(User, Session.user_id == User.id)
        .where(
            Session.token_hash == token_hash,
            Session.revoked_at.is_(None),
            Session.expires_at > now,
            User.status == "active",
        )
    )
    row = result.first()
    if row is None:
        raise _unauthorized()
    session, user = row
    if request.method.upper() not in {"GET", "HEAD", "OPTIONS"} and (
        not x_csrf_token or not constant_time_equals(x_csrf_token, session.csrf_token)
    ):
        raise AppError(403, "CSRF_INVALID", "Недействительный CSRF-токен. Обновите страницу и повторите действие.")
    return AuthContext(user=user, session=session)


async def user_settings(db: AsyncSession, user: User) -> UserSettings:
    settings = await db.get(UserSettings, user.id)
    if settings is None:
        settings = UserSettings(user_id=user.id)
        db.add(settings)
        await db.flush()
    return settings


async def accessible_workspaces(db: AsyncSession, user: User) -> list[Workspace]:
    result = await db.execute(
        select(Workspace)
        .join(WorkspaceMember, WorkspaceMember.workspace_id == Workspace.id)
        .where(
            WorkspaceMember.user_id == user.id,
            Workspace.status == "active",
        )
        .order_by(Workspace.created_at.asc())
    )
    return list(result.scalars().all())


async def ensure_workspace_access(db: AsyncSession, user: User, workspace_id: uuid.UUID) -> Workspace:
    result = await db.execute(
        select(Workspace)
        .join(WorkspaceMember, WorkspaceMember.workspace_id == Workspace.id)
        .where(
            Workspace.id == workspace_id,
            WorkspaceMember.user_id == user.id,
            Workspace.status == "active",
        )
    )
    workspace = result.scalar_one_or_none()
    if workspace is None:
        # Deliberately 404 rather than 403: do not reveal that another workspace exists.
        raise NotFoundError("Рабочее пространство")
    return workspace


async def get_workspace(
    workspace_id: uuid.UUID = Query(..., description="Рабочее пространство"),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> Workspace:
    return await ensure_workspace_access(db, auth.user, workspace_id)


async def get_workspace_ids(
    auth: AuthContext = Depends(get_auth), db: AsyncSession = Depends(get_db)
) -> set[uuid.UUID]:
    workspaces = await accessible_workspaces(db, auth.user)
    return {workspace.id for workspace in workspaces}
