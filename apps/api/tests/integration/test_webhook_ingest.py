from __future__ import annotations

from datetime import UTC, datetime

import pytest

from synoda.worker.runner import run_pending_until_idle
from tests.helpers import json_bytes, sign_webhook, webhook_path

pytestmark = pytest.mark.integration


async def _create_webhook(api) -> tuple[dict, str]:  # type: ignore[no-untyped-def]
    response = await api.client.post(
        "/api/v1/integrations",
        json={
            "workspace_id": str(api.owner["work_id"]),
            "connector_type": "webhook",
            "display_name": "Мониторинг",
            "config": {"min_priority": "normal"},
        },
    )
    assert response.status_code == 201, response.text
    data = response.json()
    assert data["webhook_secret"].startswith("whsec_")
    integration = data["integration"]
    assert integration["webhook_url"].endswith(f"/api/v1/webhooks/webhook/{integration['webhook_endpoint_id']}")
    assert "webhook_secret" not in integration
    return integration, data["webhook_secret"]


async def test_repeated_signed_webhook_creates_exactly_one_canonical_event(api) -> None:  # type: ignore[no-untyped-def]
    integration, secret = await _create_webhook(api)
    path = webhook_path(integration)
    payload = {
        "event_type": "alert",
        "id": "evt-cpu-001",
        "subject": "CPU на prod-db-01 выше 95%",
        "message": "Критическая нагрузка продолжается более 5 минут.",
        "severity": "critical",
        "occurred_at": datetime.now(UTC).isoformat(),
        "origin_url": "https://monitoring.example.test/alerts/1",
        "actor": {"display_name": "Мониторинг"},
        "metadata": {"host": "prod-db-01"},
    }
    body = json_bytes(payload)
    headers = sign_webhook(secret, body, delivery="delivery-001")

    # API accepts durably before any worker runs.
    first = await api.client.post(path, content=body, headers=headers)
    assert first.status_code == 202, first.text
    assert first.json() == {"accepted": True, "duplicate": False}
    second = await api.client.post(path, content=body, headers=headers)
    third = await api.client.post(path, content=body, headers=headers)
    assert second.json()["duplicate"] is True
    assert third.json()["duplicate"] is True
    before = await api.client.get(f"/api/v1/events?workspace_id={api.owner['work_id']}")
    assert before.json()["items"] == []

    await run_pending_until_idle()

    after = await api.client.get(f"/api/v1/events?workspace_id={api.owner['work_id']}")
    items = after.json()["items"]
    assert len(items) == 1
    event = items[0]
    assert event["subject"] == payload["subject"]
    assert event["priority"] == "critical"
    assert event["event_type"] == "oncall.alert"
    assert event["source"]["type"] == "webhook"
    assert event["origin_url"] == payload["origin_url"]
    assert event["processing_state"] == "processed"
    assert "Критическая нагрузка" in event["preview"]

    detail = await api.client.get(f"/api/v1/events/{event['id']}")
    assert detail.status_code == 200
    assert "Критическая нагрузка" in detail.json()["event"]["body_text"]

    # Exactly one in-app notification with reason-bearing priority.
    notifications = await api.client.get(f"/api/v1/notifications?workspace_id={api.owner['work_id']}")
    notes = notifications.json()["items"]
    assert len(notes) == 1
    assert notes[0]["priority"] == "critical"
    assert notes[0]["event_id"] == event["id"]

    # Other workspace is isolated.
    personal = await api.client.get(f"/api/v1/events?workspace_id={api.owner['personal_id']}")
    assert personal.json()["items"] == []
    assert await api.client.get(f"/api/v1/events?workspace_id={api.owner['personal_id']}&q=CPU") is not None

    # Full-text search works inside the owner's workspace and finds the event.
    search = await api.client.get(f"/api/v1/search?workspace_id={api.owner['work_id']}&q=нагрузка")
    assert search.status_code == 200
    assert search.json()["counts"]["events"] == 1
    assert search.json()["groups"]["events"][0]["id"] == event["id"]


async def test_webhook_rejects_bad_signature_pause_and_replay(api) -> None:  # type: ignore[no-untyped-def]
    integration, secret = await _create_webhook(api)
    path = webhook_path(integration)
    body = json_bytes({"event_type": "webhook.event", "id": "x-1", "subject": "Тест"})

    bad = sign_webhook("wrong-secret", body, delivery="delivery-bad")
    rejected = await api.client.post(path, content=body, headers=bad)
    assert rejected.status_code == 422
    assert rejected.json()["error"]["code"] == "WEBHOOK_SIGNATURE_INVALID"

    missing = await api.client.post(path, content=body)
    assert missing.status_code == 422
    assert missing.json()["error"]["code"] == "WEBHOOK_SIGNATURE_MISSING"

    # Paused integration refuses new deliveries with a clear retryable response.
    paused = await api.client.patch(f"/api/v1/integrations/{integration['id']}", json={"status": "paused"})
    assert paused.status_code == 200
    assert paused.json()["integration"]["status"] == "paused"
    headers = sign_webhook(secret, body, delivery="delivery-paused")
    paused_response = await api.client.post(path, content=body, headers=headers)
    assert paused_response.status_code == 409
    assert paused_response.json()["error"]["code"] == "WEBHOOK_PAUSED"

    resumed = await api.client.patch(f"/api/v1/integrations/{integration['id']}", json={"status": "active"})
    assert resumed.status_code == 200
    accepted = await api.client.post(path, content=body, headers=headers)
    assert accepted.status_code == 202
    await run_pending_until_idle()
    events = await api.client.get(f"/api/v1/events?workspace_id={api.owner['work_id']}")
    assert len(events.json()["items"]) == 1

    # Rotating secret invalidates the old one; new one works.
    rotated = await api.client.post(f"/api/v1/integrations/{integration['id']}/rotate-webhook-secret")
    assert rotated.status_code == 200
    new_secret = rotated.json()["webhook_secret"]
    assert new_secret != secret
    old_delivery = sign_webhook(secret, body, delivery="delivery-old-secret")
    assert (await api.client.post(path, content=body, headers=old_delivery)).status_code == 422
    new_delivery = sign_webhook(new_secret, body, delivery="delivery-new-secret")
    assert (await api.client.post(path, content=body, headers=new_delivery)).status_code == 202


async def test_disconnect_can_keep_history_or_delete_local_copies(api) -> None:  # type: ignore[no-untyped-def]
    integration, secret = await _create_webhook(api)
    path = webhook_path(integration)
    body = json_bytes({"event_type": "webhook.event", "id": "life-1", "subject": "История webhook"})
    accepted = await api.client.post(path, content=body, headers=sign_webhook(secret, body, delivery="life-1"))
    assert accepted.status_code == 202
    await run_pending_until_idle()
    assert len((await api.client.get(f"/api/v1/events?workspace_id={api.owner['work_id']}")).json()["items"]) == 1

    keep = await api.client.delete(f"/api/v1/integrations/{integration['id']}?delete_local_data=false")
    assert keep.status_code == 200
    events = await api.client.get(f"/api/v1/events?workspace_id={api.owner['work_id']}")
    assert len(events.json()["items"]) == 1
    assert events.json()["items"][0]["source"]["name"] == "Мониторинг"
    integrations = await api.client.get(f"/api/v1/integrations?workspace_id={api.owner['work_id']}")
    assert integrations.json()["items"][0]["status"] == "disabled"
    # Disabled endpoint no longer accepts events.
    fresh_body = json_bytes({"event_type": "webhook.event", "id": "life-2", "subject": "После отключения"})
    disabled = await api.client.post(
        path, content=fresh_body, headers=sign_webhook(secret, fresh_body, delivery="life-2")
    )
    assert disabled.status_code == 404

    # New webhook with delete_local_data removes its own local copies.
    second = await api.client.post(
        "/api/v1/integrations",
        json={"workspace_id": str(api.owner["work_id"]), "connector_type": "webhook", "display_name": "Второй"},
    )
    second_data = second.json()
    second_path = webhook_path(second_data["integration"])
    accepted = await api.client.post(
        second_path,
        content=fresh_body,
        headers=sign_webhook(second_data["webhook_secret"], fresh_body, delivery="life-2"),
    )
    assert accepted.status_code == 202
    await run_pending_until_idle()
    assert len((await api.client.get(f"/api/v1/events?workspace_id={api.owner['work_id']}")).json()["items"]) == 2
    removed = await api.client.delete(f"/api/v1/integrations/{second_data['integration']['id']}?delete_local_data=true")
    assert removed.status_code == 200
    remaining = await api.client.get(f"/api/v1/events?workspace_id={api.owner['work_id']}")
    assert len(remaining.json()["items"]) == 1
    assert remaining.json()["items"][0]["subject"] == "История webhook"
