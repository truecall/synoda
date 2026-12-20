from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

from synoda.models import (
    ActionRequest,
    AgentRun,
    AIMessage,
    AIThread,
    CalendarEvent,
    Event,
    EventState,
    Memory,
    Notification,
    Observation,
    SourceAccount,
    Task,
    User,
    UserSettings,
    Workspace,
)


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() if value else None


def user_out(user: User) -> dict[str, Any]:
    return {
        "id": str(user.id),
        "email": user.email,
        "display_name": user.display_name,
        "locale": user.locale,
        "timezone": user.timezone,
        "status": user.status,
    }


def workspace_out(workspace: Workspace) -> dict[str, Any]:
    return {
        "id": str(workspace.id),
        "name": workspace.name,
        "kind": workspace.kind,
        "description": workspace.description,
        "status": workspace.status,
        "allow_external_ai": workspace.allow_external_ai,
        "created_at": workspace.created_at,
    }


def settings_out(settings: UserSettings) -> dict[str, Any]:
    return {
        "theme": settings.theme,
        "quiet_hours_enabled": settings.quiet_hours_enabled,
        "quiet_hours_start": settings.quiet_hours_start,
        "quiet_hours_end": settings.quiet_hours_end,
        "critical_bypass_quiet_hours": settings.critical_bypass_quiet_hours,
        "morning_briefing_enabled": settings.morning_briefing_enabled,
        "morning_briefing_time": settings.morning_briefing_time,
        "evening_briefing_enabled": settings.evening_briefing_enabled,
        "evening_briefing_time": settings.evening_briefing_time,
        "weather_enabled": settings.weather_enabled,
        "weather_city": settings.weather_city,
        "weather_latitude": settings.weather_latitude,
        "weather_longitude": settings.weather_longitude,
        "telegram_chat_id": settings.telegram_chat_id,
        "telegram_notifications_enabled": settings.telegram_notifications_enabled,
        "daily_notification_limit": settings.daily_notification_limit,
        "ai_background_analysis": settings.ai_background_analysis,
        "retention_days": settings.retention_days,
        "updated_at": settings.updated_at,
    }


def account_out(account: SourceAccount, *, webhook_base_url: str | None = None) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": str(account.id),
        "workspace_id": str(account.workspace_id),
        "connector_type": account.connector_type,
        "display_name": account.display_name,
        "status": account.status,
        "config": account.config or {},
        "scopes": account.scopes or [],
        "webhook_endpoint_id": account.webhook_endpoint_id if account.connector_type == "webhook" else None,
        "last_success_at": _iso(account.last_success_at),
        "last_attempt_at": _iso(account.last_attempt_at),
        "next_retry_at": _iso(account.next_retry_at),
        "next_sync_at": _iso(account.next_sync_at),
        "last_error_code": account.last_error_code,
        "last_error_message": account.last_error_message,
        "failure_count": account.failure_count,
        "created_at": account.created_at,
        "updated_at": account.updated_at,
    }
    if account.webhook_endpoint_id and webhook_base_url:
        out["webhook_url"] = (
            f"{webhook_base_url.rstrip('/')}/api/v1/webhooks/{account.connector_type}/{account.webhook_endpoint_id}"
        )
    return out


def event_state_out(state: EventState | None) -> dict[str, Any]:
    now = datetime.now(UTC)
    snoozed_until = state.snoozed_until if state else None
    return {
        "read": bool(state and state.read_at),
        "read_at": _iso(state.read_at if state else None),
        "archived": bool(state and state.archived_at),
        "archived_at": _iso(state.archived_at if state else None),
        "snoozed": bool(snoozed_until and snoozed_until > now),
        "snoozed_until": _iso(snoozed_until),
        "marked_important": bool(state and state.marked_important),
    }


def event_out(
    event: Event,
    *,
    account: SourceAccount | None = None,
    state: EventState | None = None,
    include_body: bool = False,
) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": str(event.id),
        "workspace_id": str(event.workspace_id),
        "event_type": event.event_type,
        "subject": event.subject,
        "preview": event.body_preview,
        "actor_name": event.actor_name,
        "occurred_at": event.occurred_at,
        "received_at": event.received_at,
        "priority": event.priority,
        "priority_origin": event.priority_origin,
        "priority_reasons": event.priority_reasons or [],
        "processing_state": event.processing_state,
        "group_key": event.group_key,
        "origin_url": event.origin_url,
        "metadata": event.extra or {},
        "source": {
            "id": str(event.source_account_id),
            "type": account.connector_type if account else "unknown",
            "name": account.display_name if account else "Источник",
        },
        "state": event_state_out(state),
        "created_at": event.created_at,
        "updated_at": event.updated_at,
    }
    if include_body:
        out["body_text"] = event.body_text
    return out


def task_out(task: Task, *, account: SourceAccount | None = None, now: datetime | None = None) -> dict[str, Any]:
    current = now or datetime.now(UTC)
    overdue = bool(task.due_at and task.due_at < current and task.status != "done")
    return {
        "id": str(task.id),
        "workspace_id": str(task.workspace_id),
        "source_account_id": str(task.source_account_id) if task.source_account_id else None,
        "source_name": account.display_name if account else "SYNODA",
        "source_type": account.connector_type if account else "local",
        "external_id": task.external_id,
        "is_local": task.source_account_id is None,
        "title": task.title,
        "description": task.description,
        "status": task.status,
        "due_at": task.due_at,
        "owner_name": task.owner_name,
        "origin_url": task.origin_url,
        "priority": task.priority,
        "overdue": overdue,
        "created_at": task.created_at,
        "updated_at": task.updated_at,
    }


def calendar_out(event: CalendarEvent) -> dict[str, Any]:
    return {
        "id": str(event.id),
        "workspace_id": str(event.workspace_id),
        "source_account_id": str(event.source_account_id),
        "external_id": event.external_id,
        "title": event.title,
        "description": event.description,
        "location": event.location,
        "start_at": event.start_at,
        "end_at": event.end_at,
        "timezone": event.timezone,
        "all_day": event.all_day,
        "status": event.status,
        "recurrence_ref": event.recurrence_ref,
        "origin_url": event.origin_url,
        "created_at": event.created_at,
        "updated_at": event.updated_at,
    }


def observation_out(obs: Observation) -> dict[str, Any]:
    return {
        "id": str(obs.id),
        "workspace_id": str(obs.workspace_id),
        "title": obs.title,
        "description": obs.description,
        "condition": obs.condition or {},
        "sources": obs.sources or [],
        "status": obs.status,
        "expires_at": obs.expires_at,
        "last_run_at": obs.last_run_at,
        "last_matched_at": obs.last_matched_at,
        "match_count": obs.match_count,
        "cooldown_minutes": obs.cooldown_minutes,
        "notify": obs.notify,
        "created_at": obs.created_at,
        "updated_at": obs.updated_at,
    }


def thread_out(thread: AIThread) -> dict[str, Any]:
    return {
        "id": str(thread.id),
        "workspace_id": str(thread.workspace_id),
        "title": thread.title,
        "created_at": thread.created_at,
        "updated_at": thread.updated_at,
    }


def message_out(message: AIMessage) -> dict[str, Any]:
    return {
        "id": str(message.id),
        "thread_id": str(message.thread_id),
        "role": message.role,
        "content": message.content,
        "source_refs": message.source_refs or [],
        "run_id": str(message.run_id) if message.run_id else None,
        "created_at": message.created_at,
    }


def memory_out(memory: Memory) -> dict[str, Any]:
    return {
        "id": str(memory.id),
        "workspace_id": str(memory.workspace_id) if memory.workspace_id else None,
        "scope": memory.scope,
        "type": memory.type,
        "key": memory.key,
        "content": memory.content,
        "source_refs": memory.source_refs or [],
        "confidence": memory.confidence,
        "status": memory.status,
        "include_in_ai": memory.include_in_ai,
        "valid_from": memory.valid_from,
        "valid_until": memory.valid_until,
        "version": memory.version,
        "created_at": memory.created_at,
        "updated_at": memory.updated_at,
    }


def run_out(run: AgentRun) -> dict[str, Any]:
    return {
        "id": str(run.id),
        "workspace_id": str(run.workspace_id),
        "thread_id": str(run.thread_id) if run.thread_id else None,
        "trigger_type": run.trigger_type,
        "state": run.state,
        "model_route": run.model_route,
        "model_name": run.model_name,
        "provider": run.provider,
        "error": run.error,
        "input_tokens": run.input_tokens,
        "output_tokens": run.output_tokens,
        "cost": run.cost,
        "currency": run.currency,
        "started_at": run.started_at,
        "completed_at": run.completed_at,
        "created_at": run.created_at,
    }


def action_out(action: ActionRequest) -> dict[str, Any]:
    return {
        "id": str(action.id),
        "workspace_id": str(action.workspace_id),
        "run_id": str(action.run_id) if action.run_id else None,
        "tool_id": action.tool_id,
        "title": action.title,
        "summary": action.summary,
        "target": action.target,
        "canonical_args": action.canonical_args or {},
        "args_hash": action.args_hash,
        "risk": action.risk,
        "approval_state": action.approval_state,
        "expires_at": action.expires_at,
        "decided_at": action.decided_at,
        "created_at": action.created_at,
        "updated_at": action.updated_at,
    }


def notification_out(note: Notification) -> dict[str, Any]:
    return {
        "id": str(note.id),
        "workspace_id": str(note.workspace_id),
        "event_id": str(note.event_id) if note.event_id else None,
        "channel": note.channel,
        "kind": note.kind,
        "title": note.title,
        "body": note.body,
        "priority": note.priority,
        "status": note.status,
        "scheduled_for": note.scheduled_for,
        "sent_at": note.sent_at,
        "read_at": note.read_at,
        "created_at": note.created_at,
    }


def add_days(value: datetime, days: int) -> datetime:
    return value + timedelta(days=days)
