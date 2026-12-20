from __future__ import annotations

from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.api.deps import AuthContext, get_auth, get_workspace
from synoda.core.database import get_db
from synoda.core.errors import AppValidationError
from synoda.models import CalendarEvent, Workspace, utcnow
from synoda.services.presenters import calendar_out

router = APIRouter(prefix="/calendar", tags=["calendar"])


def _ensure_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=UTC)
    return value.astimezone(UTC)


@router.get("")
async def list_calendar(
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
    from_at: datetime | None = Query(default=None, alias="from"),
    to_at: datetime | None = Query(default=None, alias="to"),
    limit: int = Query(default=500, ge=1, le=1000),
) -> dict:
    now = utcnow()
    start = _ensure_utc(from_at) if from_at else now - timedelta(days=7)
    end = _ensure_utc(to_at) if to_at else now + timedelta(days=30)
    if end <= start:
        raise AppValidationError("Параметр to должен быть позже from.")
    if end - start > timedelta(days=366):
        raise AppValidationError("Диапазон календаря ограничен одним годом.")
    rows = list(
        (
            await db.execute(
                select(CalendarEvent)
                .where(
                    CalendarEvent.workspace_id == workspace.id,
                    CalendarEvent.start_at < end,
                    CalendarEvent.end_at > start,
                )
                .order_by(CalendarEvent.start_at.asc(), CalendarEvent.id.asc())
                .limit(limit)
            )
        ).scalars()
    )
    return {"items": [calendar_out(event) for event in rows], "from": start, "to": end}
