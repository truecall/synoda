from __future__ import annotations

from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.models import AuditLog, StreamChange, Workspace, utcnow


async def add_audit(
    db: AsyncSession,
    *,
    action: str,
    object_type: str,
    workspace_id: Any | None = None,
    actor_type: str = "user",
    actor_id: Any | None = None,
    object_id: Any | None = None,
    outcome: str = "ok",
    correlation_id: str | None = None,
    details: dict[str, Any] | None = None,
) -> None:
    db.add(
        AuditLog(
            workspace_id=workspace_id,
            actor_type=actor_type,
            actor_id=str(actor_id) if actor_id is not None else None,
            action=action,
            object_type=object_type,
            object_id=str(object_id) if object_id is not None else None,
            outcome=outcome,
            correlation_id=correlation_id,
            details=details or {},
        )
    )


def publish_change(db: AsyncSession, workspace_id: Any, entity_type: str, entity_id: Any, action: str) -> None:
    """Queue an SSE invalidation event in the caller's transaction."""
    db.add(StreamChange(workspace_id=workspace_id, entity_type=entity_type, entity_id=str(entity_id), action=action))


async def publish_global_change(db: AsyncSession, entity_type: str, entity_id: Any, action: str) -> None:
    """Invalidate a global setting in every active workspace's SSE stream."""
    workspace_ids = list((await db.execute(select(Workspace.id).where(Workspace.status == "active"))).scalars())
    now = utcnow()
    db.add_all(
        [
            StreamChange(
                workspace_id=workspace_id,
                entity_type=entity_type,
                entity_id=str(entity_id),
                action=action,
                created_at=now,
            )
            for workspace_id in workspace_ids
        ]
    )
