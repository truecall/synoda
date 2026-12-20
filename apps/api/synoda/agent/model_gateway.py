from __future__ import annotations

import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any

import httpx

from synoda.core.config import get_settings
from synoda.models import Workspace

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class ModelRoute:
    name: str  # "primary" or "fallback"
    label: str
    base_url: str
    api_key: str | None
    model: str
    location: str  # "external" or "local"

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
    """OpenAI-compatible Chat Completions adapter. No vendor SDK is required."""

    def all_routes(self) -> list[ModelRoute]:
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
                )
            )
        return routes

    def allowed_routes(self, workspace: Workspace) -> list[ModelRoute]:
        """Apply per-workspace external-AI policy before any content leaves the process."""
        routes = self.all_routes()
        return [route for route in routes if route.location == "local" or workspace.allow_external_ai]

    async def complete_on_route(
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
        data = await self._post(url, headers, payload, route)
        if data is None and tools:
            # Some OpenAI-compatible backends reject the tools field. Context-only chat is still useful.
            payload.pop("tools", None)
            payload.pop("tool_choice", None)
            data = await self._post(url, headers, payload, route)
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

    async def _post(
        self, url: str, headers: dict[str, str], payload: dict[str, Any], route: ModelRoute
    ) -> dict[str, Any] | None:
        settings = get_settings()
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(settings.ai_timeout_seconds, connect=10.0)) as client:
                response = await client.post(url, headers=headers, json=payload)
        except httpx.TimeoutException as exc:
            raise ModelError("MODEL_TIMEOUT", "Модель не ответила вовремя.", retryable=True) from exc
        except httpx.TransportError as exc:
            raise ModelError(
                "MODEL_NETWORK_ERROR", "Не удалось подключиться к маршруту модели.", retryable=True
            ) from exc
        if response.status_code == 400:
            if "tools" in payload:
                return None
            raise ModelError("MODEL_BAD_REQUEST", "Модель отклонила запрос. Проверьте имя модели и совместимость API.")
        if response.status_code in {401, 403}:
            raise ModelError("MODEL_AUTH_FAILED", "Маршрут модели отклонил ключ доступа. Проверьте настройки сервера.")
        if response.status_code == 404:
            raise ModelError("MODEL_NOT_FOUND", "Модель или endpoint не найдены. Проверьте SYNODA_AI_MODEL и base URL.")
        if response.status_code == 429:
            raise ModelError("MODEL_RATE_LIMITED", "Модель временно ограничила частоту запросов.", retryable=True)
        if response.status_code >= 500:
            raise ModelError("MODEL_UPSTREAM_ERROR", "Провайдер модели временно вернул ошибку.", retryable=True)
        if response.status_code >= 400:
            raise ModelError("MODEL_REQUEST_FAILED", f"Модель отклонила запрос (HTTP {response.status_code}).")
        try:
            data = response.json()
        except ValueError as exc:
            raise ModelError("MODEL_BAD_RESPONSE", "Провайдер модели вернул не JSON.", retryable=True) from exc
        if not isinstance(data, dict):
            raise ModelError("MODEL_BAD_RESPONSE", "Провайдер модели вернул неожиданный ответ.", retryable=True)
        if data.get("error") and not data.get("choices"):
            raise ModelError("MODEL_UPSTREAM_ERROR", "Провайдер модели сообщил об ошибке.", retryable=True)
        return data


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
