from __future__ import annotations

from fastapi import APIRouter, Depends
from fastapi.responses import PlainTextResponse
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.api.deps import AuthContext, get_auth
from synoda.core.database import get_db
from synoda.models import Event, Job, Outbox, RawInbox, SourceAccount, Task, utcnow

router = APIRouter(tags=["metrics"])


# Prometheus text exposition; authenticated owner-only (not scraped anonymously).
@router.get("/metrics")
async def metrics(auth: AuthContext = Depends(get_auth), db: AsyncSession = Depends(get_db)) -> PlainTextResponse:
    lines: list[str] = []
    event_counts = (await db.execute(select(Event.priority, func.count(Event.id)).group_by(Event.priority))).all()
    lines.append("# HELP synoda_events_total Events by priority")
    lines.append("# TYPE synoda_events_total gauge")
    for priority, count in event_counts:
        lines.append(f'synoda_events_total{{priority="{priority}"}} {int(count)}')
    job_counts = (await db.execute(select(Job.state, func.count(Job.id)).group_by(Job.state))).all()
    lines.append("# HELP synoda_jobs_total Durable jobs by state")
    lines.append("# TYPE synoda_jobs_total gauge")
    for state, count in job_counts:
        lines.append(f'synoda_jobs_total{{state="{state}"}} {int(count)}')
    outbox_pending = int(
        (
            await db.execute(select(func.count(Outbox.id)).where(Outbox.status.in_(["pending", "processing"])))
        ).scalar_one()
    )
    raw_pending = int(
        (await db.execute(select(func.count(RawInbox.id)).where(RawInbox.processing_state == "pending"))).scalar_one()
    )
    raw_failed = int(
        (await db.execute(select(func.count(RawInbox.id)).where(RawInbox.processing_state == "failed"))).scalar_one()
    )
    lines += [
        "# HELP synoda_outbox_pending Undelivered outbox rows",
        "# TYPE synoda_outbox_pending gauge",
        f"synoda_outbox_pending {outbox_pending}",
        "# HELP synoda_raw_inbox_pending Raw inbox rows waiting for normalization",
        "# TYPE synoda_raw_inbox_pending gauge",
        f"synoda_raw_inbox_pending {raw_pending}",
        "# HELP synoda_raw_inbox_failed Raw inbox rows rejected or failed",
        "# TYPE synoda_raw_inbox_failed gauge",
        f"synoda_raw_inbox_failed {raw_failed}",
    ]
    account_counts = (
        await db.execute(select(SourceAccount.status, func.count(SourceAccount.id)).group_by(SourceAccount.status))
    ).all()
    lines.append("# HELP synoda_integrations_total Integrations by status")
    lines.append("# TYPE synoda_integrations_total gauge")
    for status_value, count in account_counts:
        lines.append(f'synoda_integrations_total{{status="{status_value}"}} {int(count)}')
    open_tasks = int((await db.execute(select(func.count(Task.id)).where(Task.status != "done"))).scalar_one())
    lines += [
        "# HELP synoda_open_tasks Open tasks across workspaces",
        "# TYPE synoda_open_tasks gauge",
        f"synoda_open_tasks {open_tasks}",
        "# HELP synoda_last_metrics_timestamp_seconds Unix time of the last scrape",
        "# TYPE synoda_last_metrics_timestamp_seconds gauge",
        f"synoda_last_metrics_timestamp_seconds {utcnow().timestamp():.0f}",
    ]
    return PlainTextResponse("\n".join(lines) + "\n", media_type="text/plain; version=0.0.4; charset=utf-8")
