from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.api.deps import AuthContext, get_auth, get_workspace
from synoda.core.database import get_db
from synoda.core.errors import NotFoundError
from synoda.models import Notification, Workspace, utcnow
from synoda.services.presenters import notification_out

router = APIRouter(prefix="/notifications", tags=["notifications"])


@router.get("")
async def list_notifications(
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
    limit: int = Query(default=40, ge=1, le=200),
    include_suppressed: bool = Query(default=False),
) -> dict:
    conditions = [Notification.workspace_id == workspace.id, Notification.user_id == auth.user.id]
    if not include_suppressed:
        conditions.append(Notification.status != "suppressed")
    rows = list(
        (
            await db.execute(
                select(Notification).where(*conditions).order_by(Notification.created_at.desc()).limit(limit)
            )
        ).scalars()
    )
    unread = int(
        (
            await db.execute(
                select(func.count(Notification.id)).where(
                    Notification.workspace_id == workspace.id,
                    Notification.user_id == auth.user.id,
                    Notification.status != "suppressed",
                    Notification.read_at.is_(None),
                )
            )
        ).scalar_one()
    )
    return {"items": [notification_out(note) for note in rows], "unread_count": unread}


@router.post("/{notification_id}/read")
async def read_notification(
    notification_id: uuid.UUID,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    note = await db.get(Notification, notification_id)
    if note is None or note.user_id != auth.user.id:
        raise NotFoundError("Уведомление")
    if note.read_at is None:
        note.read_at = utcnow()
        await db.commit()
    return {"notification": notification_out(note)}


@router.post("/read-all")
async def read_all_notifications(
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    now = utcnow()
    result = await db.execute(
        update(Notification)
        .where(
            Notification.workspace_id == workspace.id,
            Notification.user_id == auth.user.id,
            Notification.read_at.is_(None),
            Notification.status != "suppressed",
        )
        .values(read_at=now)
        .returning(Notification.id)
    )
    count = len(result.all())
    await db.commit()
    return {"ok": True, "updated": count}
