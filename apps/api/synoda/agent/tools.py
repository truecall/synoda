from __future__ import annotations

import json
import uuid
from datetime import timedelta
from typing import Any

from sqlalchemy import and_, func, literal_column, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.core.errors import AppError
from synoda.models import CalendarEvent, Event, EventState, SourceAccount, Task, User, Workspace, utcnow
from synoda.services.actions import create_email_action

TOOL_SCHEMAS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "search_workspace",
            "description": "Найти события, задачи и встречи в ТЕКУЩЕМ рабочем пространстве по текстовому запросу. Используй перед ответом на вопросы о данных.",
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {"type": "string", "minLength": 1, "maxLength": 200},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 15, "default": 6},
                },
                "required": ["query"],
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_events",
            "description": "Показать последние события текущего пространства с учётом локальных статусов пользователя.",
            "parameters": {
                "type": "object",
                "properties": {
                    "status": {
                        "type": "string",
                        "enum": ["inbox", "unread", "important", "archived", "all"],
                        "default": "inbox",
                    },
                    "priority": {
                        "type": "string",
                        "enum": ["critical", "high", "normal", "low"],
                        "description": "Необязательный фильтр приоритета",
                    },
                    "limit": {"type": "integer", "minimum": 1, "maximum": 20, "default": 8},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_tasks",
            "description": "Показать задачи текущего пространства: сроки, статус, источник.",
            "parameters": {
                "type": "object",
                "properties": {
                    "status": {"type": "string", "enum": ["open", "done", "all"], "default": "open"},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 30, "default": 15},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "list_upcoming_calendar",
            "description": "Показать ближайшие встречи текущего пространства.",
            "parameters": {
                "type": "object",
                "properties": {
                    "days": {"type": "integer", "minimum": 1, "maximum": 90, "default": 14},
                    "limit": {"type": "integer", "minimum": 1, "maximum": 30, "default": 12},
                },
                "additionalProperties": False,
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "propose_email",
            "description": "Подготовить заявку R2 на отправку письма. НЕ отправляет письмо: пользователь обязан подтвердить точный черновик в центре согласований. Используй только по явной просьбе пользователя и только с account_id из контекста.",
            "parameters": {
                "type": "object",
                "properties": {
                    "account_id": {
                        "type": "string",
                        "description": "ID почтового аккаунта с правом smtp:send из системного контекста",
                    },
                    "to": {"type": "array", "items": {"type": "string"}, "minItems": 1, "maxItems": 10},
                    "subject": {"type": "string", "minLength": 1, "maxLength": 200},
                    "body": {"type": "string", "minLength": 1, "maxLength": 50000},
                    "title": {"type": "string", "maxLength": 240},
                    "summary": {"type": "string", "maxLength": 2000},
                },
                "required": ["account_id", "to", "subject", "body"],
                "additionalProperties": False,
            },
        },
    },
]


def _event_brief(event: Event, account: SourceAccount | None, state: EventState | None = None) -> dict[str, Any]:
    return {
        "id": str(event.id),
        "event_type": event.event_type,
        "subject": event.subject,
        "preview": event.body_preview[:400],
        "occurred_at": event.occurred_at.isoformat(),
        "priority": event.priority,
        "source": account.display_name if account else "Источник",
        "actor": event.actor_name,
        "read": bool(state and state.read_at),
        "marked_important": bool(state and state.marked_important),
        "archived": bool(state and state.archived_at),
    }


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


async def _search_workspace(
    db: AsyncSession, workspace: Workspace, args: dict[str, Any], seen_event_ids: set[str]
) -> tuple[dict[str, Any], list[str]]:
    query_text = str(args.get("query") or "").strip()[:200]
    limit = max(1, min(int(args.get("limit") or 6), 15))
    if not query_text:
        return {"error": "Пустой поисковый запрос."}, []
    refs: list[str] = []
    regconfig = literal_column("'russian'::regconfig")
    document = func.to_tsvector(regconfig, func.concat_ws(" ", Event.subject, Event.body_preview, Event.body_text))
    ts_query = func.websearch_to_tsquery(regconfig, query_text)
    rank = func.ts_rank(document, ts_query)
    event_rows = (
        await db.execute(
            select(Event, SourceAccount, rank.label("rank"))
            .join(SourceAccount, Event.source_account_id == SourceAccount.id)
            .where(Event.workspace_id == workspace.id, document.op("@@")(ts_query))
            .order_by(rank.desc(), Event.occurred_at.desc())
            .limit(limit)
        )
    ).all()
    fallback = False
    if not event_rows:
        fallback = True
        pattern = f"%{_escape_like(query_text)}%"
        event_rows = (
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
    events: list[dict[str, Any]] = []
    for row in event_rows:
        event, account = row[0], row[1]
        events.append(_event_brief(event, account))
        seen_event_ids.add(str(event.id))
        refs.append(str(event.id))

    pattern = f"%{_escape_like(query_text)}%"
    task_rows = (
        await db.execute(
            select(Task, SourceAccount)
            .outerjoin(SourceAccount, Task.source_account_id == SourceAccount.id)
            .where(
                Task.workspace_id == workspace.id,
                or_(Task.title.ilike(pattern, escape="\\"), Task.description.ilike(pattern, escape="\\")),
            )
            .order_by(Task.due_at.asc().nulls_last())
            .limit(min(limit, 5))
        )
    ).all()
    tasks = [
        {
            "id": str(task.id),
            "title": task.title,
            "status": task.status,
            "due_at": task.due_at.isoformat() if task.due_at else None,
            "priority": task.priority,
            "source": account.display_name if account else "SYNODA",
            "is_local": task.source_account_id is None,
        }
        for task, account in task_rows
    ]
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
                .limit(min(limit, 5))
            )
        ).scalars()
    )
    calendar = [
        {
            "id": str(item.id),
            "title": item.title,
            "start_at": item.start_at.isoformat(),
            "end_at": item.end_at.isoformat(),
            "location": item.location,
            "status": item.status,
        }
        for item in calendar_rows
    ]
    return {"query": query_text, "events": events, "tasks": tasks, "calendar": calendar, "fallback": fallback}, refs


async def _list_events(
    db: AsyncSession, workspace: Workspace, user: User, args: dict[str, Any], seen_event_ids: set[str]
) -> tuple[dict[str, Any], list[str]]:
    limit = max(1, min(int(args.get("limit") or 8), 20))
    status = str(args.get("status") or "inbox")
    priority = args.get("priority")
    now = utcnow()
    stmt = (
        select(Event, SourceAccount, EventState)
        .join(SourceAccount, Event.source_account_id == SourceAccount.id)
        .outerjoin(EventState, and_(EventState.event_id == Event.id, EventState.user_id == user.id))
        .where(Event.workspace_id == workspace.id)
    )
    if status == "inbox":
        stmt = stmt.where(
            EventState.archived_at.is_(None),
            or_(EventState.snoozed_until.is_(None), EventState.snoozed_until <= now),
        )
    elif status == "unread":
        stmt = stmt.where(EventState.read_at.is_(None), EventState.archived_at.is_(None))
    elif status == "important":
        stmt = stmt.where(EventState.marked_important.is_(True), EventState.archived_at.is_(None))
    elif status == "archived":
        stmt = stmt.where(EventState.archived_at.is_not(None))
    if priority in {"critical", "high", "normal", "low"}:
        stmt = stmt.where(Event.priority == priority)
    stmt = stmt.order_by(Event.occurred_at.desc(), Event.id.desc()).limit(limit)
    rows = (await db.execute(stmt)).all()
    refs: list[str] = []
    items: list[dict[str, Any]] = []
    for event, account, state in rows:
        items.append(_event_brief(event, account, state))
        seen_event_ids.add(str(event.id))
        refs.append(str(event.id))
    return {"status": status, "count": len(items), "events": items}, refs


async def _list_tasks(db: AsyncSession, workspace: Workspace, args: dict[str, Any]) -> tuple[dict[str, Any], list[str]]:
    limit = max(1, min(int(args.get("limit") or 15), 30))
    status = str(args.get("status") or "open")
    stmt = (
        select(Task, SourceAccount)
        .outerjoin(SourceAccount, Task.source_account_id == SourceAccount.id)
        .where(Task.workspace_id == workspace.id)
    )
    if status == "open":
        stmt = stmt.where(Task.status != "done")
    elif status == "done":
        stmt = stmt.where(Task.status == "done")
    stmt = stmt.order_by(Task.due_at.asc().nulls_last(), Task.created_at.desc()).limit(limit)
    now = utcnow()
    rows = (await db.execute(stmt)).all()
    tasks = []
    for task, account in rows:
        tasks.append(
            {
                "id": str(task.id),
                "title": task.title,
                "description": task.description[:500],
                "status": task.status,
                "due_at": task.due_at.isoformat() if task.due_at else None,
                "overdue": bool(task.due_at and task.due_at < now and task.status != "done"),
                "priority": task.priority,
                "owner": task.owner_name,
                "source": account.display_name if account else "SYNODA",
                "is_local": task.source_account_id is None,
            }
        )
    return {"count": len(tasks), "tasks": tasks}, []


async def _list_calendar(
    db: AsyncSession, workspace: Workspace, args: dict[str, Any]
) -> tuple[dict[str, Any], list[str]]:
    days = max(1, min(int(args.get("days") or 14), 90))
    limit = max(1, min(int(args.get("limit") or 12), 30))
    now = utcnow()
    rows = list(
        (
            await db.execute(
                select(CalendarEvent)
                .where(
                    CalendarEvent.workspace_id == workspace.id,
                    CalendarEvent.status != "cancelled",
                    CalendarEvent.end_at >= now,
                    CalendarEvent.start_at <= now + timedelta(days=days),
                )
                .order_by(CalendarEvent.start_at.asc())
                .limit(limit)
            )
        ).scalars()
    )
    return {
        "count": len(rows),
        "events": [
            {
                "id": str(item.id),
                "title": item.title,
                "start_at": item.start_at.isoformat(),
                "end_at": item.end_at.isoformat(),
                "all_day": item.all_day,
                "location": item.location,
                "description": item.description[:500],
                "status": item.status,
            }
            for item in rows
        ],
    }, []


async def execute_tool(
    db: AsyncSession,
    *,
    workspace: Workspace,
    user: User,
    name: str,
    args: dict[str, Any],
    run_id: uuid.UUID | None,
    seen_event_ids: set[str],
) -> str:
    """Execute a single allow-listed tool. workspace/user come from auth, never from model arguments."""
    try:
        if name == "search_workspace":
            result, refs = await _search_workspace(db, workspace, args, seen_event_ids)
        elif name == "list_events":
            result, refs = await _list_events(db, workspace, user, args, seen_event_ids)
        elif name == "list_tasks":
            result, refs = await _list_tasks(db, workspace, args)
        elif name == "list_upcoming_calendar":
            result, refs = await _list_calendar(db, workspace, args)
        elif name == "propose_email":
            email_args = {
                "account_id": args.get("account_id"),
                "to": args.get("to"),
                "subject": args.get("subject"),
                "body": args.get("body"),
            }
            action = await create_email_action(
                db,
                workspace,
                email_args,  # type: ignore[arg-type]
                run_id=run_id,
                actor_id=None,
                title=str(args.get("title") or "")[:240] or None,
                summary=str(args.get("summary") or "")[:2000] or None,
            )
            result = {
                "ok": True,
                "action_request_id": str(action.id),
                "approval_state": action.approval_state,
                "message": "Черновик создан и ожидает явного подтверждения пользователя. Письмо НЕ отправлено.",
            }
            refs = []
        else:
            result = {"ok": False, "error": {"code": "TOOL_NOT_ALLOWED", "message": "Инструмент не разрешён."}}
            refs = []
    except AppError as exc:
        result = {"ok": False, "error": {"code": exc.code, "message": exc.message}}
        refs = []
    if refs:
        result["_source_event_refs"] = refs[:20]
    return json.dumps(result, ensure_ascii=False, default=str)
