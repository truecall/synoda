from __future__ import annotations

import asyncio
import json

import pytest

from synoda.api.routes.stream import _event_stream
from synoda.core.database import SessionLocal
from synoda.models import StreamChange

pytestmark = pytest.mark.integration


async def test_event_stream_emits_unname_message_after_cursor_and_is_workspace_scoped(seeded_owner) -> None:  # type: ignore[no-untyped-def]
    workspace_id = seeded_owner["work_id"]
    other_workspace = seeded_owner["personal_id"]
    async with SessionLocal() as db:
        db.add_all(
            [
                StreamChange(workspace_id=workspace_id, entity_type="event", entity_id="evt-1", action="created"),
                StreamChange(workspace_id=workspace_id, entity_type="event", entity_id="evt-2", action="updated"),
                StreamChange(
                    workspace_id=other_workspace, entity_type="event", entity_id="evt-foreign", action="created"
                ),
            ]
        )
        await db.commit()

    gen = _event_stream(workspace_id, 0)
    try:
        first = await asyncio.wait_for(anext(gen), timeout=4)
        ready = await asyncio.wait_for(anext(gen), timeout=4)
        update = await asyncio.wait_for(anext(gen), timeout=4)
        assert first.startswith("retry:")
        assert "event: ready" in ready
        # Default SSE message (no "event:" line) so EventSource.onmessage receives it.
        assert "event:" not in update
        assert update.startswith("id: ")
        payload = json.loads(update.split("data: ", 1)[1].strip())
        assert payload["entity_type"] == "event"
        assert payload["entity_id"] == "evt-1"
        assert payload["entity_id"] != "evt-foreign"
        # The next queued update in this workspace is evt-2, never the foreign event.
        second_update = await asyncio.wait_for(anext(gen), timeout=3)
        second_payload = json.loads(second_update.split("data: ", 1)[1].strip())
        assert second_payload["entity_id"] == "evt-2"
        assert "evt-foreign" not in second_update
    finally:
        await gen.aclose()
