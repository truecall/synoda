from __future__ import annotations

import random
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.core.config import get_settings
from synoda.models import Job, utcnow


async def enqueue_job(
    db: AsyncSession,
    kind: str,
    payload: dict[str, Any] | None = None,
    *,
    run_at: datetime | None = None,
    max_attempts: int | None = None,
) -> Job:
    settings = get_settings()
    job = Job(
        kind=kind,
        payload=payload or {},
        state="queued",
        attempts=0,
        max_attempts=max_attempts or settings.worker_max_attempts,
        run_at=run_at or utcnow(),
    )
    db.add(job)
    await db.flush()
    return job


async def claim_next_job(db: AsyncSession, worker_id: str) -> Job | None:
    now = utcnow()
    result = await db.execute(
        select(Job)
        .where(Job.state == "queued", Job.run_at <= now)
        .order_by(Job.run_at.asc(), Job.created_at.asc())
        .with_for_update(skip_locked=True)
        .limit(1)
    )
    job = result.scalar_one_or_none()
    if job is None:
        return None
    job.state = "running"
    job.attempts += 1
    job.locked_at = now
    job.locked_by = worker_id
    job.last_error = None
    await db.commit()
    return job


async def mark_job_succeeded(db: AsyncSession, job: Job) -> None:
    job.state = "succeeded"
    await db.flush()


async def mark_job_failed(
    db: AsyncSession,
    job: Job,
    *,
    retryable: bool,
    error: str,
    retry_after: float | None = None,
) -> None:
    job.last_error = error[:2000]
    if retryable and job.attempts < job.max_attempts:
        base = min(300.0, (2 ** max(0, job.attempts - 1)) * 5.0)
        delay = max(retry_after or 0.0, base + random.uniform(0, 1.5))
        job.state = "queued"
        job.run_at = utcnow() + timedelta(seconds=delay)
        job.locked_at = None
        job.locked_by = None
    else:
        job.state = "dead_letter" if retryable else "failed"


async def recover_stale_jobs(db: AsyncSession, *, stale_after_seconds: int = 900) -> int:
    """Return jobs abandoned by a dead worker to the queue."""
    cutoff = utcnow() - timedelta(seconds=stale_after_seconds)
    result = await db.execute(select(Job).where(Job.state == "running", Job.locked_at < cutoff))
    jobs = list(result.scalars())
    for job in jobs:
        if job.attempts >= job.max_attempts:
            job.state = "dead_letter"
        else:
            job.state = "queued"
            job.run_at = utcnow()
        job.locked_at = None
        job.locked_by = None
        job.last_error = "Worker lease expired; job recovered."
    return len(jobs)


def job_time() -> datetime:
    return datetime.now(UTC)
