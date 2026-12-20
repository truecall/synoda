from __future__ import annotations

from datetime import timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends
from sqlalchemy import and_, case, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.agent.model_gateway import ModelGateway
from synoda.api.deps import AuthContext, get_auth, get_workspace
from synoda.core.config import get_settings
from synoda.core.database import get_db
from synoda.models import CalendarEvent, Event, EventState, SourceAccount, Task, Workspace, utcnow
from synoda.services.notifications import local_day_bounds
from synoda.services.presenters import account_out, calendar_out, event_out, task_out, workspace_out

router = APIRouter(tags=["dashboard"])


def _zone(name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(name or "UTC")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def _event_join_clause(user_id: Any) -> Any:
    return and_(EventState.event_id == Event.id, EventState.user_id == user_id)


@router.get("/dashboard")
async def dashboard(
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    cfg = get_settings()
    now = utcnow()
    user = auth.user
    tz = _zone(user.timezone)
    local_now = now.astimezone(tz)
    day_start, day_end = local_day_bounds(now, user.timezone)
    state_join = _event_join_clause(user.id)

    priority_rank = case(
        (Event.priority == "critical", 3),
        (Event.priority == "high", 2),
        (Event.priority == "normal", 1),
        else_=0,
    )
    base_attention = [
        Event.workspace_id == workspace.id,
        EventState.archived_at.is_(None),
        or_(EventState.snoozed_until.is_(None), EventState.snoozed_until <= now),
        or_(Event.priority.in_(["critical", "high"]), EventState.marked_important.is_(True)),
        or_(EventState.read_at.is_(None), EventState.marked_important.is_(True)),
    ]
    attention_rows = (
        await db.execute(
            select(Event, EventState, SourceAccount)
            .join(SourceAccount, Event.source_account_id == SourceAccount.id)
            .outerjoin(EventState, state_join)
            .where(*base_attention)
            .order_by(priority_rank.desc(), Event.occurred_at.desc())
            .limit(6)
        )
    ).all()
    attention_count = int(
        (
            await db.execute(
                select(func.count(Event.id)).select_from(Event).outerjoin(EventState, state_join).where(*base_attention)
            )
        ).scalar_one()
    )

    feed_rows = (
        await db.execute(
            select(Event, EventState, SourceAccount)
            .join(SourceAccount, Event.source_account_id == SourceAccount.id)
            .outerjoin(EventState, state_join)
            .where(
                Event.workspace_id == workspace.id,
                EventState.archived_at.is_(None),
                or_(EventState.snoozed_until.is_(None), EventState.snoozed_until <= now),
            )
            .order_by(Event.occurred_at.desc(), Event.id.desc())
            .limit(10)
        )
    ).all()

    accounts = list(
        (
            await db.execute(
                select(SourceAccount)
                .where(SourceAccount.workspace_id == workspace.id)
                .order_by(SourceAccount.created_at.asc())
            )
        ).scalars()
    )
    accounts_by_id = {account.id: account for account in accounts}

    # Counts for the panorama.
    unread_count = int(
        (
            await db.execute(
                select(func.count(Event.id))
                .select_from(Event)
                .outerjoin(EventState, state_join)
                .where(
                    Event.workspace_id == workspace.id,
                    EventState.archived_at.is_(None),
                    or_(EventState.snoozed_until.is_(None), EventState.snoozed_until <= now),
                    EventState.read_at.is_(None),
                )
            )
        ).scalar_one()
    )
    critical_unread = int(
        (
            await db.execute(
                select(func.count(Event.id))
                .select_from(Event)
                .outerjoin(EventState, state_join)
                .where(
                    Event.workspace_id == workspace.id,
                    Event.priority == "critical",
                    EventState.archived_at.is_(None),
                    EventState.read_at.is_(None),
                )
            )
        ).scalar_one()
    )
    open_tasks_rows = list(
        (await db.execute(select(Task).where(Task.workspace_id == workspace.id, Task.status != "done"))).scalars()
    )
    overdue_count = sum(1 for task in open_tasks_rows if task.due_at and task.due_at < now)
    tasks_due_today = sum(1 for task in open_tasks_rows if task.due_at and day_start <= task.due_at < day_end)

    calendar_rows = list(
        (
            await db.execute(
                select(CalendarEvent)
                .where(
                    CalendarEvent.workspace_id == workspace.id,
                    CalendarEvent.status != "cancelled",
                    CalendarEvent.end_at >= now,
                )
                .order_by(CalendarEvent.start_at.asc())
                .limit(12)
            )
        ).scalars()
    )
    today_meetings = int(
        (
            await db.execute(
                select(func.count(CalendarEvent.id)).where(
                    CalendarEvent.workspace_id == workspace.id,
                    CalendarEvent.status != "cancelled",
                    CalendarEvent.start_at < day_end,
                    CalendarEvent.end_at > day_start,
                )
            )
        ).scalar_one()
    )

    # Merge next meetings and tasks into one chronological 'upcoming' list.
    upcoming: list[dict[str, Any]] = []
    for cal in calendar_rows[:5]:
        account = accounts_by_id.get(cal.source_account_id)
        upcoming.append(
            {
                "kind": "calendar",
                "id": str(cal.id),
                "title": cal.title,
                "sort_at": cal.start_at,
                "end_at": cal.end_at,
                "location": cal.location,
                "all_day": cal.all_day,
                "source_name": account.display_name if account else "Календарь",
                "item": calendar_out(cal),
            }
        )
    tasks_due = sorted(
        [task for task in open_tasks_rows if task.due_at is not None],
        key=lambda task: task.due_at,
    )
    for task in tasks_due[:5]:
        account = accounts_by_id.get(task.source_account_id) if task.source_account_id else None
        upcoming.append(
            {
                "kind": "task",
                "id": str(task.id),
                "title": task.title,
                "sort_at": task.due_at,
                "priority": task.priority,
                "overdue": bool(task.due_at and task.due_at < now),
                "is_local": task.source_account_id is None,
                "source_name": account.display_name if account else "SYNODA",
                "item": task_out(task, account=account, now=now),
            }
        )
    upcoming.sort(key=lambda item: item["sort_at"])
    upcoming = upcoming[:6]

    stale_cutoff = now - timedelta(minutes=max(30, cfg.sync_interval_minutes * 3))
    integration_health: list[dict[str, Any]] = []
    integrations_attention = 0
    for account in accounts:
        data = account_out(account, webhook_base_url=cfg.public_base_url)
        is_pollable = account.connector_type not in {"demo", "webhook"}
        is_stale = bool(
            is_pollable
            and account.status in {"active", "degraded", "auth_required"}
            and (account.last_success_at is None or account.last_success_at < stale_cutoff)
        )
        if is_stale or account.status in {"degraded", "auth_required"}:
            integrations_attention += 1
        data["is_stale"] = is_stale
        integration_health.append(data)

    gateway = ModelGateway()
    ai_routes, ai_source = await gateway.get_effective_routes(db)
    ai_allowed = bool(gateway.filter_allowed(ai_routes, workspace))
    primary_route = next((route for route in ai_routes if route.name == "primary"), None) or (
        ai_routes[0] if ai_routes else None
    )
    if attention_count:
        top_titles = "; ".join(event.subject for event, _state, _account in attention_rows[:3])
        headline = f"Требуют внимания: {attention_count}"
        summary_text = (
            f"В пространстве «{workspace.name}» {unread_count} непрочитанных событий, "
            f"из них {critical_unread} критических. В первую очередь: {top_titles}. "
            f"Открытых задач: {len(open_tasks_rows)}, просрочено: {overdue_count}."
        )
    else:
        headline = "Срочных событий нет"
        summary_text = (
            f"В пространстве «{workspace.name}» нет событий, требующих немедленного внимания. "
            f"Непрочитанных: {unread_count}. Открытых задач: {len(open_tasks_rows)}, "
            f"встреч сегодня: {today_meetings}."
        )
    if integrations_attention:
        summary_text += f" Проверьте интеграции: {integrations_attention} требуют внимания."

    return {
        "workspace": workspace_out(workspace),
        "generated_at": now,
        "local_date": local_now.date().isoformat(),
        "local_time": local_now.strftime("%H:%M"),
        "timezone": user.timezone,
        "greeting_name": user.display_name,
        "summary": {"headline": headline, "text": summary_text, "generated_by": "rules"},
        "counts": {
            "attention": attention_count,
            "unread": unread_count,
            "critical_unread": critical_unread,
            "open_tasks": len(open_tasks_rows),
            "overdue_tasks": overdue_count,
            "tasks_due_today": tasks_due_today,
            "today_meetings": today_meetings,
            "integrations_attention": integrations_attention,
        },
        "attention": [event_out(event, account=account, state=state) for event, state, account in attention_rows],
        "upcoming": upcoming,
        "feed": [event_out(event, account=account, state=state) for event, state, account in feed_rows],
        "integrations": integration_health,
        "agent": {
            "configured": bool(ai_routes),
            "allowed_for_workspace": ai_allowed,
            "location": primary_route.location if primary_route else None,
            "model": primary_route.model if primary_route else None,
            "source": ai_source,
        },
    }
