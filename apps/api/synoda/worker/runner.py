from __future__ import annotations

import asyncio
import logging
import os
import socket
import uuid
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.agent.analysis import analyze_event
from synoda.core.config import get_settings
from synoda.core.database import SessionLocal
from synoda.core.errors import PermanentJobError, RetryableJobError
from synoda.models import ActionRequest, AuditLog, Job, Outbox, RawInbox, ToolExecution, utcnow
from synoda.services.actions import expire_actions
from synoda.services.audit import add_audit, publish_change
from synoda.services.ingestion import process_outbox_row, process_raw_inbox
from synoda.services.integrations import enqueue_due_syncs, sync_account
from synoda.services.jobs import claim_next_job, mark_job_failed, mark_job_succeeded, recover_stale_jobs
from synoda.services.notifications import create_due_briefings, deliver_pending_notifications

logger = logging.getLogger(__name__)

SCHEDULER_LOCK_KEY = 746_391_127


async def _handle_job(db: AsyncSession, job: Job) -> None:
    payload = job.payload or {}
    if job.kind == "process_raw":
        raw_id = payload.get("raw_id")
        if not raw_id:
            raise PermanentJobError("process_raw: missing raw_id")
        await process_raw_inbox(db, str(raw_id))
        return
    if job.kind == "sync_account":
        account_id = payload.get("account_id")
        if not account_id:
            raise PermanentJobError("sync_account: missing account_id")
        await sync_account(db, uuid.UUID(str(account_id)))
        return
    if job.kind == "analyze_event":
        event_id = payload.get("event_id")
        if not event_id:
            raise PermanentJobError("analyze_event: missing event_id")
        await analyze_event(db, str(event_id))
        return
    raise PermanentJobError(f"Unknown job kind: {job.kind}")


async def _mark_raw_failed_for_job(db: AsyncSession, job: Job) -> None:
    payload = job.payload or {}
    raw_id = payload.get("raw_id")
    if not raw_id:
        return
    try:
        raw = await db.get(RawInbox, uuid.UUID(str(raw_id)), with_for_update=True)
    except (ValueError, TypeError):
        return
    if raw is not None and raw.processing_state not in {"processed", "failed"}:
        raw.processing_state = "failed"
        raw.last_error = "Фоновая обработка не удалась после нескольких попыток."
        raw.processed_at = utcnow()


async def run_one_job(db: AsyncSession, worker_id: str) -> bool:
    job = await claim_next_job(db, worker_id)
    if job is None:
        return False
    job_id = job.id
    try:
        await _handle_job(db, job)
        await mark_job_succeeded(db, job)
        await db.commit()
    except PermanentJobError as exc:
        await db.rollback()
        stored = await db.get(Job, job_id, with_for_update=True)
        if stored is not None:
            await mark_job_failed(db, stored, retryable=False, error=f"{exc.code}: {exc}")
            await _mark_raw_failed_for_job(db, stored)
            await db.commit()
    except RetryableJobError as exc:
        await db.rollback()
        stored = await db.get(Job, job_id, with_for_update=True)
        if stored is not None:
            await mark_job_failed(db, stored, retryable=True, error=f"{exc.code}: {exc}", retry_after=exc.retry_after)
            if stored.state != "queued":
                await _mark_raw_failed_for_job(db, stored)
            await db.commit()
    except Exception as exc:
        await db.rollback()
        logger.error("Job %s failed with %s", job_id, type(exc).__name__)
        stored = await db.get(Job, job_id, with_for_update=True)
        if stored is not None:
            await mark_job_failed(db, stored, retryable=True, error=f"INTERNAL_ERROR: {type(exc).__name__}")
            if stored.state != "queued":
                await _mark_raw_failed_for_job(db, stored)
            await db.commit()
    return True


async def run_one_outbox(db: AsyncSession) -> bool:
    row_id = (
        await db.execute(
            select(Outbox.id)
            .where(Outbox.status == "pending", Outbox.available_at <= utcnow())
            .order_by(Outbox.available_at.asc(), Outbox.created_at.asc())
            .limit(1)
            .with_for_update(skip_locked=True)
        )
    ).scalar_one_or_none()
    if row_id is None:
        return False
    try:
        await process_outbox_row(db, row_id)
        await db.commit()
    except Exception as exc:
        await db.rollback()
        logger.error("Outbox %s failed with %s", row_id, type(exc).__name__)
        row = await db.get(Outbox, row_id, with_for_update=True)
        if row is not None:
            row.attempts = (row.attempts or 0) + 1
            row.last_error = f"OUTBOX_ERROR: {type(exc).__name__}"
            if row.attempts >= get_settings().worker_max_attempts:
                row.status = "failed"
            else:
                row.status = "pending"
                row.available_at = utcnow() + timedelta(seconds=min(300, 5 * (2 ** min(row.attempts, 6))))
            await db.commit()
    return True


async def drain_notifications_once() -> int:
    async with SessionLocal() as db:
        count = await deliver_pending_notifications(db)
        await db.commit()
        return count


async def run_pending_until_idle(*, max_cycles: int = 500) -> int:
    """Process ready jobs, outbox rows and notification delivery (used by bootstrap and tests)."""
    processed = 0
    worker_id = "inline-bootstrap"
    for _ in range(max_cycles):
        async with SessionLocal() as db:
            did_job = await run_one_job(db, worker_id)
        if did_job:
            processed += 1
            continue
        async with SessionLocal() as db:
            did_outbox = await run_one_outbox(db)
        if did_outbox:
            processed += 1
            continue
        await drain_notifications_once()
        break
    return processed


async def _worker_loop(stop: asyncio.Event) -> None:
    settings = get_settings()
    worker_id = f"{socket.gethostname()}:{os.getpid()}:{uuid.uuid4().hex[:6]}"
    last_recovery = 0.0
    while not stop.is_set():
        did_work = False
        try:
            async with SessionLocal() as db:
                did_work = await run_one_job(db, worker_id)
            if not did_work:
                async with SessionLocal() as db:
                    did_work = await run_one_outbox(db)
            if did_work:
                continue
            async with SessionLocal() as db:
                await deliver_pending_notifications(db)
                await db.commit()
            now_ts = asyncio.get_running_loop().time()
            if now_ts - last_recovery > 60:
                last_recovery = now_ts
                async with SessionLocal() as db:
                    recovered = await recover_stale_jobs(db)
                    if recovered:
                        await db.commit()
            await asyncio.sleep(settings.worker_poll_seconds)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error("Worker loop error: %s", type(exc).__name__)
            await asyncio.sleep(min(10.0, settings.worker_poll_seconds * 2))


async def _recover_unknown_actions(db: AsyncSession, now: datetime) -> int:
    cutoff = now - timedelta(minutes=10)
    rows = list(
        (
            await db.execute(
                select(ActionRequest)
                .where(ActionRequest.approval_state == "executing", ActionRequest.updated_at < cutoff)
                .with_for_update(skip_locked=True)
            )
        ).scalars()
    )
    for action in rows:
        action.approval_state = "unknown"
        action.updated_at = now
        execution = (
            (
                await db.execute(
                    select(ToolExecution)
                    .where(ToolExecution.action_id == action.id)
                    .order_by(ToolExecution.started_at.desc())
                )
            )
            .scalars()
            .first()
        )
        if execution is not None:
            execution.state = "unknown"
            execution.completed_at = execution.completed_at or now
            execution.error = "EXECUTION_LEASE_EXPIRED: Статус неизвестен, требуется сверка с почтовым ящиком."
        await add_audit(
            db,
            action="action.unknown_after_timeout",
            object_type="action_request",
            workspace_id=action.workspace_id,
            actor_type="system",
            object_id=action.id,
            outcome="unknown",
        )
        publish_change(db, action.workspace_id, "action", action.id, "updated")
    return len(rows)


async def _cleanup_retention(db: AsyncSession, now: datetime) -> dict[str, int]:
    cfg = get_settings()
    raw_cutoff = now - timedelta(days=cfg.raw_retention_days)
    audit_cutoff = now - timedelta(days=cfg.audit_retention_days)
    job_cutoff = now - timedelta(days=14)
    raw_result = await db.execute(
        delete(RawInbox).where(
            RawInbox.received_at < raw_cutoff,
            RawInbox.processing_state.in_(["processed", "failed"]),
        )
    )
    audit_result = await db.execute(delete(AuditLog).where(AuditLog.created_at < audit_cutoff))
    job_result = await db.execute(
        delete(Job).where(Job.state.in_(["succeeded", "failed", "dead_letter"]), Job.updated_at < job_cutoff)
    )
    outbox_result = await db.execute(
        delete(Outbox).where(
            Outbox.status.in_(["done", "failed"]), Outbox.processed_at.is_not(None), Outbox.processed_at < raw_cutoff
        )
    )
    return {
        "raw_inbox": int(raw_result.rowcount or 0),
        "audit": int(audit_result.rowcount or 0),
        "jobs": int(job_result.rowcount or 0),
        "outbox": int(outbox_result.rowcount or 0),
    }


async def run_scheduler_tick(now: datetime | None = None) -> dict[str, Any]:
    """One leader-elected scheduler tick. Uses a transaction advisory lock; no double schedules."""
    current = now or utcnow()
    async with SessionLocal() as db:
        got_lock = bool(
            (await db.execute(text("SELECT pg_try_advisory_xact_lock(:key)"), {"key": SCHEDULER_LOCK_KEY})).scalar()
        )
        if not got_lock:
            return {"leader": False}
        result: dict[str, Any] = {"leader": True}
        result["syncs_enqueued"] = await enqueue_due_syncs(db, now=current)
        result["briefings_created"] = await create_due_briefings(db, now=current)
        result["actions_expired"] = await expire_actions(db, now=current)
        result["actions_marked_unknown"] = await _recover_unknown_actions(db, current)
        result["retention"] = await _cleanup_retention(db, current)
        await db.commit()
        return result


async def _scheduler_loop(stop: asyncio.Event) -> None:
    settings = get_settings()
    while not stop.is_set():
        try:
            result = await run_scheduler_tick()
            if result.get("leader"):
                logger.info("scheduler tick completed")
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.error("Scheduler loop error: %s", type(exc).__name__)
        await asyncio.sleep(settings.scheduler_tick_seconds)


async def worker_main() -> None:
    stop = asyncio.Event()
    await _worker_loop(stop)


async def scheduler_main() -> None:
    stop = asyncio.Event()
    await _scheduler_loop(stop)
