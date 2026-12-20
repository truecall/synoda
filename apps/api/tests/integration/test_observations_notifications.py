from __future__ import annotations

import pytest

from synoda.worker.runner import run_pending_until_idle
from tests.helpers import json_bytes, sign_webhook, webhook_path

pytestmark = pytest.mark.integration


async def _webhook(api, name: str = "Мониторинг") -> tuple[str, str, str]:  # type: ignore[no-untyped-def]
    response = await api.client.post(
        "/api/v1/integrations",
        json={"workspace_id": str(api.owner["work_id"]), "connector_type": "webhook", "display_name": name},
    )
    assert response.status_code == 201, response.text
    data = response.json()
    return data["integration"]["id"], webhook_path(data["integration"]), data["webhook_secret"]


async def _send(api, path: str, secret: str, payload: dict, delivery: str) -> None:  # type: ignore[no-untyped-def]
    body = json_bytes(payload)
    response = await api.client.post(path, content=body, headers=sign_webhook(secret, body, delivery=delivery))
    assert response.status_code == 202, response.text


async def test_observation_escalates_and_notifies_once_per_cooldown(api) -> None:  # type: ignore[no-untyped-def]
    _, path, secret = await _webhook(api)
    obs_response = await api.client.post(
        "/api/v1/observations",
        json={
            "workspace_id": str(api.owner["work_id"]),
            "title": "Перенос серверов",
            "keywords": ["перенос", "сервер"],
            "match": "any",
            "sources": ["webhook"],
            "cooldown_minutes": 60,
        },
    )
    assert obs_response.status_code == 201, obs_response.text
    observation_id = obs_response.json()["observation"]["id"]

    await _send(
        api,
        path,
        secret,
        {
            "event_type": "email.received",
            "id": "obs-1",
            "subject": "Перенос серверов: ответ получен",
            "preview": "Поставщик подтвердил окно работ.",
            "priority": "normal",
        },
        "obs-1",
    )
    await run_pending_until_idle()

    events = (await api.client.get(f"/api/v1/events?workspace_id={api.owner['work_id']}")).json()["items"]
    assert len(events) == 1
    event = events[0]
    assert event["priority"] == "high"
    assert any("Совпадает с наблюдением" in reason for reason in event["priority_reasons"])
    notes = (await api.client.get(f"/api/v1/notifications?workspace_id={api.owner['work_id']}")).json()["items"]
    assert len(notes) == 1
    assert notes[0]["kind"] == "observation"
    assert "Перенос серверов" in notes[0]["title"]

    await _send(
        api,
        path,
        secret,
        {
            "event_type": "email.received",
            "id": "obs-2",
            "subject": "Ещё один перенос серверов",
            "preview": "Повторное совпадение в том же окне.",
            "priority": "normal",
        },
        "obs-2",
    )
    await run_pending_until_idle()
    events = (await api.client.get(f"/api/v1/events?workspace_id={api.owner['work_id']}")).json()["items"]
    second = next(item for item in events if item["metadata"].get("delivery_key") == "wh:obs-2")
    assert second["priority"] == "high"
    assert second["priority_reasons"]
    # Cooldown dedupe suppresses a second notification within the same bucket.
    notes = (await api.client.get(f"/api/v1/notifications?workspace_id={api.owner['work_id']}")).json()["items"]
    assert len(notes) == 1

    observations = (await api.client.get(f"/api/v1/observations?workspace_id={api.owner['work_id']}")).json()["items"]
    matched = next(item for item in observations if item["id"] == observation_id)
    assert matched["match_count"] == 2
    assert matched["last_matched_at"] is not None


async def test_quiet_hours_suppress_high_but_critical_bypasses(api) -> None:  # type: ignore[no-untyped-def]
    _, path, secret = await _webhook(api)
    settings_response = await api.client.patch(
        "/api/v1/settings",
        json={
            "quiet_hours_enabled": True,
            "quiet_hours_start": "00:00",
            "quiet_hours_end": "23:59",
            "critical_bypass_quiet_hours": True,
            "daily_notification_limit": 20,
            "morning_briefing_enabled": False,
            "evening_briefing_enabled": False,
        },
    )
    assert settings_response.status_code == 200, settings_response.text

    await _send(
        api,
        path,
        secret,
        {
            "event_type": "task.updated",
            "id": "quiet-high",
            "subject": "Высокий приоритет в тихий час",
            "priority": "high",
        },
        "quiet-high",
    )
    await run_pending_until_idle()
    all_notes = (
        await api.client.get(f"/api/v1/notifications?workspace_id={api.owner['work_id']}&include_suppressed=true")
    ).json()["items"]
    high_note = next(note for note in all_notes if note["title"] == "Высокий приоритет в тихий час")
    assert high_note["status"] == "suppressed"
    visible = (await api.client.get(f"/api/v1/notifications?workspace_id={api.owner['work_id']}")).json()["items"]
    assert all(note["title"] != "Высокий приоритет в тихий час" for note in visible)

    await _send(
        api,
        path,
        secret,
        {
            "event_type": "alert",
            "id": "quiet-critical",
            "subject": "Критическая авария в тихий час",
            "severity": "critical",
        },
        "quiet-critical",
    )
    await run_pending_until_idle()
    all_notes = (
        await api.client.get(f"/api/v1/notifications?workspace_id={api.owner['work_id']}&include_suppressed=true")
    ).json()["items"]
    critical_note = next(note for note in all_notes if note["title"] == "Критическая авария в тихий час")
    assert critical_note["status"] == "sent"
    assert critical_note["priority"] == "critical"

    # Mark a notification read; unread count changes accordingly.
    before = (await api.client.get(f"/api/v1/notifications?workspace_id={api.owner['work_id']}")).json()
    read = await api.client.post(f"/api/v1/notifications/{critical_note['id']}/read")
    assert read.status_code == 200
    assert read.json()["notification"]["read_at"] is not None
    after = (await api.client.get(f"/api/v1/notifications?workspace_id={api.owner['work_id']}")).json()
    assert after["unread_count"] == before["unread_count"] - 1


async def test_daily_noncritical_limit_does_not_suppress_critical(api) -> None:  # type: ignore[no-untyped-def]
    _, path, secret = await _webhook(api)
    response = await api.client.patch(
        "/api/v1/settings",
        json={
            "quiet_hours_enabled": False,
            "daily_notification_limit": 1,
            "morning_briefing_enabled": False,
            "evening_briefing_enabled": False,
        },
    )
    assert response.status_code == 200, response.text

    for index in (1, 2):
        await _send(
            api,
            path,
            secret,
            {
                "event_type": "task.updated",
                "id": f"limit-{index}",
                "subject": f"Важное событие {index}",
                "priority": "high",
            },
            f"limit-{index}",
        )
    await _send(
        api,
        path,
        secret,
        {"event_type": "alert", "id": "limit-critical", "subject": "Критично сверх лимита", "severity": "critical"},
        "limit-critical",
    )
    await run_pending_until_idle()
    all_notes = (
        await api.client.get(f"/api/v1/notifications?workspace_id={api.owner['work_id']}&include_suppressed=true")
    ).json()["items"]
    by_title = {note["title"]: note for note in all_notes}
    assert by_title["Важное событие 1"]["status"] == "sent"
    assert by_title["Важное событие 2"]["status"] == "suppressed"
    assert by_title["Критично сверх лимита"]["status"] == "sent"
