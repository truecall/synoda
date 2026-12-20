from __future__ import annotations

import json
import uuid
from datetime import UTC, datetime
from typing import Any

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.agent.analysis import maybe_enqueue_analysis
from synoda.connectors.types import NormalizedItem, RawEnvelope
from synoda.connectors.webhook import normalize_webhook
from synoda.core.errors import PermanentJobError
from synoda.models import (
    CalendarEvent,
    Event,
    ExternalObject,
    Outbox,
    RawInbox,
    SourceAccount,
    Task,
    User,
    UserSettings,
    Workspace,
)
from synoda.services.audit import add_audit, publish_change
from synoda.services.jobs import enqueue_job
from synoda.services.notifications import handle_event_notifications
from synoda.services.rules import apply_event_rules

_MAX_PREVIEW = 2000


def _validation_summary(exc: ValidationError) -> str:
    parts: list[str] = []
    for error in exc.errors()[:4]:
        location = ".".join(str(p) for p in error.get("loc", ())) or "payload"
        message = str(error.get("msg", "invalid value"))[:200]
        parts.append(f"{location}: {message}")
    return "; ".join(parts) or "invalid payload"


async def insert_raw(
    db: AsyncSession,
    account: SourceAccount,
    *,
    idempotency_key: str,
    payload: dict[str, Any],
    enqueue: bool = True,
) -> uuid.UUID | None:
    """Durably accept one raw item. Returns the new id, or None for an idempotent duplicate."""
    key = idempotency_key.strip()[:255]
    if not key:
        raise ValueError("idempotency_key must not be empty")
    new_id = uuid.uuid4()
    stmt = (
        pg_insert(RawInbox)
        .values(
            id=new_id,
            workspace_id=account.workspace_id,
            source_account_id=account.id,
            idempotency_key=key,
            payload=payload,
            processing_state="pending",
            attempts=0,
            received_at=datetime.now(UTC),
        )
        .on_conflict_do_nothing(constraint="uq_raw_inbox_account_idempotency")
        .returning(RawInbox.id)
    )
    result = await db.execute(stmt)
    raw_id = result.scalar_one_or_none()
    if raw_id is not None and enqueue:
        await enqueue_job(db, "process_raw", {"raw_id": str(raw_id)})
    return raw_id


async def normalize_raw(account: SourceAccount, raw: RawInbox) -> NormalizedItem:
    if account.connector_type == "webhook":
        return normalize_webhook(raw.payload, delivery_key=raw.idempotency_key)
    try:
        envelope = RawEnvelope.model_validate(raw.payload)
    except ValidationError as exc:
        raise PermanentJobError(f"Некорректный конверт источника: {_validation_summary(exc)}") from exc
    return envelope.normalized


async def _upsert_external_object(db: AsyncSession, account: SourceAccount, item: NormalizedItem) -> ExternalObject:
    existing = (
        await db.execute(
            select(ExternalObject).where(
                ExternalObject.source_account_id == account.id,
                ExternalObject.remote_type == item.remote_type,
                ExternalObject.remote_id == item.remote_id,
            )
        )
    ).scalar_one_or_none()
    now = datetime.now(UTC)
    if existing is None:
        obj = ExternalObject(
            workspace_id=account.workspace_id,
            source_account_id=account.id,
            remote_type=item.remote_type,
            remote_id=item.remote_id,
            remote_version=item.remote_version,
            origin_url=item.origin_url,
            title=item.subject[:1000],
            data={"last_occurred_at": item.occurred_at.astimezone(UTC).isoformat()},
            updated_at=now,
        )
        db.add(obj)
        await db.flush()
        return obj
    previous_data = dict(existing.data or {})
    previous_occurred: datetime | None = None
    raw_previous = previous_data.get("last_occurred_at")
    if isinstance(raw_previous, str):
        try:
            previous_occurred = datetime.fromisoformat(raw_previous.replace("Z", "+00:00"))
        except ValueError:
            previous_occurred = None
    if previous_occurred is None or item.occurred_at >= previous_occurred:
        existing.remote_version = item.remote_version or existing.remote_version
        existing.origin_url = item.origin_url or existing.origin_url
        existing.title = item.subject[:1000]
        existing.data = {**previous_data, "last_occurred_at": item.occurred_at.astimezone(UTC).isoformat()}
        existing.updated_at = now
        existing.deleted_at = None
    return existing


async def _upsert_task(db: AsyncSession, account: SourceAccount, payload: dict[str, Any]) -> None:
    external_id = str(payload["external_id"])
    task = (
        await db.execute(select(Task).where(Task.source_account_id == account.id, Task.external_id == external_id))
    ).scalar_one_or_none()
    if task is None:
        task = Task(workspace_id=account.workspace_id, source_account_id=account.id, external_id=external_id)
        db.add(task)
    task.title = str(payload["title"])[:1000]
    task.description = str(payload.get("description") or "")
    task.status = str(payload.get("status") or "todo")
    task.due_at = payload.get("due_at")
    if isinstance(task.due_at, str):
        task.due_at = datetime.fromisoformat(task.due_at.replace("Z", "+00:00"))
    task.owner_name = payload.get("owner_name")
    task.origin_url = payload.get("origin_url")
    task.priority = str(payload.get("priority") or "normal")


async def _upsert_calendar(db: AsyncSession, account: SourceAccount, payload: dict[str, Any]) -> None:
    external_id = str(payload["external_id"])
    row = (
        await db.execute(
            select(CalendarEvent).where(
                CalendarEvent.source_account_id == account.id, CalendarEvent.external_id == external_id
            )
        )
    ).scalar_one_or_none()
    if row is None:
        row = CalendarEvent(workspace_id=account.workspace_id, source_account_id=account.id, external_id=external_id)
        db.add(row)
    row.title = str(payload["title"])[:1000]
    row.description = str(payload.get("description") or "")
    row.location = payload.get("location")
    for field in ("start_at", "end_at"):
        value = payload[field]
        if isinstance(value, str):
            value = datetime.fromisoformat(value.replace("Z", "+00:00"))
        setattr(row, field, value)
    row.timezone = str(payload.get("timezone") or "UTC")
    row.all_day = bool(payload.get("all_day"))
    row.status = str(payload.get("status") or "confirmed")
    row.recurrence_ref = payload.get("recurrence_ref")
    row.origin_url = payload.get("origin_url")


async def process_raw_inbox(db: AsyncSession, raw_id: uuid.UUID | str) -> Event | None:
    raw = (
        await db.execute(select(RawInbox).where(RawInbox.id == uuid.UUID(str(raw_id))).with_for_update())
    ).scalar_one_or_none()
    if raw is None or raw.processing_state == "processed":
        return None
    account = await db.get(SourceAccount, raw.source_account_id)
    if account is None or account.status == "disabled":
        raw.processing_state = "failed"
        raw.last_error = "Источник отключён до обработки события."
        raw.processed_at = datetime.now(UTC)
        return None
    raw.attempts += 1
    try:
        item = await normalize_raw(account, raw)
    except PermanentJobError as exc:
        raw.processing_state = "failed"
        raw.last_error = str(exc)[:2000]
        raw.processed_at = datetime.now(UTC)
        return None
    if account.connector_type == "webhook":
        minimum = str((account.config or {}).get("min_priority") or "normal")
        rank = {"low": 0, "normal": 1, "high": 2, "critical": 3}
        if rank.get(item.priority, 1) < rank.get(minimum, 1):
            item.priority = minimum  # type: ignore[assignment]
            reasons = list(item.priority_reasons or [])
            reasons.append(f"Минимальный приоритет webhook-источника: {minimum}")
            item.priority_reasons = reasons

    existing = (
        await db.execute(
            select(Event).where(
                Event.workspace_id == account.workspace_id,
                Event.source_account_id == account.id,
                Event.dedupe_key == item.dedupe_key,
            )
        )
    ).scalar_one_or_none()
    if existing is not None:
        raw.processing_state = "processed"
        raw.event_id = existing.id
        raw.processed_at = datetime.now(UTC)
        return existing

    now = datetime.now(UTC)
    # Validate structured attachments before creating the event.
    task_payload = item.task.model_dump(mode="json") if item.task else None
    calendar_payload = item.calendar.model_dump(mode="json") if item.calendar else None
    if calendar_payload is not None and calendar_payload["end_at"] <= calendar_payload["start_at"]:
        raise PermanentJobError("Календарное событие имеет некорректный интервал.")
    external = await _upsert_external_object(db, account, item)
    if task_payload is not None:
        await _upsert_task(db, account, task_payload)
    if calendar_payload is not None:
        await _upsert_calendar(db, account, calendar_payload)
    preview = item.preview or item.body[:280]
    event = Event(
        workspace_id=account.workspace_id,
        source_account_id=account.id,
        external_object_id=external.id,
        event_type=item.event_type,
        dedupe_key=item.dedupe_key,
        subject=item.subject,
        body_preview=preview[:1000],
        body_text=item.body[:200_000],
        actor_name=item.actor_name,
        occurred_at=item.occurred_at,
        received_at=raw.received_at,
        priority=item.priority,
        priority_origin="rule",
        priority_reasons=item.priority_reasons or ["Приоритет по умолчанию"],
        processing_state="normalized",
        group_key=item.group_key,
        origin_url=item.origin_url,
        extra=item.extra or {},
    )
    db.add(event)
    await db.flush()
    outbox = Outbox(
        topic="event.created",
        entity_id=str(event.id),
        payload={"event_id": str(event.id)},
        available_at=now,
        status="pending",
        attempts=0,
    )
    db.add(outbox)
    raw.processing_state = "processed"
    raw.event_id = event.id
    raw.processed_at = now
    raw.last_error = None
    await add_audit(
        db,
        action="event.ingested",
        object_type="event",
        workspace_id=event.workspace_id,
        actor_type="system",
        object_id=event.id,
        details={"event_type": event.event_type, "source_account_id": str(account.id)},
    )
    publish_change(db, event.workspace_id, "event", event.id, "created")
    return event


async def process_outbox_row(db: AsyncSession, outbox_id: uuid.UUID | str) -> bool:
    """Apply rule/notification side effects for one outbox record inside the current transaction."""
    row = (
        await db.execute(select(Outbox).where(Outbox.id == uuid.UUID(str(outbox_id))).with_for_update())
    ).scalar_one_or_none()
    if row is None or row.status == "done":
        return False
    if row.status not in {"pending", "processing"}:
        return False
    row.status = "processing"
    row.attempts += 1
    if row.topic != "event.created":
        row.status = "failed"
        row.last_error = f"Unknown outbox topic: {row.topic}"
        return False
    event_id = row.payload.get("event_id") if isinstance(row.payload, dict) else None
    if not event_id:
        row.status = "failed"
        row.last_error = "Outbox event_id is missing."
        return False
    event = await db.get(Event, uuid.UUID(str(event_id)))
    if event is None:
        row.status = "done"
        row.processed_at = datetime.now(UTC)
        return False
    account = await db.get(SourceAccount, event.source_account_id)
    workspace = await db.get(Workspace, event.workspace_id)
    if account is None or workspace is None:
        row.status = "done"
        row.processed_at = datetime.now(UTC)
        return False
    now = datetime.now(UTC)
    matched = await apply_event_rules(db, event, account, now)
    event.processing_state = "processed"
    user = await db.get(User, workspace.owner_id)
    settings = await db.get(UserSettings, workspace.owner_id)
    if settings is None and user is not None:
        settings = UserSettings(user_id=user.id)
        db.add(settings)
        await db.flush()
    if user is not None and settings is not None:
        await handle_event_notifications(
            db,
            event=event,
            account=account,
            workspace=workspace,
            user=user,
            settings=settings,
            matched_observations=matched,
            now=now,
        )
        await maybe_enqueue_analysis(db, event=event, workspace=workspace, settings=settings)
    row.status = "done"
    row.processed_at = now
    row.last_error = None
    publish_change(db, event.workspace_id, "event", event.id, "updated")
    return True


def _json_default(value: Any) -> Any:
    if isinstance(value, datetime):
        return value.astimezone(UTC).isoformat()
    raise TypeError(type(value).__name__)


# Kept for debugging normalized envelopes without accidentally logging message bodies.
def envelope_debug_summary(envelope: RawEnvelope) -> str:
    return json.dumps(
        {
            "idempotency_key": envelope.idempotency_key,
            "event_type": envelope.normalized.event_type,
            "dedupe_key": envelope.normalized.dedupe_key,
        },
        ensure_ascii=False,
    )
