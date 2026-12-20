from __future__ import annotations

import contextlib
import hashlib
import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlparse

import httpx

from synoda.connectors.base import Connector
from synoda.connectors.types import (
    ConnectionResult,
    ConnectorInfo,
    NormalizedItem,
    RawEnvelope,
    SyncContext,
    SyncResult,
    TaskUpsert,
    clean_text,
    safe_http_url,
)
from synoda.core.errors import AppValidationError, IntegrationError

_HEADER_RE = re.compile(r"^[A-Za-z0-9-]{1,80}$")
_TOOL_NAME_RE = re.compile(r"^[A-Za-z0-9_.:/-]{1,200}$")
_FIELD_MAP_KEYS = {"id", "title", "description", "status", "due", "owner", "url", "updated", "priority"}
_PREFERRED_LIST_KEYS = ("tasks", "items", "results", "records", "list", "data", "edges", "nodes", "todos", "issues")
_WRITE_TOOL_MARKERS = (
    "create",
    "add",
    "new",
    "update",
    "edit",
    "delete",
    "remove",
    "complete",
    "close",
    "write",
    "insert",
    "patch",
    "set_",
)
_DONE_VALUES = {"done", "completed", "complete", "closed", "resolved", "finished", "выполнено", "готово", "завершено"}
_PROGRESS_VALUES = {
    "in_progress",
    "in-progress",
    "in progress",
    "doing",
    "active",
    "started",
    "в работе",
    "выполняется",
}
_ALIASES: dict[str, list[str]] = {
    "id": ["id", "task_id", "taskId", "uuid", "key", "number"],
    "title": ["title", "name", "summary", "subject", "task_title", "taskTitle"],
    "description": ["description", "content", "details", "body", "text", "notes"],
    "status": ["status", "state", "workflow_status", "workflowStatus"],
    "due": ["due_date", "dueDate", "due", "deadline", "due_at", "dueAt", "end_date", "endDate"],
    "owner": ["assignee", "assignee_name", "assigneeName", "owner", "owner_name", "responsible", "responsible_name"],
    "url": ["url", "web_url", "webUrl", "link", "permalink", "html_url", "htmlUrl"],
    "updated": [
        "updated_at",
        "updatedAt",
        "modified_at",
        "modifiedAt",
        "last_modified",
        "lastModified",
        "changed_at",
        "changedAt",
    ],
    "priority": ["priority", "importance", "urgency"],
}


def _validate_url(value: str) -> str:
    url = value.strip()
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise AppValidationError("Укажите корректный URL MCP-сервера (http или https).")
    if any(ch.isspace() or ord(ch) < 32 for ch in url) or len(url) > 2000:
        raise AppValidationError("URL MCP-сервера содержит недопустимые символы.")
    return url


def _parse_json_object(value: Any, label: str) -> dict[str, Any]:
    if isinstance(value, dict):
        return value
    text = str(value or "{}").strip()
    if not text:
        return {}
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as exc:
        raise AppValidationError(f"{label}: некорректный JSON ({exc.msg}).") from exc
    if not isinstance(parsed, dict):
        raise AppValidationError(f"{label}: ожидается JSON-объект.")
    return parsed


@dataclass
class _McpState:
    session_id: str | None
    protocol_version: str
    next_id: int = 1


def _headers(config: dict[str, Any], credentials: dict[str, Any], state: _McpState | None = None) -> dict[str, str]:
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
    }
    token = str(credentials.get("api_token") or "")
    if token:
        header_name = str(config.get("auth_header") or "Authorization")
        prefix = str(config.get("token_prefix") or "")
        headers[header_name] = prefix + token
    if state is not None:
        if state.session_id:
            headers["Mcp-Session-Id"] = state.session_id
        headers["MCP-Protocol-Version"] = state.protocol_version
    return headers


def _rpc_payload_from_response(response: httpx.Response, request_id: int) -> dict[str, Any]:
    content_type = response.headers.get("content-type", "").lower()
    text = response.text or ""
    if "text/event-stream" in content_type:
        for raw_line in text.splitlines():
            line = raw_line.strip()
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if not data or data == "[DONE]":
                continue
            try:
                message = json.loads(data)
            except json.JSONDecodeError:
                continue
            if isinstance(message, dict) and message.get("id") == request_id:
                return message
        raise IntegrationError("MCP_BAD_RESPONSE", "MCP-сервер вернул SSE-поток без ответа на запрос.", retryable=True)
    try:
        message = response.json()
    except ValueError:
        # Some gateways send an SSE-looking body without a content-type header.
        for raw_line in text.splitlines():
            if raw_line.strip().startswith("data:"):
                try:
                    message = json.loads(raw_line.strip()[5:].strip())
                    break
                except json.JSONDecodeError:
                    continue
        else:
            raise IntegrationError("MCP_BAD_RESPONSE", "MCP-сервер вернул не JSON.", retryable=True)
    if not isinstance(message, dict):
        raise IntegrationError("MCP_BAD_RESPONSE", "MCP-сервер вернул неожиданный ответ.", retryable=True)
    return message


def _raise_for_http(response: httpx.Response) -> None:
    if response.status_code in {401, 403}:
        raise IntegrationError(
            "MCP_AUTH_REQUIRED", "MCP-сервер отклонил авторизацию. Проверьте токен и заголовок.", auth_required=True
        )
    if response.status_code == 404:
        raise IntegrationError("MCP_NOT_FOUND", "MCP endpoint не найден. Проверьте URL сервера.")
    if response.status_code == 429:
        retry_after = None
        with contextlib.suppress(ValueError):
            retry_after = float(response.headers.get("Retry-After", ""))
        raise IntegrationError(
            "MCP_RATE_LIMIT", "MCP-сервер ограничил частоту запросов.", retryable=True, retry_after=retry_after
        )
    if response.status_code >= 500:
        raise IntegrationError(
            "MCP_HTTP_ERROR", f"MCP-сервер временно недоступен (HTTP {response.status_code}).", retryable=True
        )
    if response.status_code >= 400:
        raise IntegrationError("MCP_HTTP_ERROR", f"MCP-сервер отклонил запрос (HTTP {response.status_code}).")


class _McpSession:
    def __init__(self, base_url: str, config: dict[str, Any], credentials: dict[str, Any]) -> None:
        self.base_url = base_url
        self.config = config
        self.credentials = credentials
        self.state: _McpState | None = None
        self.client: httpx.AsyncClient | None = None

    async def __aenter__(self) -> _McpSession:
        self.client = httpx.AsyncClient(timeout=httpx.Timeout(35.0, connect=10.0), follow_redirects=False)
        await self._initialize()
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        if self.client is None:
            return
        if self.state and self.state.session_id:
            with contextlib.suppress(Exception):
                await self.client.delete(self.base_url, headers=_headers(self.config, self.credentials, self.state))
        await self.client.aclose()

    def _request_error(self, exc: Exception) -> IntegrationError:
        if isinstance(exc, httpx.TimeoutException):
            return IntegrationError("MCP_TIMEOUT", "MCP-сервер не ответил вовремя.", retryable=True)
        return IntegrationError("MCP_NETWORK_ERROR", "Не удалось связаться с MCP-сервером.", retryable=True)

    async def _initialize(self) -> None:
        assert self.client is not None
        try:
            response = await self.client.post(
                self.base_url,
                headers=_headers(self.config, self.credentials),
                json={
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "initialize",
                    "params": {
                        "protocolVersion": "2025-06-18",
                        "capabilities": {},
                        "clientInfo": {"name": "synoda", "version": "0.1.0"},
                    },
                },
            )
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            raise self._request_error(exc) from exc
        _raise_for_http(response)
        message = _rpc_payload_from_response(response, 1)
        if message.get("error"):
            error = message["error"]
            detail = error.get("message") if isinstance(error, dict) else str(error)
            raise IntegrationError("MCP_INIT_FAILED", f"MCP-сервер отклонил инициализацию: {str(detail)[:200]}")
        result = message.get("result") if isinstance(message.get("result"), dict) else {}
        protocol = str(result.get("protocolVersion") or "2025-06-18")
        session_id = response.headers.get("mcp-session-id")
        self.state = _McpState(session_id=session_id, protocol_version=protocol, next_id=2)
        try:
            notification = await self.client.post(
                self.base_url,
                headers=_headers(self.config, self.credentials, self.state),
                json={"jsonrpc": "2.0", "method": "notifications/initialized"},
            )
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            raise self._request_error(exc) from exc
        if notification.status_code not in {200, 202, 204}:
            _raise_for_http(notification)

    async def call(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        assert self.client is not None and self.state is not None
        request_id = self.state.next_id
        self.state.next_id += 1
        try:
            response = await self.client.post(
                self.base_url,
                headers=_headers(self.config, self.credentials, self.state),
                json={"jsonrpc": "2.0", "id": request_id, "method": method, "params": params},
            )
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            raise self._request_error(exc) from exc
        _raise_for_http(response)
        message = _rpc_payload_from_response(response, request_id)
        if message.get("error"):
            error = message["error"]
            detail = error.get("message") if isinstance(error, dict) else str(error)
            raise IntegrationError("MCP_RPC_ERROR", f"MCP-сервер вернул ошибку: {str(detail)[:240]}")
        result = message.get("result")
        return result if isinstance(result, dict) else {"value": result}


def _json_payloads(call_result: dict[str, Any]) -> list[Any]:
    payloads: list[Any] = []
    structured = call_result.get("structuredContent")
    if structured is not None:
        payloads.append(structured)
    content = call_result.get("content")
    if isinstance(content, list):
        for block in content:
            if isinstance(block, dict) and block.get("type") == "text":
                text = str(block.get("text") or "").strip()
                if not text:
                    continue
                try:
                    payloads.append(json.loads(text))
                except json.JSONDecodeError:
                    continue
    if not payloads:
        payloads.append(call_result)
    return payloads


def _dig_path(value: Any, path: str) -> Any:
    current = value
    for part in [part.strip() for part in path.split(".") if part.strip()]:
        if isinstance(current, dict) and part in current:
            current = current[part]
        else:
            return None
    return current


def _find_task_list(value: Any, depth: int = 0) -> list[dict[str, Any]] | None:
    if depth > 5:
        return None
    if isinstance(value, list):
        if all(isinstance(item, dict) for item in value):
            return value
        if any(isinstance(item, dict) for item in value):
            return [item for item in value if isinstance(item, dict)]
        return None
    if not isinstance(value, dict):
        return None
    for key in _PREFERRED_LIST_KEYS:
        if key in value and isinstance(value[key], list):
            found = _find_task_list(value[key], depth + 1)
            if found is not None:
                return found
    for child in value.values():
        if isinstance(child, (dict, list)):
            found = _find_task_list(child, depth + 1)
            if found is not None:
                return found
    return None


def _extract_tasks(call_result: dict[str, Any], config: dict[str, Any], limit: int) -> list[dict[str, Any]]:
    if call_result.get("isError"):
        error_texts = [
            str(block.get("text") or "")
            for block in (call_result.get("content") or [])
            if isinstance(block, dict) and block.get("type") == "text"
        ]
        detail = " ".join(error_texts)[:240] or "инструмент сообщил об ошибке"
        raise IntegrationError("MCP_TOOL_ERROR", f"MCP-инструмент вернул ошибку: {detail}")
    result_path = str(config.get("result_path") or "").strip()
    for payload in _json_payloads(call_result):
        target = _dig_path(payload, result_path) if result_path else payload
        found = _find_task_list(target)
        if found is not None:
            return found[:limit]
    hint = " Укажите result_path (например result.tasks) или проверьте ответ инструмента." if not result_path else ""
    raise IntegrationError("MCP_NO_TASK_LIST", f"MCP-инструмент не вернул список задач.{hint}")


def _select_tool(tools: list[dict[str, Any]], configured: str) -> str:
    names = [str(tool.get("name") or "") for tool in tools if isinstance(tool, dict) and tool.get("name")]
    if configured and configured != "auto":
        if configured not in names:
            available = ", ".join(names[:20]) or "нет"
            raise IntegrationError(
                "MCP_TOOL_NOT_FOUND", f"Инструмент «{configured}» не найден на MCP-сервере. Доступны: {available}."
            )
        return configured
    best: tuple[int, str] | None = None
    for tool in tools:
        name = str(tool.get("name") or "")
        if not name:
            continue
        lowered = name.lower()
        if any(marker in lowered for marker in _WRITE_TOOL_MARKERS):
            continue
        description = str(tool.get("description") or "").lower()
        if "task" in lowered or "task" in description or "задач" in description:
            domain_score = 10
        elif any(token in lowered or token in description for token in ("todo", "issue")):
            domain_score = 5
        else:
            continue
        if any(token in lowered for token in ("list", "get", "search", "query", "fetch")):
            read_score = 5
        elif any(token in description for token in ("list", "fetch", "search", "query", "get")):
            read_score = 3
        else:
            read_score = 0
        score = domain_score + read_score
        if score >= 8 and (best is None or score > best[0]):
            best = (score, name)
    if best is not None:
        return best[1]
    available = ", ".join(names[:20]) or "нет"
    raise IntegrationError(
        "MCP_TOOL_REQUIRED",
        f"Не удалось автоматически выбрать инструмент списка задач. Укажите tool_name вручную. Доступны: {available}.",
    )


def _parse_due(value: Any) -> datetime | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, datetime):
        return value.astimezone(UTC) if value.tzinfo else value.replace(tzinfo=UTC)
    if isinstance(value, (int, float)):
        seconds = float(value) / 1000 if value > 10_000_000_000 else float(value)
        try:
            return datetime.fromtimestamp(seconds, tz=UTC)
        except (OverflowError, OSError, ValueError):
            return None
    text = str(value).strip()
    if not text:
        return None
    if re.fullmatch(r"\d{10,15}", text):
        return _parse_due(int(text))
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
        try:
            date_value = datetime.strptime(text, "%Y-%m-%d")
            # Use midday UTC so the calendar date stays the same in most timezones.
            return date_value.replace(hour=12, tzinfo=UTC)
        except ValueError:
            return None
    raw = text.replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(raw)
    except ValueError:
        for fmt in ("%d.%m.%Y %H:%M", "%d.%m.%Y", "%Y-%m-%d %H:%M:%S", "%m/%d/%Y %H:%M:%S"):
            try:
                parsed = datetime.strptime(text, fmt)
                break
            except ValueError:
                continue
        else:
            return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def _mapped(task: dict[str, Any], key: str, overrides: dict[str, str]) -> Any:
    if key in overrides:
        return _dig_path(task, overrides[key])
    for alias in _ALIASES[key]:
        if alias in task and task[alias] not in (None, ""):
            return task[alias]
    return None


def _normalize_status(task: dict[str, Any], overrides: dict[str, str]) -> str:
    for flag in ("completed", "is_completed", "isCompleted", "done"):
        if isinstance(task.get(flag), bool):
            return "done" if task[flag] else "todo"
    raw = _mapped(task, "status", overrides)
    if isinstance(raw, bool):
        return "done" if raw else "todo"
    text = str(raw or "").strip().lower()
    if text in _DONE_VALUES:
        return "done"
    if text in _PROGRESS_VALUES:
        return "in_progress"
    return "todo"


def _normalize_priority(task: dict[str, Any], overrides: dict[str, str]) -> str:
    raw = _mapped(task, "priority", overrides)
    if isinstance(raw, (int, float)) and not isinstance(raw, bool):
        if raw >= 2:
            return "high"
        if raw <= 0:
            return "low"
        return "normal"
    text = str(raw or "").lower()
    if any(token in text for token in ("high", "urgent", "critical", "высок", "срочн")):
        return "high"
    if any(token in text for token in ("low", "низк")):
        return "low"
    return "normal"


def _normalize_owner(value: Any) -> str | None:
    if value is None:
        return None
    if isinstance(value, dict):
        for key in (
            "display_name",
            "displayName",
            "name",
            "full_name",
            "fullName",
            "title",
            "email",
            "username",
            "login",
        ):
            if value.get(key):
                return clean_text(str(value[key]), limit=200) or None
        return None
    if isinstance(value, list):
        names = [_normalize_owner(item) for item in value[:5]]
        joined = ", ".join(name for name in names if name)
        return joined[:200] or None
    text = clean_text(str(value), limit=200)
    return text or None


class McpConnector(Connector):
    """Read-only MCP task connector (Streamable HTTP JSON-RPC, tools/list + tools/call)."""

    info = ConnectorInfo(
        type="mcp",
        label="MCP-сервер · задачи",
        description=(
            "Чтение задач из внешнего MCP-сервера по Streamable HTTP. Подходит для Kaiten, YouGile, Notion, "
            "Linear и других трекеров, у которых есть MCP-инструмент списка задач. Для stdio-MCP используйте mcp-proxy."
        ),
        supports_poll=True,
        requires_credentials=False,
        scopes=["mcp:read"],
        fields=[
            {
                "name": "server_url",
                "label": "URL MCP-сервера (Streamable HTTP)",
                "type": "text",
                "required": True,
                "placeholder": "https://mcp.example.com/mcp",
            },
            {
                "name": "tool_name",
                "label": "Инструмент списка задач",
                "type": "text",
                "required": True,
                "default": "auto",
                "placeholder": "auto или tasks_list",
            },
            {
                "name": "tool_arguments",
                "label": "Аргументы инструмента (JSON-объект)",
                "type": "textarea",
                "default": "{}",
                "placeholder": '{"limit": 100}',
                "hint": "Аргументы, которые передаются в tools/call. Для инструмента без параметров оставьте {}.",
            },
            {
                "name": "result_path",
                "label": "Путь к списку задач (необязательно)",
                "type": "text",
                "placeholder": "например result.tasks",
                "hint": "Если оставить пустым, SYNODA сама найдёт массив задач в ответе инструмента. Указывайте путь через точку, если список вложен глубоко.",
            },
            {
                "name": "field_map",
                "label": "Переопределение полей (JSON, необязательно)",
                "type": "textarea",
                "placeholder": '{"due":"due_date","title":"name"}',
                "hint": "Ключи: id, title, description, status, due, owner, url, updated, priority. Значение — путь к полю в задаче; по умолчанию используются распространённые английские имена полей.",
            },
            {"name": "max_items", "label": "Максимум задач за синхронизацию", "type": "number", "default": 200},
            {
                "name": "auth_header",
                "label": "Заголовок авторизации",
                "type": "text",
                "default": "Authorization",
                "placeholder": "Authorization",
            },
            {
                "name": "token_prefix",
                "label": "Префикс токена",
                "type": "text",
                "default": "Bearer ",
                "placeholder": "Bearer ",
            },
            {
                "name": "api_token",
                "label": "Токен / API-ключ MCP (если нужен)",
                "type": "password",
                "required": False,
                "secret": True,
            },
        ],
    )

    def validate_connection(self, config: dict[str, Any], credentials: dict[str, Any]) -> ConnectionResult:
        server_url = _validate_url(str(config.get("server_url") or ""))
        tool_name = str(config.get("tool_name") or "auto").strip()
        if not _TOOL_NAME_RE.fullmatch(tool_name):
            raise AppValidationError("Имя инструмента MCP содержит недопустимые символы.")
        arguments = _parse_json_object(config.get("tool_arguments", "{}"), "Аргументы инструмента")
        field_map = _parse_json_object(config.get("field_map", "{}"), "Переопределение полей")
        clean_map: dict[str, str] = {}
        for key, value in field_map.items():
            if key not in _FIELD_MAP_KEYS:
                raise AppValidationError(
                    f"Неизвестный ключ field_map: {key}. Допустимы: {', '.join(sorted(_FIELD_MAP_KEYS))}."
                )
            if not isinstance(value, str) or not value.strip() or len(value) > 200:
                raise AppValidationError("Значения field_map должны быть непустыми строками (путь к полю).")
            clean_map[key] = value.strip()
        result_path = str(config.get("result_path") or "").strip()
        if result_path and (len(result_path) > 200 or any(ch.isspace() or ord(ch) < 32 for ch in result_path)):
            raise AppValidationError("Некорректный result_path.")
        try:
            max_items = int(config.get("max_items") or 200)
        except (TypeError, ValueError) as exc:
            raise AppValidationError("max_items должен быть числом.") from exc
        if not 1 <= max_items <= 1000:
            raise AppValidationError("max_items должен быть от 1 до 1000.")
        auth_header = str(config.get("auth_header") or "Authorization").strip()
        if not _HEADER_RE.fullmatch(auth_header):
            raise AppValidationError("Некорректное имя заголовка авторизации.")
        token_prefix = str(config.get("token_prefix") if config.get("token_prefix") is not None else "Bearer ")
        if "\r" in token_prefix or "\n" in token_prefix or len(token_prefix) > 40:
            raise AppValidationError("Некорректный префикс токена.")
        api_token = str(credentials.get("api_token") or "").strip()
        if any(ch in api_token for ch in ("\r", "\n")) or len(api_token) > 8000:
            raise AppValidationError("Некорректный токен MCP.")
        unknown = set(config) - {
            "server_url",
            "tool_name",
            "tool_arguments",
            "result_path",
            "field_map",
            "max_items",
            "auth_header",
            "token_prefix",
        }
        if unknown:
            raise AppValidationError(f"Неизвестные параметры MCP: {', '.join(sorted(unknown))}")
        return ConnectionResult(
            config={
                "server_url": server_url,
                "tool_name": tool_name,
                "tool_arguments": arguments,
                "result_path": result_path,
                "field_map": clean_map,
                "max_items": max_items,
                "auth_header": auth_header,
                "token_prefix": token_prefix,
            },
            credentials={"api_token": api_token} if api_token else {},
            scopes=["mcp:read"],
        )

    def _context(self, config: dict[str, Any], credentials: dict[str, Any]) -> _McpSession:
        return _McpSession(str(config["server_url"]), config, credentials)

    async def verify_connection(self, config: dict[str, Any], credentials: dict[str, Any]) -> None:
        async with self._context(config, credentials) as session:
            result = await session.call("tools/list", {})
            tools = result.get("tools") if isinstance(result.get("tools"), list) else []
            _select_tool(tools, str(config.get("tool_name") or "auto"))

    async def sync(self, ctx: SyncContext) -> SyncResult:
        config = dict(ctx.config or {})
        credentials = dict(ctx.credentials or {})
        limit = int(config.get("max_items") or 200)
        field_map = config.get("field_map") if isinstance(config.get("field_map"), dict) else {}
        arguments = config.get("tool_arguments") if isinstance(config.get("tool_arguments"), dict) else {}
        try:
            async with self._context(config, credentials) as session:
                tools_result = await session.call("tools/list", {})
                tools = tools_result.get("tools") if isinstance(tools_result.get("tools"), list) else []
                selected_tool = _select_tool(tools, str(config.get("tool_name") or "auto"))
                call_result = await session.call("tools/call", {"name": selected_tool, "arguments": arguments})
        except IntegrationError:
            raise
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            raise IntegrationError("MCP_NETWORK_ERROR", "Не удалось связаться с MCP-сервером.", retryable=True) from exc
        except Exception as exc:
            raise IntegrationError("MCP_ERROR", "MCP-сервер вернул неожиданную ошибку.") from exc
        tasks = _extract_tasks(call_result, config, limit)
        now = ctx.now.astimezone(UTC)
        items: list[RawEnvelope] = []
        for raw_task in tasks:
            if not isinstance(raw_task, dict):
                continue
            raw_id = _mapped(raw_task, "id", field_map)
            if raw_id is None or str(raw_id).strip() == "":
                continue
            remote_id = str(raw_id).strip()[:300]
            title = clean_text(str(_mapped(raw_task, "title", field_map) or f"Задача {remote_id}"), limit=1000)
            desc_raw = _mapped(raw_task, "description", field_map)
            if isinstance(desc_raw, (dict, list)):
                description_text = json.dumps(desc_raw, ensure_ascii=False, default=str)
            else:
                description_text = str(desc_raw or "")
            description = clean_text(description_text, limit=20_000)
            status = _normalize_status(raw_task, field_map)
            priority_value = _normalize_priority(raw_task, field_map)  # type: ignore[assignment]
            due_at = _parse_due(_mapped(raw_task, "due", field_map))
            updated_raw = _mapped(raw_task, "updated", field_map)
            updated_at = _parse_due(updated_raw) or now
            origin_url = safe_http_url(_mapped(raw_task, "url", field_map))
            owner = _normalize_owner(_mapped(raw_task, "owner", field_map))
            canonical = json.dumps(raw_task, ensure_ascii=False, sort_keys=True, default=str)
            fingerprint = hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:20]
            version_source = f"{fingerprint}:{updated_raw}:{status}"
            version = hashlib.sha256(version_source.encode("utf-8")).hexdigest()[:16]
            task_priority = priority_value if priority_value in {"critical", "high", "normal", "low"} else "normal"
            event_priority = "normal"
            reasons = ["Задача из MCP-сервера"]
            if due_at is not None:
                delta = due_at - now
                if delta.total_seconds() < 0 and status != "done":
                    event_priority = "high"
                    reasons = ["Срок задачи просрочен"]
                elif timedelta(0) <= delta < timedelta(hours=24) and status != "done":
                    event_priority = "high"
                    reasons = ["Срок задачи истекает в ближайшие 24 часа"]
            if event_priority == "normal" and task_priority == "high" and status != "done":
                event_priority = "high"
                reasons = ["Высокий приоритет задачи в MCP-источнике"]
            status_label = {"todo": "К выполнению", "in_progress": "В работе", "done": "Выполнено"}[status]
            preview_parts = [f"Статус: {status_label}"]
            if due_at is not None:
                preview_parts.append(f"Срок: {due_at.strftime('%d.%m.%Y %H:%M UTC')}")
            if description:
                preview_parts.append(description[:280])
            preview = clean_text(" · ".join(preview_parts), limit=2000)
            upsert = TaskUpsert(
                external_id=remote_id,
                title=title,
                description=description,
                status=status,  # type: ignore[arg-type]
                due_at=due_at,
                owner_name=owner,
                origin_url=origin_url,
                priority=task_priority,  # type: ignore[arg-type]
            )
            dedupe = f"mcp:{remote_id}:{version}"[:300]
            items.append(
                RawEnvelope(
                    idempotency_key=dedupe[:255],
                    normalized=NormalizedItem(
                        event_type="task.updated",
                        dedupe_key=dedupe,
                        remote_type="task",
                        remote_id=remote_id,
                        remote_version=version,
                        subject=f"Задача: {title}"[:1000],
                        preview=preview,
                        body=description or title,
                        actor_name=owner,
                        occurred_at=updated_at,
                        origin_url=origin_url,
                        group_key=f"task:mcp:{ctx.account_id}:{remote_id}"[:200],
                        priority=event_priority,  # type: ignore[arg-type]
                        priority_reasons=reasons,
                        extra={"source": "mcp", "mcp_tool": selected_tool, "mcp_task_id": remote_id},
                        task=upsert.model_dump(mode="json"),
                    ),
                )
            )
        return SyncResult(items=items, next_cursor={"synced_at": now.isoformat()})
