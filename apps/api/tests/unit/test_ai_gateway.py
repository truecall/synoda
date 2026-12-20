from __future__ import annotations

import json
from types import SimpleNamespace

import httpx
import pytest
import respx

from synoda.agent.model_gateway import (
    ModelGateway,
    ModelRoute,
    anthropic_messages_from_openai,
    anthropic_tool_from_openai,
)
from synoda.agent.orchestrator import _cost_for_route


def _route(protocol: str = "openai_compatible") -> ModelRoute:
    return ModelRoute(
        name="primary",
        label="Тестовый провайдер",
        base_url="https://llm.test/v1",
        api_key="test-key",
        model="test-model",
        location="external",
        protocol=protocol,
    )


def test_anthropic_tools_and_messages_conversion() -> None:
    tools = [
        {
            "type": "function",
            "function": {
                "name": "list_tasks",
                "description": "Список задач",
                "parameters": {"type": "object", "properties": {"limit": {"type": "integer"}}},
            },
        }
    ]
    converted_tool = anthropic_tool_from_openai(tools[0])
    assert converted_tool == {
        "name": "list_tasks",
        "description": "Список задач",
        "input_schema": {"type": "object", "properties": {"limit": {"type": "integer"}}},
    }
    assert anthropic_tool_from_openai({"type": "function", "function": {}}) is None

    messages = [
        {"role": "system", "content": "Ты SYNODA."},
        {"role": "assistant", "content": "Привет! Чем помочь?"},
        {"role": "user", "content": "Покажи задачи на завтра"},
        {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": "call_1",
                    "type": "function",
                    "function": {"name": "list_tasks", "arguments": '{"limit": 2}'},
                }
            ],
        },
        {"role": "tool", "tool_call_id": "call_1", "content": '{"tasks": []}'},
        {"role": "user", "content": "И коротко перескажи"},
    ]
    system, converted = anthropic_messages_from_openai(messages)
    assert system == "Ты SYNODA."
    # The leading assistant greeting is dropped. Provider history starts with the user.
    assert [message["role"] for message in converted] == ["user", "assistant", "user"]
    assert converted[0]["content"] == [{"type": "text", "text": "Покажи задачи на завтра"}]
    assert converted[1]["content"] == [
        {"type": "tool_use", "id": "call_1", "name": "list_tasks", "input": {"limit": 2}}
    ]
    assert converted[2]["content"] == [
        {"type": "tool_result", "tool_use_id": "call_1", "content": '{"tasks": []}'},
        {"type": "text", "text": "И коротко перескажи"},
    ]


@pytest.mark.asyncio
async def test_anthropic_complete_on_route_handles_tool_use_response() -> None:
    messages = [
        {"role": "system", "content": "Ты SYNODA."},
        {"role": "user", "content": "Покажи задачи"},
    ]
    tools = [
        {
            "type": "function",
            "function": {
                "name": "list_tasks",
                "description": "Список задач",
                "parameters": {"type": "object", "properties": {"limit": {"type": "integer"}}},
            },
        }
    ]
    response_payload = {
        "id": "msg_test",
        "type": "message",
        "role": "assistant",
        "model": "claude-test",
        "content": [
            {"type": "text", "text": "Сейчас посмотрю."},
            {"type": "tool_use", "id": "toolu_1", "name": "list_tasks", "input": {"limit": 3}},
        ],
        "stop_reason": "tool_use",
        "usage": {"input_tokens": 17, "output_tokens": 9},
    }
    with respx.mock(assert_all_called=True) as mock:
        route_mock = mock.post("https://anthropic.test/v1/messages").mock(
            return_value=httpx.Response(200, json=response_payload)
        )
        route = ModelRoute(
            name="primary",
            label="Claude",
            base_url="https://anthropic.test/v1",
            api_key="sk-ant-test",
            model="claude-test",
            location="external",
            protocol="anthropic",
        )
        result = await ModelGateway().complete_on_route(route, messages, tools)
        request = route_mock.calls[0].request
        body = json.loads(request.content)
        assert request.headers["x-api-key"] == "sk-ant-test"
        assert request.headers["anthropic-version"] == "2023-06-01"
        assert body["model"] == "claude-test"
        assert body["max_tokens"] == 2048
        assert body["system"] == "Ты SYNODA."
        assert body["messages"] == [{"role": "user", "content": [{"type": "text", "text": "Покажи задачи"}]}]
        assert body["tools"][0]["name"] == "list_tasks"
        assert "input_schema" in body["tools"][0]
        assert "function" not in body["tools"][0]
    assert result.content == "Сейчас посмотрю."
    assert result.input_tokens == 17 and result.output_tokens == 9
    assert result.raw_finish_reason == "tool_use"
    assert result.model == "claude-test"
    assert len(result.tool_calls) == 1
    call = result.tool_calls[0]
    assert call["id"] == "toolu_1"
    assert call["type"] == "function"
    assert call["function"]["name"] == "list_tasks"
    assert json.loads(call["function"]["arguments"]) == {"limit": 3}


def test_route_specific_cost_and_workspace_filter() -> None:
    route = ModelRoute(
        name="primary",
        label="Платный",
        base_url="https://llm.test/v1",
        api_key=None,
        model="paid-model",
        location="external",
        input_cost_per_million=2.0,
        output_cost_per_million=6.0,
        currency="USD",
    )
    assert _cost_for_route(1_000_000, 1_000_000, route) == 8.0
    local = ModelRoute(
        name="fallback",
        label="Локальный",
        base_url="http://localhost:11434/v1",
        api_key=None,
        model="local",
        location="local",
    )
    rules = [ModelRoute("primary", "Внешний", "https://x.test", "k", "m", "external"), local]
    assert [item.label for item in ModelGateway.filter_allowed(rules, SimpleNamespace(allow_external_ai=False))] == [
        "Локальный"
    ]
    assert len(ModelGateway.filter_allowed(rules, SimpleNamespace(allow_external_ai=True))) == 2
