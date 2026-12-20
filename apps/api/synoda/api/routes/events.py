from __future__ import annotations

import base64
import binascii
import json
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from fastapi import APIRouter, Depends, Query
from sqlalchemy import and_, or_, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.api.deps import AuthContext, ensure_workspace_access, get_auth, get_workspace
from synoda.core.database import get_db
from synoda.core.errors import AppValidationError, NotFoundError
from synoda.models import Event, EventState, Notification, SourceAccount, Workspace, utcnow
from synoda.schemas import EventArchiveRequest, EventImportantRequest, EventReadRequest, EventSnoozeRequest
from synoda.services.audit import add_audit, publish_change
from synoda.services.presenters import event_out

router = APIRouter(prefix="/events", tags=["events"])

FeedStatus = Literal["inbox", "unread", "read", "archived", "snoozed", "important", "all"]


def encode_cursor(occurred_at: datetime, event_id: uuid.UUID) -> str:
    raw = json.dumps({"o": occurred_at.astimezone(UTC).isoformat(), "id": str(event_id)}).encode()
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def decode_cursor(value: str) -> tuple[datetime, uuid.UUID]:
    try:
        padded = value + "=" * (-len(value) % 4)
        data = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")))
        occurred = datetime.fromisoformat(str(data["o"]).replace("Z", "+00:00"))
        if occurred.tzinfo is None:
            occurred = occurred.replace(tzinfo=UTC)
        return occurred.astimezone(UTC), uuid.UUID(str(data["id"]))
    except (ValueError, KeyError, TypeError, binascii.Error) as exc:
        raise AppValidationError("Некорректный курсор пагинации.", code="INVALID_CURSOR") from exc


@router.get("")
async def list_events(
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
    status: FeedStatus = Query("inbox"),
    priority: str | None = Query(default=None, description="Список priority через запятую"),
    event_type: str | None = Query(default=None, description="Список типов через запятую"),
    source_account_id: uuid.UUID | None = Query(default=None),
    date_from: datetime | None = Query(default=None),
    date_to: datetime | None = Query(default=None),
    q: str | None = Query(default=None, max_length=200),
    cursor: str | None = Query(default=None),
    limit: int = Query(default=30, ge=1, le=100),
) -> dict:
    now = utcnow()
    state_join = and_(EventState.event_id == Event.id, EventState.user_id == auth.user.id)
    stmt = (
        select(Event, EventState, SourceAccount)
        .join(SourceAccount, Event.source_account_id == SourceAccount.id)
        .outerjoin(EventState, state_join)
        .where(Event.workspace_id == workspace.id)
    )
    if status == "inbox":
        stmt = stmt.where(
            EventState.archived_at.is_(None),
            or_(EventState.snoozed_until.is_(None), EventState.snoozed_until <= now),
        )
    elif status == "unread":
        stmt = stmt.where(
            EventState.archived_at.is_(None),
            or_(EventState.snoozed_until.is_(None), EventState.snoozed_until <= now),
            EventState.read_at.is_(None),
        )
    elif status == "read":
        stmt = stmt.where(
            EventState.archived_at.is_(None),
            or_(EventState.snoozed_until.is_(None), EventState.snoozed_until <= now),
            EventState.read_at.is_not(None),
        )
    elif status == "archived":
        stmt = stmt.where(EventState.archived_at.is_not(None))
    elif status == "snoozed":
        stmt = stmt.where(
            EventState.archived_at.is_(None),
            EventState.snoozed_until.is_not(None),
            EventState.snoozed_until > now,
        )
    elif status == "important":
        stmt = stmt.where(EventState.archived_at.is_(None), EventState.marked_important.is_(True))
    if priority:
        priorities = [p.strip() for p in priority.split(",") if p.strip()]
        invalid = [p for p in priorities if p not in {"critical", "high", "normal", "low"}]
        if invalid:
            raise AppValidationError("Недопустимое значение фильтра priority.")
        if priorities:
            stmt = stmt.where(Event.priority.in_(priorities))
    if event_type:
        types = [t.strip() for t in event_type.split(",") if t.strip()]
        if types:
            stmt = stmt.where(Event.event_type.in_(types))
    if source_account_id is not None:
        stmt = stmt.where(Event.source_account_id == source_account_id)
    if date_from is not None:
        stmt = stmt.where(Event.occurred_at >= date_from)
    if date_to is not None:
        stmt = stmt.where(Event.occurred_at <= date_to)
    if q and q.strip():
        pattern = "%" + q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        stmt = stmt.where(
            or_(Event.subject.ilike(pattern, escape="\\"), Event.body_preview.ilike(pattern, escape="\\"))
        )
    if cursor:
        c_occurred, c_id = decode_cursor(cursor)
        stmt = stmt.where(
            or_(
                Event.occurred_at < c_occurred,
                and_(Event.occurred_at == c_occurred, Event.id < c_id),
            )
        )
    stmt = stmt.order_by(Event.occurred_at.desc(), Event.id.desc()).limit(limit + 1)
    rows = list((await db.execute(stmt)).all())
    has_more = len(rows) > limit
    rows = rows[:limit]
    next_cursor = encode_cursor(rows[-1][0].occurred_at, rows[-1][0].id) if has_more and rows else None
    return {
        "items": [event_out(event, account=account, state=state) for event, state, account in rows],
        "next_cursor": next_cursor,
        "has_more": has_more,
        "workspace_id": str(workspace.id),
    }


async def _event_for_user(
    db: AsyncSession, auth: AuthContext, event_id: uuid.UUID, *, for_update: bool = False
) -> tuple[Event, Workspace, SourceAccount | None, EventState | None]:
    event = await db.get(Event, event_id, with_for_update=for_update)
    if event is None:
        raise NotFoundError("Событие")
    workspace = await ensure_workspace_access(db, auth.user, event.workspace_id)
    account = await db.get(SourceAccount, event.source_account_id)
    state = (
        await db.execute(
            select(EventState)
            .where(EventState.event_id == event.id, EventState.user_id == auth.user.id)
            .with_for_update()
        )
    ).scalar_one_or_none()
    return event, workspace, account, state


async def _state_row(db: AsyncSession, event: Event, user_id: Any) -> EventState:
    state = (
        await db.execute(
            select(EventState).where(EventState.event_id == event.id, EventState.user_id == user_id).with_for_update()
        )
    ).scalar_one_or_none()
    if state is None:
        state = EventState(event_id=event.id, user_id=user_id, marked_important=False)
        db.add(state)
        await db.flush()
    return state


@router.get("/{event_id}")
async def get_event(
    event_id: uuid.UUID,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    event, _workspace, account, state = await _event_for_user(db, auth, event_id)
    return {"event": event_out(event, account=account, state=state, include_body=True)}


@router.post("/{event_id}/read")
async def set_read(
    event_id: uuid.UUID,
    body: EventReadRequest,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    event, _workspace, account, _state = await _event_for_user(db, auth, event_id, for_update=True)
    state = await _state_row(db, event, auth.user.id)
    now = utcnow()
    state.read_at = now if body.read else None
    state.updated_at = now
    if body.read:
        await db.execute(
            update(Notification)
            .where(
                Notification.event_id == event.id,
                Notification.user_id == auth.user.id,
                Notification.read_at.is_(None),
            )
            .values(read_at=now)
        )
    await add_audit(
        db,
        action="event.read" if body.read else "event.unread",
        object_type="event",
        workspace_id=event.workspace_id,
        actor_id=auth.user.id,
        object_id=event.id,
    )
    publish_change(db, event.workspace_id, "event", event.id, "updated")
    await db.commit()
    return {"event": event_out(event, account=account, state=state)}


@router.post("/{event_id}/snooze")
async def snooze_event(
    event_id: uuid.UUID,
    body: EventSnoozeRequest,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    event, _workspace, account, _state = await _event_for_user(db, auth, event_id, for_update=True)
    until = body.until
    if until.tzinfo is None:
        until = until.replace(tzinfo=UTC)
    until = until.astimezone(UTC)
    now = utcnow()
    if until <= now:
        raise AppValidationError("Время отложить событие должно быть в будущем.")
    if until > now + timedelta(days=365):
        raise AppValidationError("Нельзя отложить событие более чем на год.")
    state = await _state_row(db, event, auth.user.id)
    state.snoozed_until = until
    state.updated_at = now
    await add_audit(
        db,
        action="event.snoozed",
        object_type="event",
        workspace_id=event.workspace_id,
        actor_id=auth.user.id,
        object_id=event.id,
        details={"until": until.isoformat()},
    )
    publish_change(db, event.workspace_id, "event", event.id, "updated")
    await db.commit()
    return {"event": event_out(event, account=account, state=state)}


@router.post("/{event_id}/archive")
async def archive_event(
    event_id: uuid.UUID,
    body: EventArchiveRequest,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    event, _workspace, account, _state = await _event_for_user(db, auth, event_id, for_update=True)
    state = await _state_row(db, event, auth.user.id)
    now = utcnow()
    state.archived_at = now if body.archived else None
    state.updated_at = now
    await add_audit(
        db,
        action="event.archived" if body.archived else "event.unarchived",
        object_type="event",
        workspace_id=event.workspace_id,
        actor_id=auth.user.id,
        object_id=event.id,
    )
    publish_change(db, event.workspace_id, "event", event.id, "updated")
    await db.commit()
    return {"event": event_out(event, account=account, state=state)}


@router.post("/{event_id}/important")
async def mark_important(
    event_id: uuid.UUID,
    body: EventImportantRequest,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    event, _workspace, account, _state = await _event_for_user(db, auth, event_id, for_update=True)
    state = await _state_row(db, event, auth.user.id)
    now = utcnow()
    state.marked_important = body.important
    state.updated_at = now
    await add_audit(
        db,
        action="event.marked_important" if body.important else "event.unmarked_important",
        object_type="event",
        workspace_id=event.workspace_id,
        actor_id=auth.user.id,
        object_id=event.id,
    )
    publish_change(db, event.workspace_id, "event", event.id, "updated")
    await db.commit()
    return {"event": event_out(event, account=account, state=state)}
