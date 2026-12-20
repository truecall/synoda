from __future__ import annotations

import json
import uuid

import httpx
import pytest
import respx
from sqlalchemy import select

from synoda.core.database import SessionLocal
from synoda.models import AIProvider, AuditLog

pytestmark = pytest.mark.integration


def _completion(
    content: str | None, tool_calls: list | None = None, input_tokens: int = 10, output_tokens: int = 5
) -> dict:
    message: dict = {"role": "assistant", "content": content}
    if tool_calls:
        message["tool_calls"] = tool_calls
    return {
        "id": "chatcmpl-db-provider",
        "object": "chat.completion",
        "created": 1,
        "model": "db-model",
        "choices": [{"index": 0, "message": message, "finish_reason": "tool_calls" if tool_calls else "stop"}],
        "usage": {
            "prompt_tokens": input_tokens,
            "completion_tokens": output_tokens,
            "total_tokens": input_tokens + output_tokens,
        },
    }


async def test_ai_templates_and_provider_crud_routes(api) -> None:  # type: ignore[no-untyped-def]
    work = api.owner["work_id"]
    initial = await api.client.get("/api/v1/settings/ai")
    assert initial.status_code == 200, initial.text
    data = initial.json()
    template_ids = {item["id"] for item in data["templates"]}
    assert {
        "openai",
        "anthropic",
        "deepseek",
        "google",
        "openrouter",
        "groq",
        "mistral",
        "xai",
        "ollama",
        "lmstudio",
        "vllm",
        "custom_openai",
    } <= template_ids
    assert data["providers"] == []
    assert data["effective"]["configured"] is False
    assert data["routes"]["source"] == "none"

    created = await api.client.post(
        "/api/v1/settings/ai/providers",
        json={
            "template_id": "openai",
            "name": "Офисный OpenAI",
            "base_url": "https://api.openai.com/v1",
            "model": "gpt-test-model",
            "api_key": "sk-secret-provider-key-123456",
            "location": "external",
        },
    )
    assert created.status_code == 201, created.text
    out = created.json()
    provider = out["provider"]
    assert provider["is_primary"] is True
    assert provider["has_api_key"] is True
    assert provider["template_label"] == "OpenAI"
    assert "sk-secret-provider-key-123456" not in created.text
    assert out["ai"]["configured"] is True
    assert out["ai"]["source"] == "database"
    assert out["ai"]["model"] == "gpt-test-model"

    async with SessionLocal() as db:
        row = (await db.execute(select(AIProvider).where(AIProvider.id == uuid.UUID(provider["id"])))).scalar_one()
        assert row.api_key_encrypted and "sk-secret-provider-key-123456" not in row.api_key_encrypted
        audits = list((await db.execute(select(AuditLog).where(AuditLog.action == "ai.provider_created"))).scalars())
        assert audits and "sk-secret-provider-key-123456" not in str(audits[-1].details)

    me = (await api.client.get("/api/v1/me")).json()
    assert me["ai"]["configured"] is True
    assert me["ai"]["provider_label"] == "Офисный OpenAI"
    assert me["ai"]["model"] == "gpt-test-model"
    assert me["ai"]["source"] == "database"

    models_before = (await api.client.get(f"/api/v1/settings/models?workspace_id={work}")).json()
    assert models_before["primary"]["configured"] is True
    assert models_before["primary"]["source"] == "database"
    assert models_before["workspace"]["allowed_for_workspace"] is False

    second = await api.client.post(
        "/api/v1/settings/ai/providers",
        json={
            "template_id": "ollama",
            "name": "Локальная Ollama",
            "base_url": "http://host.docker.internal:11434/v1",
            "model": "qwen-test",
            "location": "local",
            "activate": "fallback",
        },
    )
    assert second.status_code == 201, second.text
    local_provider = second.json()["provider"]
    assert local_provider["is_fallback"] is True
    assert local_provider["is_local"] is True
    assert local_provider["has_api_key"] is False

    models_after = (await api.client.get(f"/api/v1/settings/models?workspace_id={work}")).json()
    assert models_after["primary"]["configured"] is True
    assert models_after["fallback"]["configured"] is True
    assert models_after["fallback"]["is_local"] is True
    # A local fallback is allowed even when the workspace has not opted into external AI.
    assert models_after["workspace"]["allowed_for_workspace"] is True

    routes = await api.client.put(
        "/api/v1/settings/ai/routes",
        json={"primary_provider_id": local_provider["id"], "fallback_provider_id": provider["id"]},
    )
    assert routes.status_code == 200, routes.text
    assert routes.json()["routes"]["primary_provider_id"] == local_provider["id"]
    assert routes.json()["routes"]["fallback_provider_id"] == provider["id"]
    after_swap = (await api.client.get("/api/v1/settings/ai")).json()
    by_id = {item["id"]: item for item in after_swap["providers"]}
    assert by_id[local_provider["id"]]["is_primary"] is True and by_id[local_provider["id"]]["is_fallback"] is False
    assert by_id[provider["id"]]["is_fallback"] is True and by_id[provider["id"]]["is_primary"] is False

    same = await api.client.put(
        "/api/v1/settings/ai/routes",
        json={"primary_provider_id": local_provider["id"], "fallback_provider_id": local_provider["id"]},
    )
    assert same.status_code == 422

    patched = await api.client.patch(
        f"/api/v1/settings/ai/providers/{provider['id']}",
        json={"model": "gpt-test-model-2", "name": "OpenAI обновлён"},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["provider"]["model"] == "gpt-test-model-2"
    assert patched.json()["provider"]["has_api_key"] is True
    assert patched.json()["provider"]["last_check_at"] is None
    cleared = await api.client.patch(f"/api/v1/settings/ai/providers/{provider['id']}", json={"clear_api_key": True})
    assert cleared.status_code == 422

    deleted_primary = await api.client.delete(f"/api/v1/settings/ai/providers/{local_provider['id']}")
    assert deleted_primary.status_code == 200
    remaining = (await api.client.get("/api/v1/settings/ai")).json()
    assert len(remaining["providers"]) == 1
    assert remaining["providers"][0]["id"] == provider["id"]
    assert remaining["providers"][0]["is_fallback"] is True
    assert remaining["providers"][0]["is_primary"] is False
    assert remaining["routes"]["source"] == "database"
    assert remaining["effective"]["configured"] is True
    assert remaining["effective"]["model"] == "gpt-test-model-2"
    assert remaining["effective"]["primary_provider_id"] is None

    deleted_last = await api.client.delete(f"/api/v1/settings/ai/providers/{provider['id']}")
    assert deleted_last.status_code == 200
    after_delete = (await api.client.get("/api/v1/settings/ai")).json()
    assert after_delete["providers"] == []
    assert after_delete["effective"]["configured"] is False
    assert after_delete["routes"]["source"] == "none"


async def test_provider_test_connection_masks_secret_and_persists_check_result(api) -> None:  # type: ignore[no-untyped-def]
    created = await api.client.post(
        "/api/v1/settings/ai/providers",
        json={
            "template_id": "custom_openai",
            "name": "Проверяемый провайдер",
            "base_url": "https://check-llm.test/v1",
            "model": "check-model",
            "api_key": "check-secret-key",
            "location": "external",
        },
    )
    assert created.status_code == 201
    provider_id = created.json()["provider"]["id"]

    with respx.mock(assert_all_called=True) as mock:
        route = mock.post("https://check-llm.test/v1/chat/completions").mock(
            side_effect=[
                httpx.Response(200, json=_completion("OK", input_tokens=3, output_tokens=1)),
                httpx.Response(401, json={"error": {"message": "bad key check-secret-key"}}),
            ]
        )
        first = await api.client.post(f"/api/v1/settings/ai/providers/{provider_id}/test")
        assert first.status_code == 200, first.text
        assert first.json()["ok"] is True
        assert first.json()["error"] is None
        assert first.json()["provider"]["last_check_ok"] is True
        assert first.json()["latency_ms"] >= 0
        first_request = route.calls[0].request
        assert first_request.headers["authorization"] == "Bearer check-secret-key"
        body = json.loads(first_request.content)
        assert body["model"] == "check-model"

        second = await api.client.post(f"/api/v1/settings/ai/providers/{provider_id}/test")
        assert second.status_code == 200, second.text
        assert second.json()["ok"] is False
        assert second.json()["error"].startswith("MODEL_AUTH_FAILED:")
        assert "check-secret-key" not in second.text

    listing = await api.client.get("/api/v1/settings/ai")
    assert "check-secret-key" not in listing.text
    listed = next(item for item in listing.json()["providers"] if item["id"] == provider_id)
    assert listed["last_check_ok"] is False
    assert listed["last_check_error"].startswith("MODEL_AUTH_FAILED:")
    assert listed["has_api_key"] is True


async def test_chat_uses_database_provider_without_env_flag_and_respects_workspace_privacy(
    api, monkeypatch, settings
) -> None:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(settings, "ai_enabled", False)
    work = api.owner["work_id"]
    created = await api.client.post(
        "/api/v1/settings/ai/providers",
        json={
            "template_id": "custom_openai",
            "name": "Провайдер из интерфейса",
            "base_url": "https://ui-llm.test/v1",
            "model": "ui-model",
            "api_key": "ui-provider-key",
            "location": "external",
        },
    )
    assert created.status_code == 201
    thread = (await api.client.post("/api/v1/agent/threads", json={"workspace_id": str(work)})).json()["thread"]

    blocked = await api.client.post(f"/api/v1/agent/threads/{thread['id']}/messages", json={"content": "Привет"})
    assert blocked.status_code == 403
    assert blocked.json()["error"]["code"] == "AI_PRIVACY_BLOCKED"

    allowed = await api.client.patch(f"/api/v1/workspaces/{work}", json={"allow_external_ai": True})
    assert allowed.status_code == 200
    with respx.mock(assert_all_called=True) as mock:
        route = mock.post("https://ui-llm.test/v1/chat/completions").mock(
            return_value=httpx.Response(200, json=_completion("Ответ из базы данных."))
        )
        response = await api.client.post(f"/api/v1/agent/threads/{thread['id']}/messages", json={"content": "Привет"})
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["run"]["state"] == "succeeded"
        assert body["run"]["model_name"] == "ui-model"
        assert body["run"]["model_route"] == "primary"
        assert body["message"]["content"] == "Ответ из базы данных."
        request = route.calls[0].request
        assert request.headers["authorization"] == "Bearer ui-provider-key"
        assert json.loads(request.content)["model"] == "ui-model"
    assert "ui-provider-key" not in response.text

    models = (await api.client.get(f"/api/v1/settings/models?workspace_id={work}")).json()
    assert models["source"] == "database"
    assert models["workspace"]["allowed_for_workspace"] is True
