from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.agent.orchestrator import run_chat
from synoda.api.deps import AuthContext, ensure_workspace_access, get_auth, get_workspace
from synoda.core.config import get_settings
from synoda.core.database import get_db
from synoda.core.errors import AppValidationError, NotFoundError
from synoda.models import (
    ActionRequest,
    AgentRun,
    AIMessage,
    AIThread,
    Memory,
    MemoryVersion,
    ModelUsage,
    Workspace,
    utcnow,
)
from synoda.schemas import (
    ActionCreate,
    ActionReconcile,
    ActionReject,
    AgentMessageCreate,
    AgentThreadCreate,
    MemoryCreate,
    MemoryUpdate,
)
from synoda.services.actions import (
    approve_and_execute,
    create_email_action,
    get_action_for_auth,
    reconcile_action,
    reject_action,
)
from synoda.services.audit import add_audit, publish_change
from synoda.services.notifications import local_day_bounds
from synoda.services.presenters import action_out, memory_out, message_out, run_out, thread_out

router = APIRouter(prefix="/agent", tags=["agent"])


async def _thread_for_user(db: AsyncSession, auth: AuthContext, thread_id: uuid.UUID) -> tuple[AIThread, Workspace]:
    thread = await db.get(AIThread, thread_id)
    if thread is None or thread.user_id != auth.user.id:
        raise NotFoundError("Диалог")
    workspace = await ensure_workspace_access(db, auth.user, thread.workspace_id)
    return thread, workspace


@router.get("/threads")
async def list_threads(
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    rows = (
        await db.execute(
            select(AIThread, func.count(AIMessage.id).label("message_count"))
            .outerjoin(AIMessage, AIMessage.thread_id == AIThread.id)
            .where(AIThread.workspace_id == workspace.id, AIThread.user_id == auth.user.id)
            .group_by(AIThread.id)
            .order_by(AIThread.updated_at.desc())
            .limit(100)
        )
    ).all()
    return {"items": [{**thread_out(thread), "message_count": int(count)} for thread, count in rows]}


@router.post("/threads", status_code=201)
async def create_thread(
    body: AgentThreadCreate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await ensure_workspace_access(db, auth.user, body.workspace_id)
    now = utcnow()
    thread = AIThread(
        workspace_id=workspace.id,
        user_id=auth.user.id,
        title=(body.title or "").strip()[:200] or "Новый диалог",
        created_at=now,
        updated_at=now,
    )
    db.add(thread)
    await db.flush()
    greeting = AIMessage(
        thread_id=thread.id,
        role="assistant",
        content=(
            "Я — SYNODA. Помогаю разобраться в событиях, задачах и календаре этого рабочего пространства. "
            "Могу подготовить сводку, найти нужное или подготовить черновик письма — отправка всегда требует вашего подтверждения."
        ),
        source_refs=[],
        created_at=now,
    )
    db.add(greeting)
    await add_audit(
        db,
        action="agent.thread_created",
        object_type="agent_thread",
        workspace_id=workspace.id,
        actor_id=auth.user.id,
        object_id=thread.id,
    )
    publish_change(db, workspace.id, "agent", thread.id, "created")
    await db.commit()
    return {"thread": thread_out(thread)}


@router.get("/threads/{thread_id}")
async def get_thread(
    thread_id: uuid.UUID,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    thread, _workspace = await _thread_for_user(db, auth, thread_id)
    rows = list(
        (
            await db.execute(
                select(AIMessage)
                .where(AIMessage.thread_id == thread.id)
                .order_by(AIMessage.created_at.asc(), AIMessage.id.asc())
                .limit(300)
            )
        ).scalars()
    )
    return {"thread": thread_out(thread), "messages": [message_out(message) for message in rows]}


@router.post("/threads/{thread_id}/messages")
async def send_message(
    thread_id: uuid.UUID,
    body: AgentMessageCreate,
    request: Request,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    thread, workspace = await _thread_for_user(db, auth, thread_id)
    result = await run_chat(
        db,
        thread=thread,
        workspace=workspace,
        user=auth.user,
        content=body.content,
        correlation_id=getattr(request.state, "request_id", None),
    )
    await db.commit()
    return {
        "message": message_out(result["message"]) if result["message"] is not None else None,
        "run": run_out(result["run"]),
        "thread": thread_out(result["thread"]),
        "error": result["error"],
    }


@router.get("/runs/{run_id}")
async def get_run(
    run_id: uuid.UUID,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    run = await db.get(AgentRun, run_id)
    if run is None:
        raise NotFoundError("Запуск агента")
    await ensure_workspace_access(db, auth.user, run.workspace_id)
    return {"run": run_out(run)}


@router.get("/memories")
async def list_memories(
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    rows = list(
        (
            await db.execute(
                select(Memory)
                .where(Memory.workspace_id == workspace.id, Memory.user_id == auth.user.id)
                .order_by(Memory.updated_at.desc())
                .limit(300)
            )
        ).scalars()
    )
    return {"items": [memory_out(memory) for memory in rows], "workspace_id": str(workspace.id)}


@router.post("/memories", status_code=201)
async def create_memory(
    body: MemoryCreate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await ensure_workspace_access(db, auth.user, body.workspace_id)
    memory = Memory(
        workspace_id=workspace.id,
        user_id=auth.user.id,
        scope="personal" if workspace.kind == "personal" else "workspace",
        type=body.type,
        key=body.key.strip(),
        content=body.content.strip(),
        source_refs=body.source_refs,
        confidence=body.confidence,
        status="confirmed",
        include_in_ai=True,
        version=1,
    )
    db.add(memory)
    await db.flush()
    await add_audit(
        db,
        action="memory.created",
        object_type="memory",
        workspace_id=workspace.id,
        actor_id=auth.user.id,
        object_id=memory.id,
        details={"type": memory.type, "version": memory.version},
    )
    publish_change(db, workspace.id, "memory", memory.id, "created")
    await db.commit()
    return {"memory": memory_out(memory)}


async def _memory_for_user(db: AsyncSession, auth: AuthContext, memory_id: uuid.UUID) -> Memory:
    memory = await db.get(Memory, memory_id)
    if memory is None or memory.user_id != auth.user.id:
        raise NotFoundError("Запись памяти")
    if memory.workspace_id is not None:
        await ensure_workspace_access(db, auth.user, memory.workspace_id)
    return memory


@router.patch("/memories/{memory_id}")
async def update_memory(
    memory_id: uuid.UUID,
    body: MemoryUpdate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    memory = await _memory_for_user(db, auth, memory_id)
    data = body.model_dump(exclude_unset=True)
    changed: list[str] = []
    # Every edit keeps a full previous-version snapshot for the audit trail.
    db.add(
        MemoryVersion(
            memory_id=memory.id,
            version=memory.version,
            key=memory.key,
            content=memory.content,
            status=memory.status,
            source_refs=memory.source_refs or [],
            changed_by=auth.user.id,
        )
    )
    for key, value in data.items():
        if isinstance(value, str):
            value = value.strip()
        if value is not None and getattr(memory, key) != value:
            setattr(memory, key, value)
            changed.append(key)
    memory.version = (memory.version or 1) + 1
    memory.updated_at = utcnow()
    await add_audit(
        db,
        action="memory.updated",
        object_type="memory",
        workspace_id=memory.workspace_id,
        actor_id=auth.user.id,
        object_id=memory.id,
        details={"changed": changed, "version": memory.version},
    )
    if memory.workspace_id:
        publish_change(db, memory.workspace_id, "memory", memory.id, "updated")
    await db.commit()
    return {"memory": memory_out(memory)}


@router.delete("/memories/{memory_id}")
async def delete_memory(
    memory_id: uuid.UUID,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    memory = await _memory_for_user(db, auth, memory_id)
    workspace_id = memory.workspace_id
    await db.delete(memory)
    await add_audit(
        db,
        action="memory.deleted",
        object_type="memory",
        workspace_id=workspace_id,
        actor_id=auth.user.id,
        object_id=memory_id,
    )
    if workspace_id:
        publish_change(db, workspace_id, "memory", memory_id, "deleted")
    await db.commit()
    return {"ok": True}


@router.get("/memories/{memory_id}/history")
async def memory_history(
    memory_id: uuid.UUID,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    memory = await _memory_for_user(db, auth, memory_id)
    rows = list(
        (
            await db.execute(
                select(MemoryVersion)
                .where(MemoryVersion.memory_id == memory.id)
                .order_by(MemoryVersion.created_at.desc())
                .limit(100)
            )
        ).scalars()
    )
    return {
        "items": [
            {
                "id": str(row.id),
                "version": row.version,
                "key": row.key,
                "content": row.content,
                "status": row.status,
                "created_at": row.created_at,
            }
            for row in rows
        ]
    }


@router.get("/actions")
async def list_actions(
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
    state: Literal["all", "pending", "history"] = Query("all"),
) -> dict:
    stmt = select(ActionRequest).where(ActionRequest.workspace_id == workspace.id)
    if state == "pending":
        stmt = stmt.where(ActionRequest.approval_state == "awaiting_approval")
    elif state == "history":
        stmt = stmt.where(ActionRequest.approval_state != "awaiting_approval")
    rows = list((await db.execute(stmt.order_by(ActionRequest.created_at.desc()).limit(200))).scalars())
    pending_count = int(
        (
            await db.execute(
                select(func.count(ActionRequest.id)).where(
                    ActionRequest.workspace_id == workspace.id,
                    ActionRequest.approval_state == "awaiting_approval",
                )
            )
        ).scalar_one()
    )
    return {"items": [action_out(action) for action in rows], "pending_count": pending_count}


@router.post("/actions", status_code=201)
async def create_action(
    body: ActionCreate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await ensure_workspace_access(db, auth.user, body.workspace_id)
    if body.tool_id != "email.send":
        raise AppValidationError("Поддерживается только инструмент email.send.")
    action = await create_email_action(db, workspace, body.args, actor_id=auth.user.id)
    await db.commit()
    return {"action": action_out(action)}


@router.post("/actions/{action_id}/approve")
async def approve_action(
    action_id: uuid.UUID,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await get_action_for_auth(db, auth, action_id)
    action = await approve_and_execute(db, action_id, auth.user)
    return {"action": action_out(action)}


@router.post("/actions/{action_id}/reject")
async def reject_action_route(
    action_id: uuid.UUID,
    body: ActionReject,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await get_action_for_auth(db, auth, action_id)
    action = await reject_action(db, action_id, auth.user, reason=body.reason)
    return {"action": action_out(action)}


@router.post("/actions/{action_id}/reconcile")
async def reconcile_action_route(
    action_id: uuid.UUID,
    body: ActionReconcile,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await get_action_for_auth(db, auth, action_id)
    action = await reconcile_action(db, action_id, auth.user, outcome=body.outcome, note=body.note)
    return {"action": action_out(action)}


@router.get("/usage")
async def usage(
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    cfg = get_settings()
    now = utcnow()
    day_start, _day_end = local_day_bounds(now, auth.user.timezone)
    try:
        tz = ZoneInfo(auth.user.timezone)
    except (ZoneInfoNotFoundError, ValueError):
        tz = ZoneInfo("UTC")
    local_now = now.astimezone(tz)
    month_local = local_now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    month_start = month_local.astimezone(UTC)

    async def _aggregate(start: datetime) -> dict[str, Any]:
        row = (
            await db.execute(
                select(
                    func.coalesce(func.sum(ModelUsage.input_tokens), 0),
                    func.coalesce(func.sum(ModelUsage.output_tokens), 0),
                    func.count(ModelUsage.id),
                    func.sum(ModelUsage.cost),
                ).where(ModelUsage.workspace_id == workspace.id, ModelUsage.created_at >= start)
            )
        ).one()
        input_tokens, output_tokens, requests, cost = row
        return {
            "input_tokens": int(input_tokens or 0),
            "output_tokens": int(output_tokens or 0),
            "total_tokens": int(input_tokens or 0) + int(output_tokens or 0),
            "requests": int(requests or 0),
            "cost": float(cost) if cost is not None else None,
            "currency": "USD" if cost is not None else None,
        }

    today = await _aggregate(day_start)
    month = await _aggregate(month_start)
    by_model_rows = (
        await db.execute(
            select(
                ModelUsage.provider,
                ModelUsage.model,
                func.coalesce(func.sum(ModelUsage.input_tokens), 0),
                func.coalesce(func.sum(ModelUsage.output_tokens), 0),
                func.count(ModelUsage.id),
                func.sum(ModelUsage.cost),
            )
            .where(ModelUsage.workspace_id == workspace.id, ModelUsage.created_at >= month_start)
            .group_by(ModelUsage.provider, ModelUsage.model)
            .order_by(func.count(ModelUsage.id).desc())
            .limit(20)
        )
    ).all()
    recent = list(
        (
            await db.execute(
                select(AgentRun)
                .where(AgentRun.workspace_id == workspace.id)
                .order_by(AgentRun.created_at.desc())
                .limit(10)
            )
        ).scalars()
    )
    return {
        "today": today,
        "month": month,
        "daily_token_limit": cfg.ai_daily_token_limit,
        "remaining_today_tokens": max(0, cfg.ai_daily_token_limit - today["total_tokens"]),
        "by_model": [
            {
                "provider": provider,
                "model": model,
                "input_tokens": int(input_tokens or 0),
                "output_tokens": int(output_tokens or 0),
                "requests": int(requests or 0),
                "cost": float(cost) if cost is not None else None,
            }
            for provider, model, input_tokens, output_tokens, requests, cost in by_model_rows
        ],
        "recent_runs": [run_out(run) for run in recent],
    }
