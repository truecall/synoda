from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.api.deps import AuthContext, get_auth, get_workspace
from synoda.core.database import SessionLocal, get_db
from synoda.models import StreamChange, Workspace

router = APIRouter(tags=["stream"])


async def _event_stream(workspace_id, initial_cursor: int) -> AsyncIterator[str]:  # type: ignore[no-untyped-def]
    cursor = initial_cursor
    idle_ticks = 0
    try:
        yield "retry: 3000\n\n"
        yield f"event: ready\ndata: {json.dumps({'cursor': cursor})}\n\n"
        while True:
            async with SessionLocal() as session:
                rows = list(
                    (
                        await session.execute(
                            select(StreamChange)
                            .where(StreamChange.workspace_id == workspace_id, StreamChange.id > cursor)
                            .order_by(StreamChange.id.asc())
                            .limit(100)
                        )
                    ).scalars()
                )
            if rows:
                for row in rows:
                    cursor = row.id
                    payload = {
                        "id": row.id,
                        "entity_type": row.entity_type,
                        "entity_id": row.entity_id,
                        "action": row.action,
                        "created_at": row.created_at.isoformat(),
                    }
                    # Default (unnamed) SSE message so both EventSource.onmessage and generic listeners work.
                    yield f"id: {row.id}\ndata: {json.dumps(payload)}\n\n"
                idle_ticks = 0
            else:
                idle_ticks += 1
                if idle_ticks >= 8:  # ~16 seconds between comments
                    yield ": keep-alive\n\n"
                    idle_ticks = 0
            await asyncio.sleep(2.0)
    except asyncio.CancelledError:
        return
    except Exception:
        # The client will reconnect automatically; do not leak internal details into the stream.
        yield 'event: reconnect\ndata: {"reason":"stream_interrupted"}\n\n'
        return


@router.get("/stream")
async def stream_changes(
    request: Request,
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> StreamingResponse:
    after = request.query_params.get("after")
    last_event_id = request.headers.get("last-event-id")
    cursor: int | None = None
    for candidate in (after, last_event_id):
        if candidate and candidate.strip().isdigit():
            cursor = int(candidate.strip())
            break
    if cursor is None:
        cursor = int(
            (
                await db.execute(
                    select(func.coalesce(func.max(StreamChange.id), 0)).where(StreamChange.workspace_id == workspace.id)
                )
            ).scalar_one()
        )
    else:
        max_cursor = int(
            (
                await db.execute(
                    select(func.coalesce(func.max(StreamChange.id), 0)).where(StreamChange.workspace_id == workspace.id)
                )
            ).scalar_one()
        )
        cursor = min(cursor, max_cursor)
    workspace_id = workspace.id
    await db.rollback()
    return StreamingResponse(
        _event_stream(workspace_id, cursor),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )
