from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest
import respx
from sqlalchemy import select

from synoda.core.database import SessionLocal
from synoda.models import Notification, SourceAccount
from synoda.services.notifications import deliver_pending_notifications
from synoda.worker.runner import run_pending_until_idle

pytestmark = pytest.mark.integration


async def test_mcp_task_connector_syncs_tasks_and_deduplicates(api) -> None:  # type: ignore[no-untyped-def]
    work = api.owner["work_id"]
    due_soon = (datetime.now(UTC) + timedelta(hours=10)).isoformat()
    tasks = [
        {
            "id": "TRACK-101",
            "title": "Перенести задачи из старого трекера",
            "description": "Проверить статусы и сроки",
            "status": "in_progress",
            "due_date": due_soon,
            "assignee": {"name": "Иван"},
            "url": "https://tracker.example/tasks/101",
            "updated_at": "2026-12-20T10:00:00Z",
        },
        {
            "id": "TRACK-102",
            "title": "Сверить теги",
            "description": "Не начинать до переноса",
            "status": "done",
            "due_date": "2026-12-19",
            "priority": 1,
            "updated_at": "2026-12-19T11:00:00Z",
        },
    ]
    calls: list[dict[str, Any]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        method = payload.get("method")
        request_id = payload.get("id")
        calls.append({"method": method, "headers": dict(request.headers), "payload": payload})
        if method == "initialize":
            return httpx.Response(
                200,
                headers={"mcp-session-id": "session-test-1", "content-type": "application/json"},
                json={
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "result": {
                        "protocolVersion": "2025-06-18",
                        "capabilities": {"tools": {}},
                        "serverInfo": {"name": "mock", "version": "1.0"},
                    },
                },
            )
        if method == "notifications/initialized":
            return httpx.Response(202, headers={"content-type": "application/json"})
        if method == "tools/list":
            return httpx.Response(
                200,
                json={
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "result": {
                        "tools": [
                            {"name": "create_task", "description": "Create a new task"},
                            {"name": "tasks_list", "description": "List tasks in a project"},
                        ]
                    },
                },
            )
        if method == "tools/call":
            return httpx.Response(
                200,
                json={
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "result": {
                        "structuredContent": {"data": {"tasks": tasks}},
                        "content": [{"type": "text", "text": json.dumps({"tasks": tasks})}],
                        "isError": False,
                    },
                },
            )
        return httpx.Response(400)

    with respx.mock(assert_all_called=False) as mock:
        mock.post("https://mcp.test/mcp").mock(side_effect=handler)
        mock.delete("https://mcp.test/mcp").mock(return_value=httpx.Response(200))
        created = await api.client.post(
            "/api/v1/integrations",
            json={
                "workspace_id": str(work),
                "connector_type": "mcp",
                "display_name": "Другой трекер",
                "config": {
                    "server_url": "https://mcp.test/mcp",
                    "tool_name": "auto",
                    "tool_arguments": '{"limit": 50}',
                    "result_path": "data.tasks",
                    "field_map": '{"due": "due_date"}',
                    "max_items": 50,
                    "auth_header": "Authorization",
                    "token_prefix": "Bearer ",
                },
                "credentials": {"api_token": "mcp-secret-token"},
            },
        )
        assert created.status_code == 201, created.text
        integration = created.json()["integration"]
        assert integration["connector_type"] == "mcp"
        assert "mcp-secret-token" not in created.text
        assert "mcp-secret-token" not in str(integration)

        await run_pending_until_idle()
        assert [item["method"] for item in calls[:4]] == [
            "initialize",
            "notifications/initialized",
            "tools/list",
            "tools/call",
        ]
        assert calls[0]["payload"]["params"]["clientInfo"]["name"] == "synoda"
        assert calls[0]["headers"]["authorization"] == "Bearer mcp-secret-token"
        assert calls[1]["headers"]["mcp-session-id"] == "session-test-1"
        assert calls[2]["headers"]["mcp-protocol-version"] == "2025-06-18"
        assert calls[3]["payload"]["params"] == {"name": "tasks_list", "arguments": {"limit": 50}}

        tasks_response = await api.client.get(f"/api/v1/tasks?workspace_id={work}&status=all")
        assert tasks_response.status_code == 200, tasks_response.text
        items = tasks_response.json()["items"]
        assert len(items) == 2
        by_external = {item["external_id"]: item for item in items}
        first = by_external["TRACK-101"]
        assert first["title"] == "Перенести задачи из старого трекера"
        assert first["status"] == "in_progress"
        assert first["source_name"] == "Другой трекер"
        assert first["source_type"] == "mcp"
        assert first["is_local"] is False
        assert first["owner_name"] == "Иван"
        assert first["origin_url"] == "https://tracker.example/tasks/101"
        assert first["due_at"] is not None
        assert by_external["TRACK-102"]["status"] == "done"

        events = (await api.client.get(f"/api/v1/events?workspace_id={work}")).json()["items"]
        assert len(events) == 2
        assert all(event["event_type"] == "task.updated" for event in events)
        assert all(event["source"]["id"] == integration["id"] for event in events)
        assert {event["subject"] for event in events} == {
            "Задача: Перенести задачи из старого трекера",
            "Задача: Сверить теги",
        }

        # Second sync returns the same remote tasks: fingerprints are stable, so no new events/tasks.
        reset = await api.client.post(f"/api/v1/integrations/{integration['id']}/sync")
        assert reset.status_code == 200, reset.text
        await run_pending_until_idle()
        assert len((await api.client.get(f"/api/v1/events?workspace_id={work}")).json()["items"]) == 2
        assert len((await api.client.get(f"/api/v1/tasks?workspace_id={work}&status=all")).json()["items"]) == 2

    async with SessionLocal() as db:
        account = (await db.execute(select(SourceAccount).where(SourceAccount.id == integration["id"]))).scalar_one()
        assert account.status == "active"
        assert account.last_success_at is not None
        assert account.last_error_code is None
        assert "mcp-secret-token" not in str(account.config)


async def test_mcp_auth_failure_sets_auth_required_without_leaking_token(api) -> None:  # type: ignore[no-untyped-def]
    work = api.owner["work_id"]

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"error": "unauthorized"})

    with respx.mock(assert_all_called=False) as mock:
        mock.post("https://mcp-auth.test/mcp").mock(side_effect=handler)
        mock.delete("https://mcp-auth.test/mcp").mock(return_value=httpx.Response(200))
        created = await api.client.post(
            "/api/v1/integrations",
            json={
                "workspace_id": str(work),
                "connector_type": "mcp",
                "display_name": "Закрытый MCP",
                "config": {"server_url": "https://mcp-auth.test/mcp", "tool_name": "auto"},
                "credentials": {"api_token": "super-secret-mcp-token"},
            },
        )
        assert created.status_code == 201, created.text
        integration_id = created.json()["integration"]["id"]
        await run_pending_until_idle()
        listed = (await api.client.get(f"/api/v1/integrations?workspace_id={work}")).json()["items"]
        target = next(item for item in listed if item["id"] == integration_id)
        assert target["status"] == "auth_required"
        assert target["last_error_code"] == "MCP_AUTH_REQUIRED"
        assert "super-secret-mcp-token" not in json.dumps(target, ensure_ascii=False)


async def test_telegram_connector_polls_messages_filters_chats_and_sends_with_connector_token(api) -> None:  # type: ignore[no-untyped-def]
    work = api.owner["work_id"]
    token = "123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij"
    api_base = "https://telegram.test"
    now_ts = int(datetime.now(UTC).timestamp())
    updates = [
        {
            "update_id": 1001,
            "message": {
                "message_id": 10,
                "date": now_ts,
                "chat": {"id": 123, "type": "private", "first_name": "Анна", "username": "anna"},
                "from": {"id": 123, "first_name": "Анна", "username": "anna"},
                "text": "Привет из Telegram",
            },
        },
        {
            "update_id": 1002,
            "channel_post": {
                "message_id": 11,
                "date": now_ts,
                "chat": {"id": -100999, "type": "channel", "title": "Новости SYNODA", "username": "synoda_news"},
                "text": "Публикация канала",
            },
        },
        {
            "update_id": 1003,
            "message": {
                "message_id": 12,
                "date": now_ts,
                "chat": {"id": 777, "type": "private", "first_name": "Чужой"},
                "from": {"id": 777, "first_name": "Чужой"},
                "text": "Этот чат не разрешён",
            },
        },
    ]
    get_updates_requests: list[dict[str, Any]] = []

    async def get_updates(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content or b"{}")
        get_updates_requests.append(payload)
        if len(get_updates_requests) == 1:
            return httpx.Response(200, json={"ok": True, "result": updates})
        return httpx.Response(200, json={"ok": True, "result": []})

    send_calls: list[dict[str, Any]] = []

    def send_message(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        send_calls.append({"url": str(request.url), "payload": payload})
        return httpx.Response(200, json={"ok": True, "result": {"message_id": 500}})

    with respx.mock(assert_all_called=False) as mock:
        mock.post(f"{api_base}/bot{token}/getUpdates").mock(side_effect=get_updates)
        mock.post(f"{api_base}/bot{token}/sendMessage").mock(side_effect=send_message)
        created = await api.client.post(
            "/api/v1/integrations",
            json={
                "workspace_id": str(work),
                "connector_type": "telegram",
                "display_name": "Telegram · личный бот",
                "config": {"allowed_chat_ids": "123, -100999", "api_base": api_base, "max_updates": 50},
                "credentials": {"bot_token": token},
            },
        )
        assert created.status_code == 201, created.text
        assert token not in created.text
        integration = created.json()["integration"]
        assert integration["connector_type"] == "telegram"

        await run_pending_until_idle()
        assert len(get_updates_requests) == 1
        assert "offset" not in get_updates_requests[0]
        assert get_updates_requests[0]["allowed_updates"] == [
            "message",
            "edited_message",
            "channel_post",
            "edited_channel_post",
        ]

        events = (await api.client.get(f"/api/v1/events?workspace_id={work}")).json()["items"]
        assert len(events) == 2
        assert all(event["event_type"] == "chat.message" for event in events)
        assert {event["actor_name"] for event in events} == {"Анна", "Новости SYNODA"}
        subjects = {event["subject"] for event in events}
        assert any("Привет из Telegram" in subject for subject in subjects)
        assert any("Публикация канала" in subject for subject in subjects)
        assert all("Этот чат не разрешён" not in event["subject"] for event in events)
        channel_event = next(event for event in events if "Публикация канала" in event["subject"])
        assert channel_event["origin_url"] == "https://t.me/synoda_news/11"

        async with SessionLocal() as db:
            cursor_checkpoint = (
                await db.execute(select(SourceAccount).where(SourceAccount.id == integration["id"]))
            ).scalar_one()
            assert cursor_checkpoint.status == "active"
            assert cursor_checkpoint.config.get("allowed_chat_ids") == [123, -100999]

        # Second sync starts after the last update_id and does not duplicate existing events.
        reset = await api.client.post(f"/api/v1/integrations/{integration['id']}/sync")
        assert reset.status_code == 200, reset.text
        await run_pending_until_idle()
        assert len(get_updates_requests) == 2
        assert get_updates_requests[1]["offset"] == 1004
        assert len((await api.client.get(f"/api/v1/events?workspace_id={work}")).json()["items"]) == 2

        # Outgoing notification uses the connector's token and api_base, not an env token.
        settings_response = await api.client.patch(
            "/api/v1/settings",
            json={
                "telegram_notifications_enabled": True,
                "telegram_chat_id": "123",
                "quiet_hours_enabled": False,
            },
        )
        assert settings_response.status_code == 200, settings_response.text
        async with SessionLocal() as db:
            db.add(
                Notification(
                    workspace_id=work,
                    user_id=api.owner["id"],
                    channel="telegram",
                    kind="event",
                    title="SYNODA",
                    body="Проверка исходящего уведомления",
                    priority="normal",
                    dedupe_key="telegram-outbound-test",
                    status="pending",
                    scheduled_for=datetime.now(UTC) - timedelta(seconds=1),
                )
            )
            await db.commit()
        async with SessionLocal() as db:
            sent = await deliver_pending_notifications(db)
            await db.commit()
        assert sent == 1
        assert len(send_calls) == 1
        assert send_calls[0]["url"] == f"{api_base}/bot{token}/sendMessage"
        assert send_calls[0]["payload"]["chat_id"] == "123"
        assert send_calls[0]["payload"]["text"] == "Проверка исходящего уведомления"
        async with SessionLocal() as db:
            note = (
                await db.execute(select(Notification).where(Notification.dedupe_key == "telegram-outbound-test"))
            ).scalar_one()
            assert note.status == "sent"
