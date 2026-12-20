from __future__ import annotations

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, literal_column, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import Select

from synoda.api.deps import AuthContext, get_auth, get_workspace
from synoda.core.database import get_db
from synoda.models import CalendarEvent, Event, SourceAccount, Task, Workspace, utcnow
from synoda.services.presenters import calendar_out, event_out, task_out

router = APIRouter(prefix="/search", tags=["search"])


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _fts_expressions(query: str):  # type: ignore[no-untyped-def]
    regconfig = literal_column("'russian'::regconfig")
    document = func.to_tsvector(regconfig, func.concat_ws(" ", Event.subject, Event.body_preview, Event.body_text))
    ts_query = func.websearch_to_tsquery(regconfig, query)
    return document, ts_query


@router.get("")
async def search(
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
    q: str = Query(min_length=1, max_length=200),
    limit: int = Query(default=8, ge=1, le=30),
) -> dict:
    query_text = q.strip()
    document, ts_query = _fts_expressions(query_text)
    rank = func.ts_rank(document, ts_query)
    event_stmt: Select = (
        select(Event, SourceAccount, rank.label("rank"))
        .join(SourceAccount, Event.source_account_id == SourceAccount.id)
        .where(Event.workspace_id == workspace.id, document.op("@@")(ts_query))
        .order_by(rank.desc(), Event.occurred_at.desc())
        .limit(limit)
    )
    event_rows = list((await db.execute(event_stmt)).all())
    used_fallback = False
    if not event_rows:
        used_fallback = True
        pattern = f"%{_escape_like(query_text)}%"
        event_rows_fallback = (
            await db.execute(
                select(Event, SourceAccount)
                .join(SourceAccount, Event.source_account_id == SourceAccount.id)
                .where(
                    Event.workspace_id == workspace.id,
                    or_(
                        Event.subject.ilike(pattern, escape="\\"),
                        Event.body_preview.ilike(pattern, escape="\\"),
                        Event.body_text.ilike(pattern, escape="\\"),
                    ),
                )
                .order_by(Event.occurred_at.desc())
                .limit(limit)
            )
        ).all()
        event_items = [event_out(event, account=account) for event, account in event_rows_fallback]
    else:
        event_items = [event_out(event, account=account) for event, account, _rank in event_rows]

    pattern = f"%{_escape_like(query_text)}%"
    task_rows = (
        await db.execute(
            select(Task, SourceAccount)
            .outerjoin(SourceAccount, Task.source_account_id == SourceAccount.id)
            .where(
                Task.workspace_id == workspace.id,
                or_(Task.title.ilike(pattern, escape="\\"), Task.description.ilike(pattern, escape="\\")),
            )
            .order_by(Task.due_at.asc().nulls_last(), Task.created_at.desc())
            .limit(limit)
        )
    ).all()
    calendar_rows = list(
        (
            await db.execute(
                select(CalendarEvent)
                .where(
                    CalendarEvent.workspace_id == workspace.id,
                    or_(
                        CalendarEvent.title.ilike(pattern, escape="\\"),
                        CalendarEvent.description.ilike(pattern, escape="\\"),
                        CalendarEvent.location.ilike(pattern, escape="\\"),
                    ),
                )
                .order_by(CalendarEvent.start_at.desc())
                .limit(limit)
            )
        ).scalars()
    )
    now = utcnow()
    return {
        "query": query_text,
        "workspace_id": str(workspace.id),
        "used_text_fallback": used_fallback,
        "groups": {
            "events": event_items,
            "tasks": [task_out(task, account=account, now=now) for task, account in task_rows],
            "calendar": [calendar_out(event) for event in calendar_rows],
        },
        "counts": {
            "events": len(event_items),
            "tasks": len(task_rows),
            "calendar": len(calendar_rows),
        },
    }
