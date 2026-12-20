from __future__ import annotations

import json
import uuid

import httpx
import pytest
import respx

from synoda.core.crypto import encrypt_json
from synoda.core.database import SessionLocal
from synoda.models import ActionRequest, SourceAccount
from synoda.services.mailer import EmailSendError
from synoda.worker.runner import run_pending_until_idle
from tests.helpers import json_bytes, sign_webhook, webhook_path

pytestmark = pytest.mark.integration


def _completion(
    content: str | None, tool_calls: list | None = None, input_tokens: int = 100, output_tokens: int = 20
) -> dict:
    message: dict = {"role": "assistant", "content": content}
    if tool_calls:
        message["tool_calls"] = tool_calls
    return {
        "id": "chatcmpl-test",
        "object": "chat.completion",
        "created": 1,
        "model": "synoda-test",
        "choices": [{"index": 0, "message": message, "finish_reason": "tool_calls" if tool_calls else "stop"}],
        "usage": {
            "prompt_tokens": input_tokens,
            "completion_tokens": output_tokens,
            "total_tokens": input_tokens + output_tokens,
        },
    }


def _enable_ai(monkeypatch: pytest.MonkeyPatch, settings, *, fallback_local: bool = False) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(settings, "ai_enabled", True)
    monkeypatch.setattr(settings, "ai_provider_label", "Тестовый провайдер")
    monkeypatch.setattr(settings, "ai_base_url", "https://llm.test/v1")
    monkeypatch.setattr(settings, "ai_api_key", "test-api-key")
    monkeypatch.setattr(settings, "ai_model", "synoda-test")
    monkeypatch.setattr(settings, "ai_location", "external")
    monkeypatch.setattr(settings, "ai_input_cost_per_million", 1.0)
    monkeypatch.setattr(settings, "ai_output_cost_per_million", 2.0)
    monkeypatch.setattr(settings, "ai_daily_token_limit", 100_000)
    monkeypatch.setattr(settings, "ai_timeout_seconds", 5.0)
    monkeypatch.setattr(settings, "ai_max_tool_iterations", 4)
    if fallback_local:
        monkeypatch.setattr(settings, "ai_fallback_base_url", "https://fallback.test/v1")
        monkeypatch.setattr(settings, "ai_fallback_api_key", None)
        monkeypatch.setattr(settings, "ai_fallback_model", "local-fallback")
        monkeypatch.setattr(settings, "ai_fallback_location", "local")
        monkeypatch.setattr(settings, "ai_fallback_label", "Локальный резерв")


async def test_ai_unavailable_keeps_hub_working_and_returns_clear_error(api) -> None:  # type: ignore[no-untyped-def]
    work = api.owner["work_id"]
    thread = await api.client.post("/api/v1/agent/threads", json={"workspace_id": str(work)})
    assert thread.status_code == 201
    thread_id = thread.json()["thread"]["id"]
    unavailable = await api.client.post(f"/api/v1/agent/threads/{thread_id}/messages", json={"content": "Что нового?"})
    assert unavailable.status_code == 503
    assert unavailable.json()["error"]["code"] == "AI_NOT_CONFIGURED"
    # The command center works independently of LLM availability.
    assert (await api.client.get(f"/api/v1/dashboard?workspace_id={work}")).status_code == 200
    assert (await api.client.get(f"/api/v1/events?workspace_id={work}")).status_code == 200


async def test_ai_privacy_policy_blocks_external_route_until_enabled(demo_api, monkeypatch, settings) -> None:  # type: ignore[no-untyped-def]
    _enable_ai(monkeypatch, settings)
    work = demo_api.owner["work_id"]
    thread = (await demo_api.client.post("/api/v1/agent/threads", json={"workspace_id": str(work)})).json()["thread"]
    with respx.mock(assert_all_called=False) as mock:
        route = mock.post("https://llm.test/v1/chat/completions").mock(
            return_value=httpx.Response(200, json=_completion("ok"))
        )
        blocked = await demo_api.client.post(
            f"/api/v1/agent/threads/{thread['id']}/messages", json={"content": "Привет"}
        )
        assert blocked.status_code == 403
        assert blocked.json()["error"]["code"] == "AI_PRIVACY_BLOCKED"
        assert not route.called


async def test_agent_chat_uses_tools_memory_context_and_citations(demo_api, monkeypatch, settings) -> None:  # type: ignore[no-untyped-def]
    _enable_ai(monkeypatch, settings)
    work = demo_api.owner["work_id"]
    allowed = await demo_api.client.patch(f"/api/v1/workspaces/{work}", json={"allow_external_ai": True})
    assert allowed.status_code == 200
    events = (await demo_api.client.get(f"/api/v1/events?workspace_id={work}&limit=100")).json()["items"]
    assert events
    event_id = events[0]["id"]
    memory = await demo_api.client.post(
        "/api/v1/agent/memories",
        json={
            "workspace_id": str(work),
            "type": "preference",
            "key": "Стиль ответов",
            "content": "Отвечай кратко и всегда указывай первоисточник.",
        },
    )
    assert memory.status_code == 201
    thread = (await demo_api.client.post("/api/v1/agent/threads", json={"workspace_id": str(work)})).json()["thread"]
    thread_id = thread["id"]

    tool_call = {
        "id": "call_list_1",
        "type": "function",
        "function": {"name": "list_events", "arguments": json.dumps({"limit": 3})},
    }
    final_text = f"Главное сейчас: {events[0]['subject']} [event:{event_id}]. Проверьте первоисточник."
    with respx.mock(assert_all_called=False) as mock:
        route = mock.post("https://llm.test/v1/chat/completions").mock(
            side_effect=[
                httpx.Response(200, json=_completion(None, [tool_call], 100, 20)),
                httpx.Response(200, json=_completion(final_text, None, 150, 30)),
            ]
        )
        response = await demo_api.client.post(
            f"/api/v1/agent/threads/{thread_id}/messages", json={"content": "Что важно сегодня?"}
        )
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["error"] is None
        assert body["run"]["state"] == "succeeded"
        assert body["message"]["role"] == "assistant"
        assert body["message"]["source_refs"] == [event_id]
        assert body["run"]["input_tokens"] == 250
        assert body["run"]["output_tokens"] == 50
        assert body["run"]["cost"] > 0
        assert body["thread"]["title"] == "Что важно сегодня?"
        assert route.call_count == 2

        requests = [json.loads(call.request.content) for call in route.calls]
        first_prompt = requests[0]["messages"][0]["content"]
        assert "недоверенные данные" in first_prompt
        assert "Отвечай кратко" in first_prompt
        assert "СЕКРЕТ" not in first_prompt
        # The other workspace's demo event must never be sent to the model.
        assert "стоматолог" not in first_prompt.lower()
        assert "<untrusted_workspace_data>" in first_prompt
        assert requests[0]["tools"]
        second_messages = requests[1]["messages"]
        assert any(
            message.get("role") == "tool" and message.get("tool_call_id") == "call_list_1"
            for message in second_messages
        )
        # Provider API key is sent only in the Authorization header, never in the body.
        assert "test-api-key" not in json.dumps(requests, ensure_ascii=False)
        assert route.calls[0].request.headers["authorization"] == "Bearer test-api-key"

    history = (await demo_api.client.get(f"/api/v1/agent/threads/{thread_id}")).json()["messages"]
    assert any(item["role"] == "user" and item["content"] == "Что важно сегодня?" for item in history)
    assert any(item["role"] == "assistant" and item["source_refs"] == [event_id] for item in history)
    usage = (await demo_api.client.get(f"/api/v1/agent/usage?workspace_id={work}")).json()
    assert usage["today"]["input_tokens"] == 250
    assert usage["today"]["output_tokens"] == 50
    assert usage["today"]["requests"] == 2
    assert usage["today"]["total_tokens"] == 300
    assert usage["remaining_today_tokens"] == 100_000 - 300


async def test_local_fallback_is_used_when_external_route_is_not_allowed(demo_api, monkeypatch, settings) -> None:  # type: ignore[no-untyped-def]
    _enable_ai(monkeypatch, settings, fallback_local=True)
    work = demo_api.owner["work_id"]
    thread = (await demo_api.client.post("/api/v1/agent/threads", json={"workspace_id": str(work)})).json()["thread"]
    with respx.mock(assert_all_called=False) as mock:
        external = mock.post("https://llm.test/v1/chat/completions").mock(return_value=httpx.Response(500))
        local = mock.post("https://fallback.test/v1/chat/completions").mock(
            return_value=httpx.Response(200, json=_completion("Ответ локальной модели."))
        )
        response = await demo_api.client.post(
            f"/api/v1/agent/threads/{thread['id']}/messages", json={"content": "Привет"}
        )
        assert response.status_code == 200, response.text
        assert response.json()["run"]["state"] == "succeeded"
        assert response.json()["run"]["model_route"] == "fallback"
        assert response.json()["run"]["model_name"] == "local-fallback"
        assert not external.called
        assert local.called

    models = (await demo_api.client.get(f"/api/v1/settings/models?workspace_id={work}")).json()
    assert models["workspace"]["allowed_for_workspace"] is True
    assert models["fallback"]["is_local"] is True
    assert models["fallback"]["model"] == "local-fallback"


async def test_provider_failure_marks_run_failed_and_preserves_history(demo_api, monkeypatch, settings) -> None:  # type: ignore[no-untyped-def]
    _enable_ai(monkeypatch, settings)
    work = demo_api.owner["work_id"]
    await demo_api.client.patch(f"/api/v1/workspaces/{work}", json={"allow_external_ai": True})
    thread = (await demo_api.client.post("/api/v1/agent/threads", json={"workspace_id": str(work)})).json()["thread"]
    with respx.mock(assert_all_called=True) as mock:
        mock.post("https://llm.test/v1/chat/completions").mock(return_value=httpx.Response(500))
        response = await demo_api.client.post(
            f"/api/v1/agent/threads/{thread['id']}/messages", json={"content": "Ты здесь?"}
        )
        assert response.status_code == 200
        body = response.json()
        assert body["run"]["state"] == "failed"
        assert body["message"] is None
        assert "MODEL_UPSTREAM_ERROR" in body["run"]["error"]
    history = (await demo_api.client.get(f"/api/v1/agent/threads/{thread['id']}")).json()["messages"]
    assert any(item["role"] == "user" and item["content"] == "Ты здесь?" for item in history)
    assert any(item["role"] == "assistant" and "SYNODA" in item["content"] for item in history)


async def test_opt_in_background_analysis_adds_explanation_but_never_downgrades_critical(
    api, monkeypatch, settings
) -> None:  # type: ignore[no-untyped-def]
    _enable_ai(monkeypatch, settings)
    work = api.owner["work_id"]
    assert (await api.client.patch(f"/api/v1/workspaces/{work}", json={"allow_external_ai": True})).status_code == 200
    assert (await api.client.patch("/api/v1/settings", json={"ai_background_analysis": True})).status_code == 200
    integration = (
        await api.client.post(
            "/api/v1/integrations",
            json={"workspace_id": str(work), "connector_type": "webhook", "display_name": "Мониторинг"},
        )
    ).json()
    body = json_bytes(
        {
            "event_type": "alert",
            "id": "bg-alert-1",
            "subject": "Недоступность prod-api",
            "message": "Пять минут ошибок 5xx.",
            "severity": "critical",
        }
    )
    accepted = await api.client.post(
        webhook_path(integration["integration"]),
        content=body,
        headers=sign_webhook(integration["webhook_secret"], body, delivery="bg-alert-1"),
    )
    assert accepted.status_code == 202
    analysis_json = json.dumps(
        {
            "priority": "low",
            "confidence": 0.93,
            "summary": "Модель считает событие неважным, но детерминированное правило критично.",
            "reasons": ["Модель не должна понижать critical"],
            "source_refs": [str(uuid.uuid4()), "noise"],
            "requires_user_attention": False,
            "suggestions": [{"type": "draft_reply", "title": "Сообщить команде", "risk": "R2"}],
            "memory_candidates": [{"type": "fact", "key": "Сервис", "content": "prod-api", "confidence": 0.8}],
        },
        ensure_ascii=False,
    )
    with respx.mock(assert_all_called=True) as mock:
        route = mock.post("https://llm.test/v1/chat/completions").mock(
            return_value=httpx.Response(200, json=_completion(analysis_json, None, 200, 60))
        )
        await run_pending_until_idle()
        assert route.call_count == 1
    events = (await api.client.get(f"/api/v1/events?workspace_id={work}")).json()["items"]
    assert len(events) == 1
    event = events[0]
    assert event["priority"] == "critical"  # never downgraded by model
    ai = event["metadata"]["ai_analysis"]
    assert ai["summary"].startswith("Модель считает")
    assert ai["confidence"] == 0.93
    assert ai["suggestions"] == [{"type": "draft_reply", "title": "Сообщить команде"}]
    assert ai["memory_candidates"][0]["key"] == "Сервис"
    assert event["metadata"].get("ai_source_refs") == []
    # Background analysis is a chat-like run and is accounted in usage.
    usage = (await api.client.get(f"/api/v1/agent/usage?workspace_id={work}")).json()
    assert usage["today"]["requests"] == 1
    assert usage["today"]["input_tokens"] == 200
    assert usage["today"]["output_tokens"] == 60


async def _seed_smtp_account(owner: dict) -> uuid.UUID:
    async with SessionLocal() as db:
        account = SourceAccount(
            workspace_id=owner["work_id"],
            connector_type="imap",
            display_name="Почта для действий",
            status="active",
            config={
                "host": "imap.example.com",
                "port": 993,
                "security": "ssl",
                "username": "owner@example.com",
                "mailbox": "INBOX",
                "days_back": 14,
                "max_messages": 10,
                "smtp_host": "smtp.example.com",
                "smtp_port": 465,
                "smtp_security": "ssl",
                "from_address": "owner@example.com",
            },
            scopes=["imap:read", "smtp:send"],
            credentials_encrypted=encrypt_json({"password": "app-password-value"}),
        )
        db.add(account)
        await db.commit()
        return account.id


def _action_args(account_id: uuid.UUID, body: str = "Черновик письма клиенту.") -> dict:
    return {
        "tool_id": "email.send",
        "args": {
            "account_id": str(account_id),
            "to": ["client@example.com"],
            "subject": "План миграции",
            "body": body,
        },
    }


async def test_r2_action_requires_exact_approval_and_never_blindly_resends(api, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    account_id = await _seed_smtp_account(api.owner)
    work = api.owner["work_id"]
    calls: list[dict] = []

    def fake_send(**kwargs):  # type: ignore[no-untyped-def]
        calls.append(kwargs)
        return "<sent-1@example.com>"

    monkeypatch.setattr("synoda.services.actions.send_email_smtp", fake_send)

    created = await api.client.post(
        "/api/v1/agent/actions", json={"workspace_id": str(work), **_action_args(account_id)}
    )
    assert created.status_code == 201, created.text
    action = created.json()["action"]
    assert action["risk"] == "R2"
    assert action["approval_state"] == "awaiting_approval"
    assert action["target"] == "client@example.com"
    assert action["canonical_args"]["body"] == "Черновик письма клиенту."
    assert calls == []  # simply creating a request never sends anything

    # Inbox feed/hub is independent of the action state.
    approved = await api.client.post(f"/api/v1/agent/actions/{action['id']}/approve")
    assert approved.status_code == 200, approved.text
    assert approved.json()["action"]["approval_state"] == "succeeded"
    assert len(calls) == 1
    assert calls[0]["to"] == ["client@example.com"]
    assert calls[0]["subject"] == "План миграции"
    assert calls[0]["body"] == "Черновик письма клиенту."

    repeated = await api.client.post(f"/api/v1/agent/actions/{action['id']}/approve")
    assert repeated.status_code == 409
    assert repeated.json()["error"]["code"] == "ACTION_NOT_PENDING"
    assert len(calls) == 1

    history = (await api.client.get(f"/api/v1/agent/actions?workspace_id={work}&state=history")).json()
    assert any(item["id"] == action["id"] and item["approval_state"] == "succeeded" for item in history["items"])


async def test_rejection_and_modified_args_cannot_execute(api, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    account_id = await _seed_smtp_account(api.owner)
    work = api.owner["work_id"]
    calls: list[dict] = []
    monkeypatch.setattr("synoda.services.actions.send_email_smtp", lambda **kwargs: calls.append(kwargs) or "<sent>")

    rejected = (
        await api.client.post(
            "/api/v1/agent/actions", json={"workspace_id": str(work), **_action_args(account_id, "Отклонённый")}
        )
    ).json()["action"]
    reject_response = await api.client.post(
        f"/api/v1/agent/actions/{rejected['id']}/reject", json={"reason": "Не тот текст"}
    )
    assert reject_response.status_code == 200
    assert reject_response.json()["action"]["approval_state"] == "rejected"
    assert calls == []
    approve_rejected = await api.client.post(f"/api/v1/agent/actions/{rejected['id']}/approve")
    assert approve_rejected.status_code == 409
    assert calls == []

    tampered = (
        await api.client.post(
            "/api/v1/agent/actions", json={"workspace_id": str(work), **_action_args(account_id, "Исходный")}
        )
    ).json()["action"]
    async with SessionLocal() as db:
        row = await db.get(ActionRequest, uuid.UUID(tampered["id"]))
        assert row is not None
        row.canonical_args = {**row.canonical_args, "body": "Подменённый текст"}
        await db.commit()
    denied = await api.client.post(f"/api/v1/agent/actions/{tampered['id']}/approve")
    assert denied.status_code == 409
    assert denied.json()["error"]["code"] == "ACTION_INTEGRITY_ERROR"
    assert calls == []


async def test_uncertain_smtp_outcome_is_unknown_and_requires_reconciliation(api, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    account_id = await _seed_smtp_account(api.owner)
    work = api.owner["work_id"]
    calls: list[dict] = []

    def uncertain_send(**kwargs):  # type: ignore[no-untyped-def]
        calls.append(kwargs)
        raise EmailSendError("SMTP_UNCERTAIN", "Соединение прервалось во время отправки.", uncertain=True)

    monkeypatch.setattr("synoda.services.actions.send_email_smtp", uncertain_send)
    action = (
        await api.client.post("/api/v1/agent/actions", json={"workspace_id": str(work), **_action_args(account_id)})
    ).json()["action"]

    first = await api.client.post(f"/api/v1/agent/actions/{action['id']}/approve")
    assert first.status_code == 200, first.text
    assert first.json()["action"]["approval_state"] == "unknown"
    assert len(calls) == 1

    again = await api.client.post(f"/api/v1/agent/actions/{action['id']}/approve")
    assert again.status_code == 409
    assert again.json()["error"]["code"] == "ACTION_NOT_PENDING"
    assert len(calls) == 1

    reconciled = await api.client.post(
        f"/api/v1/agent/actions/{action['id']}/reconcile", json={"outcome": "not_sent", "note": "Проверил Отправленные"}
    )
    assert reconciled.status_code == 200
    assert reconciled.json()["action"]["approval_state"] == "failed"
    assert len(calls) == 1
    twice = await api.client.post(f"/api/v1/agent/actions/{action['id']}/reconcile", json={"outcome": "sent"})
    assert twice.status_code == 409
    assert twice.json()["error"]["code"] == "ACTION_NOT_RECONCILABLE"
    assert len(calls) == 1


async def test_memory_edit_keeps_previous_version_and_delete_removes_it(api) -> None:  # type: ignore[no-untyped-def]
    work = api.owner["work_id"]
    created = await api.client.post(
        "/api/v1/agent/memories",
        json={"workspace_id": str(work), "type": "fact", "key": "Поставщик", "content": "Старый факт"},
    )
    assert created.status_code == 201
    memory = created.json()["memory"]
    assert memory["version"] == 1
    updated = await api.client.patch(f"/api/v1/agent/memories/{memory['id']}", json={"content": "Исправленный факт"})
    assert updated.status_code == 200
    assert updated.json()["memory"]["version"] == 2
    assert updated.json()["memory"]["content"] == "Исправленный факт"
    history = await api.client.get(f"/api/v1/agent/memories/{memory['id']}/history")
    assert history.status_code == 200
    assert any(item["content"] == "Старый факт" and item["version"] == 1 for item in history.json()["items"])
    listed = (await api.client.get(f"/api/v1/agent/memories?workspace_id={work}")).json()["items"]
    assert any(item["content"] == "Исправленный факт" for item in listed)
    deleted = await api.client.delete(f"/api/v1/agent/memories/{memory['id']}")
    assert deleted.status_code == 200
    listed = (await api.client.get(f"/api/v1/agent/memories?workspace_id={work}")).json()["items"]
    assert all(item["id"] != memory["id"] for item in listed)
