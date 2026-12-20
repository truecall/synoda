from __future__ import annotations

import uuid
from datetime import UTC
from typing import Literal

from fastapi import APIRouter, Depends, Query
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.api.deps import AuthContext, ensure_workspace_access, get_auth, get_workspace
from synoda.core.database import get_db
from synoda.core.errors import ConflictError, NotFoundError
from synoda.models import SourceAccount, Task, Workspace, utcnow
from synoda.schemas import TaskCreate, TaskUpdate
from synoda.services.audit import add_audit, publish_change
from synoda.services.presenters import task_out

router = APIRouter(prefix="/tasks", tags=["tasks"])


async def _task_for_user(
    db: AsyncSession, auth: AuthContext, task_id: uuid.UUID
) -> tuple[Task, Workspace, SourceAccount | None]:
    task = await db.get(Task, task_id)
    if task is None:
        raise NotFoundError("Задача")
    workspace = await ensure_workspace_access(db, auth.user, task.workspace_id)
    account = await db.get(SourceAccount, task.source_account_id) if task.source_account_id else None
    return task, workspace, account


@router.get("")
async def list_tasks(
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
    status: Literal["open", "done", "all"] = Query("open"),
    q: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=200, ge=1, le=500),
) -> dict:
    stmt = (
        select(Task, SourceAccount)
        .outerjoin(SourceAccount, Task.source_account_id == SourceAccount.id)
        .where(Task.workspace_id == workspace.id)
    )
    if status == "open":
        stmt = stmt.where(Task.status != "done")
    elif status == "done":
        stmt = stmt.where(Task.status == "done")
    if q and q.strip():
        pattern = "%" + q.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        stmt = stmt.where(or_(Task.title.ilike(pattern, escape="\\"), Task.description.ilike(pattern, escape="\\")))
    stmt = stmt.order_by(Task.status == "done", Task.due_at.asc().nulls_last(), Task.created_at.desc()).limit(limit)
    rows = (await db.execute(stmt)).all()
    now = utcnow()
    return {"items": [task_out(task, account=account, now=now) for task, account in rows]}


@router.post("", status_code=201)
async def create_task(
    body: TaskCreate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await ensure_workspace_access(db, auth.user, body.workspace_id)
    due_at = body.due_at
    if due_at is not None and due_at.tzinfo is None:
        due_at = due_at.replace(tzinfo=UTC)
    task = Task(
        workspace_id=workspace.id,
        source_account_id=None,
        external_id=None,
        title=body.title.strip(),
        description=body.description.strip(),
        status="todo",
        due_at=due_at,
        priority=body.priority,
    )
    db.add(task)
    await db.flush()
    await add_audit(
        db,
        action="task.created",
        object_type="task",
        workspace_id=workspace.id,
        actor_id=auth.user.id,
        object_id=task.id,
        details={"local": True},
    )
    publish_change(db, workspace.id, "task", task.id, "created")
    await db.commit()
    return {"task": task_out(task, now=utcnow())}


@router.patch("/{task_id}")
async def update_task(
    task_id: uuid.UUID,
    body: TaskUpdate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    task, workspace, account = await _task_for_user(db, auth, task_id)
    if task.source_account_id is not None:
        raise ConflictError(
            "EXTERNAL_TASK_READ_ONLY",
            "Внешняя задача доступна только для чтения. Изменения выполняются в исходной системе.",
        )
    data = body.model_dump(exclude_unset=True)
    changed: list[str] = []
    for key, value in data.items():
        if value is None and key != "due_at":
            continue
        if key == "due_at" and value is not None and value.tzinfo is None:
            value = value.replace(tzinfo=UTC)
        if value is not None and isinstance(value, str):
            value = value.strip()
        if getattr(task, key) != value:
            setattr(task, key, value)
            changed.append(key)
    if changed:
        task.updated_at = utcnow()
        await add_audit(
            db,
            action="task.updated",
            object_type="task",
            workspace_id=workspace.id,
            actor_id=auth.user.id,
            object_id=task.id,
            details={"changed": changed},
        )
        publish_change(db, workspace.id, "task", task.id, "updated")
    await db.commit()
    return {"task": task_out(task, account=account, now=utcnow())}


@router.delete("/{task_id}")
async def delete_task(
    task_id: uuid.UUID,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    task, workspace, _account = await _task_for_user(db, auth, task_id)
    if task.source_account_id is not None:
        raise ConflictError("EXTERNAL_TASK_READ_ONLY", "Внешнюю задачу нельзя удалить из SYNODA.")
    await db.delete(task)
    await add_audit(
        db,
        action="task.deleted",
        object_type="task",
        workspace_id=workspace.id,
        actor_id=auth.user.id,
        object_id=task.id,
    )
    publish_change(db, workspace.id, "task", task_id, "deleted")
    await db.commit()
    return {"ok": True}
