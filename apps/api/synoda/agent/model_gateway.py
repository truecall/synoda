from __future__ import annotations

import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any

import httpx
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.core.config import get_settings
from synoda.core.crypto import decrypt_json
from synoda.models import AIProvider, Workspace

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ModelRoute:
    name: str  # "primary" or "fallback"
    label: str
    base_url: str
    api_key: str | None
    model: str
    location: str  # "external" or "local"
    protocol: str = "openai_compatible"  # "openai_compatible" or "anthropic"
    provider_id: str | None = None
    input_cost_per_million: float | None = None
    output_cost_per_million: float | None = None
    currency: str | None = None

    @property
    def display_name(self) -> str:
        return f"{self.label} · {self.model}"


@dataclass
class ChatResult:
    content: str | None
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    input_tokens: int = 0
    output_tokens: int = 0
    model: str = ""
    provider: str = ""
    duration_ms: int = 0
    raw_finish_reason: str | None = None


class ModelError(Exception):
    def __init__(self, code: str, message: str, *, retryable: bool = False, status_code: int | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable
        self.status_code = status_code


class ModelGateway:
    """Model gateway: OpenAI-compatible Chat Completions and Anthropic Messages adapters.

    Routes come from active user-managed providers in the database. If no database route is
    active, the legacy environment-based primary/fallback routes remain supported.
    """

    def env_routes(self) -> list[ModelRoute]:
        cfg = get_settings()
        if not cfg.ai_enabled:
            return []
        routes: list[ModelRoute] = []
        if cfg.ai_primary_configured:
            routes.append(
                ModelRoute(
                    name="primary",
                    label=cfg.ai_provider_label,
                    base_url=str(cfg.ai_base_url).rstrip("/"),
                    api_key=cfg.ai_api_key,
                    model=str(cfg.ai_model),
                    location=cfg.ai_location,
                    protocol="openai_compatible",
                    input_cost_per_million=cfg.ai_input_cost_per_million,
                    output_cost_per_million=cfg.ai_output_cost_per_million,
                    currency="USD"
                    if (cfg.ai_input_cost_per_million is not None or cfg.ai_output_cost_per_million is not None)
                    else None,
                )
            )
        if cfg.ai_fallback_configured:
            routes.append(
                ModelRoute(
                    name="fallback",
                    label=cfg.ai_fallback_label,
                    base_url=str(cfg.ai_fallback_base_url).rstrip("/"),
                    api_key=cfg.ai_fallback_api_key,
                    model=str(cfg.ai_fallback_model),
                    location=cfg.ai_fallback_location,
                    protocol="openai_compatible",
                    input_cost_per_million=cfg.ai_input_cost_per_million,
                    output_cost_per_million=cfg.ai_output_cost_per_million,
                    currency="USD"
                    if (cfg.ai_input_cost_per_million is not None or cfg.ai_output_cost_per_million is not None)
                    else None,
                )
            )
        return routes

    @staticmethod
    def _provider_key(provider: AIProvider) -> str | None:
        if not provider.api_key_encrypted:
            return None
        try:
            data = decrypt_json(provider.api_key_encrypted)
        except ValueError:
            logger.error("Stored API key for AI provider %s cannot be decrypted", provider.id)
            return None
        value = data.get("api_key")
        return str(value) if value else None

    @staticmethod
    def _route_from_provider(provider: AIProvider, role: str) -> ModelRoute:
        return ModelRoute(
            name=role,
            label=provider.name,
            base_url=str(provider.base_url).rstrip("/"),
            api_key=ModelGateway._provider_key(provider),
            model=str(provider.model),
            location=provider.location,
            protocol=provider.protocol,
            provider_id=str(provider.id),
            input_cost_per_million=provider.input_cost_per_million,
            output_cost_per_million=provider.output_cost_per_million,
            currency=provider.currency,
        )

    async def _db_routes(self, db: AsyncSession) -> list[ModelRoute]:
        rows = list(
            (
                await db.execute(
                    select(AIProvider)
                    .where(or_(AIProvider.is_primary.is_(True), AIProvider.is_fallback.is_(True)))
                    .order_by(AIProvider.created_at.asc())
                )
            ).scalars()
        )
        primary = next((row for row in rows if row.is_primary), None)
        fallback = next((row for row in rows if row.is_fallback and (primary is None or row.id != primary.id)), None)
        routes: list[ModelRoute] = []
        if primary is not None:
            routes.append(self._route_from_provider(primary, "primary"))
        if fallback is not None:
            routes.append(self._route_from_provider(fallback, "fallback"))
        return routes

    async def get_effective_routes(self, db: AsyncSession) -> tuple[list[ModelRoute], str]:
        db_routes = await self._db_routes(db)
        if db_routes:
            return db_routes, "database"
        env_routes = self.env_routes()
        if env_routes:
            return env_routes, "env"
        return [], "none"

    async def all_routes(self, db: AsyncSession) -> list[ModelRoute]:
        routes, _source = await self.get_effective_routes(db)
        return routes

    @staticmethod
    def filter_allowed(routes: list[ModelRoute], workspace: Workspace) -> list[ModelRoute]:
        """Apply per-workspace external-AI policy before any content leaves the process."""
        return [route for route in routes if route.location == "local" or workspace.allow_external_ai]

    async def allowed_routes(self, db: AsyncSession, workspace: Workspace) -> list[ModelRoute]:
        return self.filter_allowed(await self.all_routes(db), workspace)

    async def complete_on_route(
        self,
        route: ModelRoute,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
    ) -> ChatResult:
        if route.protocol == "anthropic":
            return await self._complete_anthropic(route, messages, tools)
        return await self._complete_openai(route, messages, tools)

    async def _complete_openai(
        self,
        route: ModelRoute,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
    ) -> ChatResult:
        url = route.base_url + "/chat/completions"
        headers = {"Content-Type": "application/json"}
        if route.api_key:
            headers["Authorization"] = f"Bearer {route.api_key}"
        payload: dict[str, Any] = {
            "model": route.model,
            "messages": messages,
            "temperature": 0.2,
        }
        if tools:
            payload["tools"] = tools
            payload["tool_choice"] = "auto"

        started = time.monotonic()
        data = await self._post(url, headers, payload)
        if data is None and tools:
            # Some OpenAI-compatible backends reject the tools field. Context-only chat is still useful.
            payload.pop("tools", None)
            payload.pop("tool_choice", None)
            data = await self._post(url, headers, payload)
        if data is None:
            raise ModelError("MODEL_UNAVAILABLE", "Модель недоступна. Повторите позже.", retryable=True)
        try:
            choices = data.get("choices") or []
            message = choices[0]["message"]
        except (KeyError, IndexError, TypeError) as exc:
            raise ModelError(
                "MODEL_BAD_RESPONSE", "Модель вернула ответ неожиданного формата.", retryable=True
            ) from exc
        content = message.get("content")
        if isinstance(content, list):
            content = "".join(str(part.get("text") or "") if isinstance(part, dict) else str(part) for part in content)
        tool_calls = message.get("tool_calls") or []
        if not isinstance(tool_calls, list):
            tool_calls = []
        usage = data.get("usage") or {}
        input_tokens = usage.get("prompt_tokens") or usage.get("input_tokens") or 0
        output_tokens = usage.get("completion_tokens") or usage.get("output_tokens") or 0
        return ChatResult(
            content=str(content).strip() if content is not None else None,
            tool_calls=tool_calls,
            input_tokens=int(input_tokens or 0),
            output_tokens=int(output_tokens or 0),
            model=route.model,
            provider=route.label,
            duration_ms=int((time.monotonic() - started) * 1000),
            raw_finish_reason=choices[0].get("finish_reason") if choices else None,
        )

    async def _complete_anthropic(
        self,
        route: ModelRoute,
        messages: list[dict[str, Any]],
        tools: list[dict[str, Any]] | None = None,
    ) -> ChatResult:
        system_text, anthropic_messages = anthropic_messages_from_openai(messages)
        if not anthropic_messages:
            raise ModelError("MODEL_BAD_REQUEST", "Не удалось собрать сообщения для Anthropic API.")
        url = route.base_url + "/messages"
        headers = {"Content-Type": "application/json", "anthropic-version": "2023-06-01"}
        if route.api_key:
            headers["x-api-key"] = route.api_key
        payload: dict[str, Any] = {
            "model": route.model,
            "max_tokens": 2048,
            "messages": anthropic_messages,
            "temperature": 0.2,
        }
        if system_text:
            payload["system"] = system_text
        if tools:
            payload["tools"] = [converted for tool in tools if (converted := anthropic_tool_from_openai(tool))]
        started = time.monotonic()
        data = await self._post_anthropic(url, headers, payload)
        blocks = data.get("content")
        if not isinstance(blocks, list):
            raise ModelError("MODEL_BAD_RESPONSE", "Anthropic вернул ответ неожиданного формата.", retryable=True)
        texts: list[str] = []
        tool_calls: list[dict[str, Any]] = []
        for block in blocks:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "text":
                texts.append(str(block.get("text") or ""))
            elif block.get("type") == "tool_use":
                tool_calls.append(
                    {
                        "id": str(block.get("id") or ""),
                        "type": "function",
                        "function": {
                            "name": str(block.get("name") or ""),
                            "arguments": json.dumps(block.get("input") or {}, ensure_ascii=False),
                        },
                    }
                )
        usage = data.get("usage") or {}
        content = "\n".join(part for part in texts if part).strip() or None
        return ChatResult(
            content=content,
            tool_calls=[call for call in tool_calls if call["function"]["name"]],
            input_tokens=int(usage.get("input_tokens") or 0),
            output_tokens=int(usage.get("output_tokens") or 0),
            model=str(data.get("model") or route.model),
            provider=route.label,
            duration_ms=int((time.monotonic() - started) * 1000),
            raw_finish_reason=str(data.get("stop_reason")) if data.get("stop_reason") else None,
        )

    async def _request(
        self,
        url: str,
        headers: dict[str, str],
        payload: dict[str, Any],
        *,
        protocol: str,
    ) -> httpx.Response:
        settings = get_settings()
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(settings.ai_timeout_seconds, connect=10.0)) as client:
                return await client.post(url, headers=headers, json=payload)
        except httpx.TimeoutException as exc:
            raise ModelError("MODEL_TIMEOUT", "Модель не ответила вовремя.", retryable=True) from exc
        except httpx.TransportError as exc:
            raise ModelError(
                "MODEL_NETWORK_ERROR", "Не удалось подключиться к маршруту модели.", retryable=True
            ) from exc

    @staticmethod
    def _raise_for_status(response: httpx.Response, *, protocol: str) -> None:
        if response.status_code == 400:
            raise ModelError("MODEL_BAD_REQUEST", "Модель отклонила запрос. Проверьте имя модели и совместимость API.")
        if response.status_code in {401, 403}:
            raise ModelError(
                "MODEL_AUTH_FAILED", "Провайдер модели отклонил ключ доступа. Проверьте ключ в настройках ИИ."
            )
        if response.status_code == 404:
            raise ModelError("MODEL_NOT_FOUND", "Модель или endpoint не найдены. Проверьте base URL и имя модели.")
        if response.status_code == 429:
            raise ModelError("MODEL_RATE_LIMITED", "Модель временно ограничила частоту запросов.", retryable=True)
        if response.status_code >= 500:
            raise ModelError("MODEL_UPSTREAM_ERROR", "Провайдер модели временно вернул ошибку.", retryable=True)
        if response.status_code >= 400:
            raise ModelError("MODEL_REQUEST_FAILED", f"Модель отклонила запрос (HTTP {response.status_code}).")

    async def _post(self, url: str, headers: dict[str, str], payload: dict[str, Any]) -> dict[str, Any] | None:
        response = await self._request(url, headers, payload, protocol="openai")
        if response.status_code == 400:
            if "tools" in payload:
                return None
            raise ModelError("MODEL_BAD_REQUEST", "Модель отклонила запрос. Проверьте имя модели и совместимость API.")
        self._raise_for_status(response, protocol="openai")
        try:
            data = response.json()
        except ValueError as exc:
            raise ModelError("MODEL_BAD_RESPONSE", "Провайдер модели вернул не JSON.", retryable=True) from exc
        if not isinstance(data, dict):
            raise ModelError("MODEL_BAD_RESPONSE", "Провайдер модели вернул неожиданный ответ.", retryable=True)
        if data.get("error") and not data.get("choices"):
            raise ModelError("MODEL_UPSTREAM_ERROR", "Провайдер модели сообщил об ошибке.", retryable=True)
        return data

    async def _post_anthropic(self, url: str, headers: dict[str, str], payload: dict[str, Any]) -> dict[str, Any]:
        response = await self._request(url, headers, payload, protocol="anthropic")
        self._raise_for_status(response, protocol="anthropic")
        try:
            data = response.json()
        except ValueError as exc:
            raise ModelError("MODEL_BAD_RESPONSE", "Anthropic вернул не JSON.", retryable=True) from exc
        if not isinstance(data, dict):
            raise ModelError("MODEL_BAD_RESPONSE", "Anthropic вернул неожиданный ответ.", retryable=True)
        if data.get("type") == "error":
            raise ModelError("MODEL_UPSTREAM_ERROR", "Anthropic сообщил об ошибке запроса.", retryable=True)
        return data


def anthropic_tool_from_openai(tool: dict[str, Any]) -> dict[str, Any] | None:
    function = tool.get("function") if isinstance(tool.get("function"), dict) else None
    if not function:
        return None
    name = str(function.get("name") or "")
    if not name:
        return None
    parameters = function.get("parameters")
    if not isinstance(parameters, dict):
        parameters = {"type": "object", "properties": {}}
    return {
        "name": name,
        "description": str(function.get("description") or ""),
        "input_schema": parameters,
    }


def anthropic_messages_from_openai(
    messages: list[dict[str, Any]],
) -> tuple[str, list[dict[str, Any]]]:
    """Convert OpenAI-style messages (including tool_calls/tool results) to Anthropic Messages."""
    system_parts: list[str] = []
    converted: list[dict[str, Any]] = []

    def append_blocks(role: str, blocks: list[dict[str, Any]]) -> None:
        if not blocks:
            return
        if converted and converted[-1]["role"] == role:
            converted[-1]["content"].extend(blocks)
        else:
            converted.append({"role": role, "content": list(blocks)})

    for message in messages:
        role = str(message.get("role") or "")
        if role == "system":
            content = message.get("content")
            if content:
                system_parts.append(str(content))
            continue
        if role == "tool":
            tool_call_id = str(message.get("tool_call_id") or "")
            append_blocks(
                "user",
                [
                    {
                        "type": "tool_result",
                        "tool_use_id": tool_call_id,
                        "content": str(message.get("content") or ""),
                    }
                ],
            )
            continue
        if role not in {"user", "assistant"}:
            continue
        content = message.get("content")
        blocks: list[dict[str, Any]] = []
        if content:
            blocks.append({"type": "text", "text": str(content)})
        if role == "assistant":
            raw_calls = message.get("tool_calls") or []
            if isinstance(raw_calls, list):
                for call in raw_calls:
                    if not isinstance(call, dict):
                        continue
                    call_id, name, args = tool_call_parts(call)
                    if not name:
                        continue
                    blocks.append({"type": "tool_use", "id": call_id or "toolu_synoda", "name": name, "input": args})
        if blocks:
            append_blocks(role, blocks)

    # Anthropic expects the first conversation message to be from the user.
    while converted and converted[0]["role"] != "user":
        converted.pop(0)
    return "\n\n".join(system_parts), converted


def tool_call_parts(call: dict[str, Any]) -> tuple[str, str, dict[str, Any]]:
    """Extract (call_id, function_name, parsed_args) from an OpenAI-compatible tool call."""
    call_id = str(call.get("id") or "")
    function = call.get("function") if isinstance(call.get("function"), dict) else {}
    name = str(function.get("name") or call.get("name") or "")
    raw_args = function.get("arguments", call.get("arguments", "{}"))
    if isinstance(raw_args, dict):
        args = raw_args
    else:
        try:
            args = json.loads(str(raw_args or "{}"))
        except (json.JSONDecodeError, TypeError):
            args = {}
    if not isinstance(args, dict):
        args = {}
    return call_id, name, args
