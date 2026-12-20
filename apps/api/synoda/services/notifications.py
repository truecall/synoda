from __future__ import annotations

from datetime import UTC, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.core.config import get_settings
from synoda.core.crypto import decrypt_json
from synoda.models import (
    CalendarEvent,
    Event,
    EventState,
    Notification,
    Observation,
    SourceAccount,
    Task,
    User,
    UserSettings,
    Workspace,
    utcnow,
)

_PRIORITY_LABELS = {"critical": "критично", "high": "важно", "normal": "обычно", "low": "низкий приоритет"}


def _zone(name: str | None) -> ZoneInfo:
    try:
        return ZoneInfo(name or "UTC")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def _parse_hhmm(value: str, default: time) -> time:
    try:
        hour, minute = value.split(":", 1)
        return time(int(hour), int(minute))
    except Exception:
        return default


def _minutes(value: time) -> int:
    return value.hour * 60 + value.minute


async def telegram_transport_for_workspace(db: AsyncSession, workspace_id: Any) -> tuple[str | None, str]:
    """Resolve the Bot API token from an active Telegram integration, then legacy env."""
    accounts = list(
        (
            await db.execute(
                select(SourceAccount)
                .where(
                    SourceAccount.workspace_id == workspace_id,
                    SourceAccount.connector_type == "telegram",
                    SourceAccount.status.in_(["active", "degraded"]),
                )
                .order_by(SourceAccount.created_at.asc())
            )
        ).scalars()
    )
    for account in accounts:
        try:
            credentials = decrypt_json(account.credentials_encrypted)
        except ValueError:
            continue
        token = str(credentials.get("bot_token") or "").strip()
        if token:
            api_base = str((account.config or {}).get("api_base") or get_settings().telegram_api_base)
            return token, api_base
    cfg = get_settings()
    return cfg.telegram_bot_token, cfg.telegram_api_base


async def telegram_configured_for_workspace(db: AsyncSession, workspace_id: Any) -> bool:
    token, _api_base = await telegram_transport_for_workspace(db, workspace_id)
    return bool(token)


def is_quiet_now(local_now: datetime, settings: UserSettings) -> bool:
    if not settings.quiet_hours_enabled:
        return False
    start = _parse_hhmm(settings.quiet_hours_start, time(22, 0))
    end = _parse_hhmm(settings.quiet_hours_end, time(8, 0))
    if start == end:
        return False
    start_m, end_m, now_m = _minutes(start), _minutes(end), local_now.hour * 60 + local_now.minute
    if start_m < end_m:
        return start_m <= now_m < end_m
    # Overnight window (e.g. 22:00 → 08:00).
    return now_m >= start_m or now_m < end_m


def local_day_bounds(now: datetime, tz_name: str | None) -> tuple[datetime, datetime]:
    tz = _zone(tz_name)
    local_now = now.astimezone(tz)
    start_local = local_now.replace(hour=0, minute=0, second=0, microsecond=0)
    end_local = start_local + timedelta(days=1)
    return start_local.astimezone(UTC), end_local.astimezone(UTC)


async def _noncritical_count_today(db: AsyncSession, user_id: Any, user: User, now: datetime) -> int:
    day_start, day_end = local_day_bounds(now, user.timezone)
    result = await db.execute(
        select(func.count(Notification.id)).where(
            Notification.user_id == user_id,
            Notification.channel == "in_app",
            Notification.priority != "critical",
            Notification.status != "suppressed",
            Notification.kind == "event",
            Notification.created_at >= day_start,
            Notification.created_at < day_end,
        )
    )
    return int(result.scalar_one())


async def _snoozed_now(db: AsyncSession, event_id: Any, user_id: Any, now: datetime) -> bool:
    state = await db.execute(select(EventState).where(EventState.event_id == event_id, EventState.user_id == user_id))
    row = state.scalar_one_or_none()
    return bool(row and row.snoozed_until and row.snoozed_until > now)


async def _insert_notification(
    db: AsyncSession,
    *,
    workspace_id: Any,
    user_id: Any,
    event_id: Any | None,
    channel: str,
    kind: str,
    title: str,
    body: str,
    priority: str,
    dedupe_key: str,
    status: str,
    scheduled_for: datetime | None = None,
) -> bool:
    stmt = (
        pg_insert(Notification)
        .values(
            workspace_id=workspace_id,
            user_id=user_id,
            event_id=event_id,
            channel=channel,
            kind=kind,
            title=title[:300],
            body=body,
            priority=priority,
            dedupe_key=dedupe_key[:300],
            status=status,
            scheduled_for=scheduled_for,
            sent_at=utcnow() if status == "sent" else None,
            attempts=0,
            created_at=utcnow(),
        )
        .on_conflict_do_nothing(constraint="uq_notifications_channel_dedupe")
        .returning(Notification.id)
    )
    result = await db.execute(stmt)
    return result.scalar_one_or_none() is not None


async def handle_event_notifications(
    db: AsyncSession,
    *,
    event: Event,
    account: SourceAccount,
    workspace: Workspace,
    user: User,
    settings: UserSettings,
    matched_observations: list[Observation],
    now: datetime,
) -> None:
    """Create immediate notifications under priority, quiet-hours and daily-limit policy."""
    if event.priority not in {"high", "critical"}:
        return
    tz = _zone(user.timezone)
    local_now = now.astimezone(tz)
    quiet = is_quiet_now(local_now, settings)
    allowed = True
    suppressed_reason = ""
    if await _snoozed_now(db, event.id, user.id, now):
        allowed = False
        suppressed_reason = "snoozed"
    elif quiet and not (event.priority == "critical" and settings.critical_bypass_quiet_hours):
        allowed = False
        suppressed_reason = "quiet_hours"
    elif event.priority != "critical":
        count = await _noncritical_count_today(db, user.id, user, now)
        if count >= settings.daily_notification_limit:
            allowed = False
            suppressed_reason = "daily_limit"

    observation = matched_observations[0] if matched_observations else None
    if observation is not None:
        kind = "observation"
        title = f"Наблюдение: {observation.title}"
        body = f"{event.subject} · {event.body_preview}"[:1000]
    else:
        kind = "event"
        title = event.subject
        body = event.body_preview[:1000] or event.subject
    if observation is not None and observation.cooldown_minutes > 0:
        bucket = int(now.timestamp() // (observation.cooldown_minutes * 60))
        dedupe_subject = f"observation:{observation.id}:{bucket}"
    else:
        dedupe_subject = f"event:{event.id}"
    dedupe = f"{dedupe_subject}:{user.id}:in_app"
    status = "sent" if allowed else "suppressed"
    created = await _insert_notification(
        db,
        workspace_id=event.workspace_id,
        user_id=user.id,
        event_id=event.id,
        channel="in_app",
        kind=kind,
        title=title,
        body=body,
        priority=event.priority,
        dedupe_key=dedupe,
        status=status,
    )

    if allowed and created and settings.telegram_notifications_enabled and settings.telegram_chat_id:
        token, _api_base = await telegram_transport_for_workspace(db, event.workspace_id)
        if token:
            # Lock-screen-safe payload by default: no message text or preview in external channel.
            priority_label = _PRIORITY_LABELS.get(event.priority, event.priority)
            telegram_text = (
                f"SYNODA · {priority_label}\n"
                "В хабе есть событие, требующее внимания. Откройте защищённый интерфейс, чтобы посмотреть детали."
            )
            await _insert_notification(
                db,
                workspace_id=event.workspace_id,
                user_id=user.id,
                event_id=event.id,
                channel="telegram",
                kind=kind,
                title=f"SYNODA · {priority_label}",
                body=telegram_text,
                priority=event.priority,
                dedupe_key=f"{dedupe_subject}:{user.id}:telegram",
                status="pending",
                scheduled_for=now,
            )
    _ = suppressed_reason  # kept for future diagnostics; status already records the outcome


async def send_telegram_message(
    text: str, chat_id: str, *, token: str | None = None, api_base: str | None = None
) -> tuple[bool, str | None]:
    settings = get_settings()
    token = token or settings.telegram_bot_token
    if not token:
        return False, "telegram_not_configured"
    url = f"{(api_base or settings.telegram_api_base).rstrip('/')}/bot{token}/sendMessage"
    try:
        async with httpx.AsyncClient(timeout=12.0) as client:
            response = await client.post(
                url,
                json={"chat_id": chat_id, "text": text, "disable_web_page_preview": True},
            )
        if response.status_code >= 500 or response.status_code == 429:
            return False, "telegram_retryable"
        if response.status_code >= 400:
            return False, "telegram_rejected"
        data = response.json()
        if not data.get("ok"):
            return False, "telegram_rejected"
        return True, None
    except (httpx.TimeoutException, httpx.TransportError, ValueError):
        return False, "telegram_network_error"


async def deliver_pending_notifications(db: AsyncSession, *, limit: int = 20, now: datetime | None = None) -> int:
    """Deliver due external notifications. In-app notifications are persisted immediately."""
    current = now or utcnow()
    result = await db.execute(
        select(Notification)
        .where(
            Notification.channel == "telegram",
            Notification.status == "pending",
            (Notification.scheduled_for.is_(None) | (Notification.scheduled_for <= current)),
        )
        .order_by(Notification.created_at.asc())
        .limit(limit)
        .with_for_update(skip_locked=True)
    )
    notified = 0
    for note in result.scalars():
        note.attempts += 1
        chat_id = await _telegram_chat_for(db, note)
        if not chat_id:
            note.status = "failed"
            continue
        token, api_base = await telegram_transport_for_workspace(db, note.workspace_id)
        if not token:
            note.status = "failed"
            continue
        ok, error_code = await send_telegram_message(note.body, chat_id, token=token, api_base=api_base)
        if ok:
            note.status = "sent"
            note.sent_at = utcnow()
            notified += 1
        elif error_code == "telegram_rejected":
            note.status = "failed"
        else:
            if note.attempts >= 3:
                note.status = "failed"
            else:
                note.status = "pending"
                note.scheduled_for = utcnow() + timedelta(minutes=2**note.attempts)
    await db.flush()
    return notified


async def _telegram_chat_for(db: AsyncSession, note: Notification) -> str | None:
    settings = await db.get(UserSettings, note.user_id)
    if not settings or not settings.telegram_notifications_enabled:
        return None
    return settings.telegram_chat_id


async def _briefing_content(
    db: AsyncSession, *, workspace: Workspace, user: User, settings: UserSettings, kind: str, now: datetime
) -> tuple[str, str]:
    day_start, day_end = local_day_bounds(now, user.timezone)
    ev_result = await db.execute(
        select(Event, EventState)
        .outerjoin(EventState, (EventState.event_id == Event.id) & (EventState.user_id == user.id))
        .where(
            Event.workspace_id == workspace.id,
            Event.occurred_at >= day_start,
            Event.occurred_at < day_end,
            Event.priority.in_(["critical", "high"]),
            EventState.archived_at.is_(None),
        )
    )
    important = list(ev_result.all())
    unread = sum(1 for _event, state in important if not (state and state.read_at))
    critical = sum(1 for event, _state in important if event.priority == "critical")

    task_result = await db.execute(select(Task).where(Task.workspace_id == workspace.id, Task.status != "done"))
    tasks = list(task_result.scalars())
    overdue = sum(1 for task in tasks if task.due_at and task.due_at < now)
    due_today = sum(1 for task in tasks if task.due_at and day_start <= task.due_at < day_end)

    calendar_result = await db.execute(
        select(CalendarEvent).where(
            CalendarEvent.workspace_id == workspace.id,
            CalendarEvent.status != "cancelled",
            CalendarEvent.start_at < day_end,
            CalendarEvent.end_at > day_start,
        )
    )
    meetings = list(calendar_result.scalars())

    accounts_result = await db.execute(
        select(SourceAccount).where(
            SourceAccount.workspace_id == workspace.id,
            SourceAccount.connector_type != "demo",
            SourceAccount.status.in_(["active", "degraded", "auth_required"]),
        )
    )
    accounts = list(accounts_result.scalars())
    stale_cutoff = now - timedelta(minutes=max(30, get_settings().sync_interval_minutes * 3))
    stale = [
        account
        for account in accounts
        if account.status in {"degraded", "auth_required"}
        or (account.last_success_at is None or account.last_success_at < stale_cutoff)
    ]
    local_label = now.astimezone(_zone(user.timezone)).strftime("%d.%m.%Y")
    if kind == "morning":
        title = f"Утренняя сводка · {local_label}"
        lines = [
            f"Доброе утро! Панорама «{workspace.name}» на {local_label}.",
            f"• Важных событий без обработки: {unread} (критических: {critical}).",
            f"• Задач на сегодня: {due_today}, просрочено: {overdue}.",
            f"• Встреч в календаре сегодня: {len(meetings)}.",
        ]
    else:
        title = f"Вечерняя сводка · {local_label}"
        done_today = sum(
            1 for task in tasks if task.status == "done" and task.updated_at and task.updated_at >= day_start
        )
        lines = [
            f"Итоги дня в пространстве «{workspace.name}» на {local_label}.",
            f"• Важных событий за день: {len(important)}, из них непрочитанных: {unread}.",
            f"• Задач выполнено сегодня: {done_today}; остаётся открытых: {len(tasks)} (просрочено: {overdue}).",
            f"• Встреч в календаре сегодня: {len(meetings)}.",
        ]
    if stale:
        lines.append("• Неполные данные: проверьте интеграции — " + ", ".join(a.display_name for a in stale[:3]) + ".")
    else:
        lines.append("• Все подключённые интеграции синхронизированы.")
    lines.append(f"Данные SYNODA на {now.astimezone(_zone(user.timezone)).strftime('%H:%M')}.")
    return title, "\n".join(lines)


async def create_due_briefings(db: AsyncSession, *, now: datetime | None = None) -> int:
    current = now or utcnow()
    workspaces_result = await db.execute(
        select(Workspace, User, UserSettings)
        .join(User, Workspace.owner_id == User.id)
        .join(UserSettings, UserSettings.user_id == User.id)
        .where(Workspace.status == "active", User.status == "active")
    )
    created_count = 0
    for workspace, user, settings in workspaces_result.all():
        local_now = current.astimezone(_zone(user.timezone))
        local_date = local_now.strftime("%Y-%m-%d")
        plan = [
            ("morning", settings.morning_briefing_enabled, settings.morning_briefing_time, time(8, 30)),
            ("evening", settings.evening_briefing_enabled, settings.evening_briefing_time, time(19, 0)),
        ]
        for kind, enabled, time_value, default_time in plan:
            if not enabled:
                continue
            scheduled = _parse_hhmm(time_value, default_time)
            current_minutes = local_now.hour * 60 + local_now.minute
            if current_minutes < _minutes(scheduled):
                continue
            # Catch-up policy: one summary per local day, no backlog of old summaries.
            title, body = await _briefing_content(
                db, workspace=workspace, user=user, settings=settings, kind=kind, now=current
            )
            inserted = await _insert_notification(
                db,
                workspace_id=workspace.id,
                user_id=user.id,
                event_id=None,
                channel="in_app",
                kind="briefing",
                title=title,
                body=body,
                priority="normal",
                dedupe_key=f"briefing:{kind}:{workspace.id}:{user.id}:{local_date}",
                status="sent",
                scheduled_for=current,
            )
            if inserted:
                created_count += 1
                tg_token, _tg_api_base = await telegram_transport_for_workspace(db, workspace.id)
                if settings.telegram_notifications_enabled and settings.telegram_chat_id and tg_token:
                    await _insert_notification(
                        db,
                        workspace_id=workspace.id,
                        user_id=user.id,
                        event_id=None,
                        channel="telegram",
                        kind="briefing",
                        title=title,
                        body=f"SYNODA: сводка за {local_now.strftime('%d.%m.%Y')} готова. Откройте защищённый интерфейс, чтобы прочитать.",
                        priority="normal",
                        dedupe_key=f"briefing:{kind}:{workspace.id}:{user.id}:{local_date}:telegram",
                        status="pending",
                        scheduled_for=current,
                    )
    await db.flush()
    return created_count
