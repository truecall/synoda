from __future__ import annotations

import json
from datetime import date, datetime
from typing import Any

from fastapi import APIRouter, Depends
from fastapi.responses import Response
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.api.deps import AuthContext, get_auth, get_workspace
from synoda.core.database import get_db
from synoda.models import (
    ActionRequest,
    AIMessage,
    AIThread,
    CalendarEvent,
    Event,
    EventState,
    Memory,
    Observation,
    SourceAccount,
    Task,
    Workspace,
    utcnow,
)
from synoda.services.audit import add_audit
from synoda.services.presenters import (
    action_out,
    calendar_out,
    event_out,
    memory_out,
    message_out,
    observation_out,
    task_out,
    thread_out,
    workspace_out,
)

router = APIRouter(prefix="/export", tags=["export"])


def _json_default(value: Any) -> str:
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    return str(value)


@router.get("")
async def export_workspace(
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> Response:
    accounts = list(
        (
            await db.execute(
                select(SourceAccount)
                .where(SourceAccount.workspace_id == workspace.id)
                .order_by(SourceAccount.created_at)
            )
        ).scalars()
    )
    accounts_by_id = {account.id: account for account in accounts}
    event_rows = (
        await db.execute(
            select(Event, EventState)
            .outerjoin(
                EventState,
                (EventState.event_id == Event.id) & (EventState.user_id == auth.user.id),
            )
            .where(Event.workspace_id == workspace.id)
            .order_by(Event.occurred_at.desc())
        )
    ).all()
    tasks = (
        (await db.execute(select(Task).where(Task.workspace_id == workspace.id).order_by(Task.created_at.desc())))
        .scalars()
        .all()
    )
    calendar = (
        (
            await db.execute(
                select(CalendarEvent)
                .where(CalendarEvent.workspace_id == workspace.id)
                .order_by(CalendarEvent.start_at.desc())
            )
        )
        .scalars()
        .all()
    )
    memories = (
        (await db.execute(select(Memory).where(Memory.workspace_id == workspace.id).order_by(Memory.created_at.desc())))
        .scalars()
        .all()
    )
    observations = (
        (
            await db.execute(
                select(Observation)
                .where(Observation.workspace_id == workspace.id)
                .order_by(Observation.created_at.desc())
            )
        )
        .scalars()
        .all()
    )
    threads = (
        (
            await db.execute(
                select(AIThread).where(AIThread.workspace_id == workspace.id).order_by(AIThread.created_at.desc())
            )
        )
        .scalars()
        .all()
    )
    thread_ids = [thread.id for thread in threads]
    messages_by_thread: dict[Any, list[dict[str, Any]]] = {}
    if thread_ids:
        messages = (
            (
                await db.execute(
                    select(AIMessage).where(AIMessage.thread_id.in_(thread_ids)).order_by(AIMessage.created_at.asc())
                )
            )
            .scalars()
            .all()
        )
        for message in messages:
            messages_by_thread.setdefault(message.thread_id, []).append(message_out(message))
    actions = (
        (
            await db.execute(
                select(ActionRequest)
                .where(ActionRequest.workspace_id == workspace.id)
                .order_by(ActionRequest.created_at.desc())
            )
        )
        .scalars()
        .all()
    )

    payload: dict[str, Any] = {
        "schema_version": 1,
        "exported_at": utcnow().isoformat(),
        "workspace": workspace_out(workspace),
        "source_accounts": [
            {
                "id": str(account.id),
                "connector_type": account.connector_type,
                "display_name": account.display_name,
                "status": account.status,
                "scopes": account.scopes or [],
                "config": account.config or {},
                "last_success_at": account.last_success_at.isoformat() if account.last_success_at else None,
                "last_error_code": account.last_error_code,
            }
            for account in accounts
        ],
        "events": [
            {**event_out(event, account=accounts_by_id.get(event.source_account_id), state=state, include_body=True)}
            for event, state in event_rows
        ],
        "tasks": [
            task_out(task, account=accounts_by_id.get(task.source_account_id) if task.source_account_id else None)
            for task in tasks
        ],
        "calendar": [calendar_out(item) for item in calendar],
        "memories": [memory_out(memory) for memory in memories],
        "observations": [observation_out(observation) for observation in observations],
        "agent_threads": [
            {**thread_out(thread), "messages": messages_by_thread.get(thread.id, [])} for thread in threads
        ],
        "actions": [action_out(action) for action in actions],
    }
    await add_audit(
        db,
        action="workspace.exported",
        object_type="workspace",
        workspace_id=workspace.id,
        actor_id=auth.user.id,
        object_id=workspace.id,
        details={"events": len(event_rows), "memories": len(memories)},
    )
    await db.commit()
    content = json.dumps(payload, ensure_ascii=False, default=_json_default).encode("utf-8")
    filename = f"synoda-export-{workspace.id.hex[:8]}-{date.today().isoformat()}.json"
    return Response(
        content=content,
        media_type="application/json; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )
