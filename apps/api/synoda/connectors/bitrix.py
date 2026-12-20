from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import urlparse

import httpx

from synoda.connectors.base import Connector
from synoda.connectors.imap import html_to_text
from synoda.connectors.types import (
    ConnectionResult,
    ConnectorInfo,
    NormalizedItem,
    RawEnvelope,
    SyncContext,
    SyncResult,
    TaskUpsert,
    clean_text,
)
from synoda.core.errors import AppValidationError, IntegrationError

_STATUS_MAP = {1: "todo", 2: "todo", 3: "in_progress", 4: "in_progress", 5: "done", 6: "todo"}
_PRIORITY_MAP = {0: "low", 1: "normal", 2: "high"}


def _validate_http_url(value: str, label: str) -> str:
    url = value.strip()
    parsed = urlparse(url)
    if parsed.scheme not in {"https", "http"} or not parsed.hostname:
        raise AppValidationError(f"{label}: укажите корректный URL.")
    if any(ch.isspace() for ch in url):
        raise AppValidationError(f"{label}: URL содержит недопустимые символы.")
    return url


def _parse_dt(value: Any, fallback: datetime | None = None) -> datetime | None:
    if not value:
        return fallback
    if isinstance(value, (int, float)):
        seconds = float(value) / 1000 if value > 10_000_000_000 else float(value)
        return datetime.fromtimestamp(seconds, tz=UTC)
    raw = str(value).strip().replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(raw)
    except ValueError:
        for fmt in ("%Y-%m-%d %H:%M:%S", "%d.%m.%Y %H:%M:%S"):
            try:
                parsed = datetime.strptime(raw, fmt)
                break
            except ValueError:
                continue
        else:
            return fallback
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


def _iso(value: datetime) -> str:
    return value.astimezone(UTC).isoformat()


def _strip_html(value: Any) -> str:
    return clean_text(html_to_text(str(value or "")), limit=20_000)


def _task_status(raw: Any) -> str:
    try:
        return _STATUS_MAP.get(int(raw), "todo")
    except (TypeError, ValueError):
        return "todo"


def _task_priority(raw: Any) -> str:
    try:
        return _PRIORITY_MAP.get(int(raw), "normal")
    except (TypeError, ValueError):
        return "normal"


def _due_reasons(due_at: datetime | None, now: datetime) -> tuple[str, list[str]]:
    if not due_at:
        return "normal", []
    delta = due_at - now
    if delta.total_seconds() < 0:
        return "high", ["Срок задачи просрочен"]
    if delta < timedelta(hours=24):
        return "high", ["Срок задачи истекает в ближайшие 24 часа"]
    if delta < timedelta(hours=48):
        return "normal", ["Срок задачи истекает в ближайшие двое суток"]
    return "normal", []


class Bitrix24Connector(Connector):
    info = ConnectorInfo(
        type="bitrix24",
        label="Bitrix24 · задачи",
        description="Чтение задач, сроков и комментариев через входящий REST-webhook портала.",
        supports_poll=True,
        requires_credentials=True,
        scopes=["bitrix:tasks:read"],
        fields=[
            {
                "name": "webhook_url",
                "label": "URL входящего webhook",
                "type": "password",
                "required": True,
                "secret": True,
                "placeholder": "https://portal.bitrix24.ru/rest/1/…/",
            },
            {
                "name": "portal_url",
                "label": "Адрес портала",
                "type": "text",
                "required": False,
                "placeholder": "https://portal.bitrix24.ru",
            },
            {"name": "days_back", "label": "Глубина первого импорта, дней", "type": "number", "default": 14},
            {"name": "max_tasks", "label": "Лимит задач за синхронизацию", "type": "number", "default": 25},
        ],
    )

    def validate_connection(self, config: dict[str, Any], credentials: dict[str, Any]) -> ConnectionResult:
        webhook_url = _validate_http_url(str(credentials.get("webhook_url") or ""), "URL входящего webhook")
        portal_url_raw = str(config.get("portal_url") or "").strip()
        portal_url: str | None = None
        if portal_url_raw:
            parsed = urlparse(_validate_http_url(portal_url_raw, "Адрес портала"))
            portal_url = f"{parsed.scheme}://{parsed.netloc}"
        try:
            days_back = int(config.get("days_back") or 14)
            max_tasks = int(config.get("max_tasks") or 25)
        except (TypeError, ValueError) as exc:
            raise AppValidationError("Параметры глубины импорта должны быть числами.") from exc
        if not 1 <= days_back <= 365:
            raise AppValidationError("days_back должен быть от 1 до 365.")
        if not 1 <= max_tasks <= 50:
            raise AppValidationError("max_tasks должен быть от 1 до 50.")
        unknown = set(config) - {"portal_url", "days_back", "max_tasks"}
        if unknown:
            raise AppValidationError(f"Неизвестные параметры Bitrix24: {', '.join(sorted(unknown))}")
        if portal_url is None:
            parsed = urlparse(webhook_url)
            if parsed.hostname and parsed.hostname.endswith("bitrix24.ru"):
                portal_url = f"{parsed.scheme}://{parsed.netloc}"
        clean_config: dict[str, Any] = {"days_back": days_back, "max_tasks": max_tasks}
        if portal_url:
            clean_config["portal_url"] = portal_url
        return ConnectionResult(
            config=clean_config, credentials={"webhook_url": webhook_url}, scopes=["bitrix:tasks:read"]
        )

    def _method_url(self, webhook_url: str, method: str) -> str:
        return webhook_url.rstrip("/") + "/" + method + ".json"

    async def _call(
        self, webhook_url: str, method: str, params: dict[str, Any] | None, *, retry_after_codes: set[str] | None = None
    ) -> Any:
        url = self._method_url(webhook_url, method)
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(25.0), follow_redirects=False) as client:
                response = await client.post(url, json=params or {})
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            raise IntegrationError(
                "BITRIX_NETWORK_ERROR", "Не удалось связаться с Bitrix24. Повторим попытку позже.", retryable=True
            ) from exc
        if response.status_code in {401, 403}:
            raise IntegrationError(
                "BITRIX_AUTH_REQUIRED",
                "Bitrix24 отклонил доступ. Проверьте права входящего webhook.",
                auth_required=True,
            )
        if response.status_code == 429:
            retry_after = None
            import contextlib

            with contextlib.suppress(ValueError):
                retry_after = float(response.headers.get("Retry-After", ""))
            raise IntegrationError(
                "BITRIX_RATE_LIMIT",
                "Bitrix24 ограничил частоту запросов. Повторим позже.",
                retryable=True,
                retry_after=retry_after,
            )
        if response.status_code >= 500:
            raise IntegrationError(
                "BITRIX_HTTP_ERROR", f"Bitrix24 временно недоступен (HTTP {response.status_code}).", retryable=True
            )
        try:
            data = response.json()
        except ValueError as exc:
            raise IntegrationError(
                "BITRIX_BAD_RESPONSE", "Bitrix24 вернул некорректный ответ.", retryable=True
            ) from exc
        if not isinstance(data, dict):
            raise IntegrationError("BITRIX_BAD_RESPONSE", "Bitrix24 вернул неожиданный формат ответа.")
        if data.get("error"):
            code = str(data.get("error"))
            description = str(data.get("error_description") or "")
            lowered = (code + " " + description).lower()
            if any(
                token in lowered
                for token in ("expired_token", "invalid_token", "insufficient_scope", "access_denied", "authorization")
            ):
                raise IntegrationError(
                    "BITRIX_AUTH_REQUIRED",
                    "Bitrix24 требует повторной авторизации или дополнительных прав.",
                    auth_required=True,
                )
            if any(token in lowered for token in ("query_limit_exceeded", "operation_time_limit", "too many requests")):
                raise IntegrationError(
                    "BITRIX_RATE_LIMIT",
                    "Bitrix24 ограничил частоту запросов. Повторим позже.",
                    retryable=True,
                    retry_after=5,
                )
            if response.status_code >= 500 or "temporarily" in lowered:
                raise IntegrationError("BITRIX_API_ERROR", "Bitrix24 временно вернул ошибку.", retryable=True)
            raise IntegrationError("BITRIX_API_ERROR", f"Bitrix24 отклонил запрос ({code[:80]}).")
        if response.status_code >= 400:
            raise IntegrationError("BITRIX_HTTP_ERROR", f"Bitrix24 вернул ошибку HTTP {response.status_code}.")
        return data.get("result")

    async def verify_connection(self, config: dict[str, Any], credentials: dict[str, Any]) -> None:
        webhook_url = str(credentials["webhook_url"])
        await self._call(webhook_url, "profile", {})
        await self._call(webhook_url, "tasks.task.list", {"start": 0, "select": ["ID", "TITLE"]})

    async def sync(self, ctx: SyncContext) -> SyncResult:
        webhook_url = str(ctx.credentials["webhook_url"])
        now = ctx.now.astimezone(UTC)
        max_tasks = int(ctx.config.get("max_tasks") or 25)
        cursor = dict(ctx.cursor or {})
        changed_after = cursor.get("changed_after")
        if not changed_after:
            changed_after = _iso(now - timedelta(days=int(ctx.config.get("days_back") or 14)))
        params: dict[str, Any] = {
            "filter": {">=CHANGED_DATE": changed_after},
            "order": {"CHANGED_DATE": "asc"},
            "start": 0,
            "limit": max_tasks,
            "select": [
                "ID",
                "TITLE",
                "DESCRIPTION",
                "STATUS",
                "DEADLINE",
                "RESPONSIBLE_ID",
                "CREATED_BY",
                "CHANGED_DATE",
                "CREATED_DATE",
                "PRIORITY",
                "GROUP_ID",
            ],
        }
        result = await self._call(webhook_url, "tasks.task.list", params)
        tasks: list[dict[str, Any]] = []
        if isinstance(result, dict):
            maybe = result.get("tasks")
            if isinstance(maybe, list):
                tasks = [t for t in maybe if isinstance(t, dict)]
            elif isinstance(result.get("result"), dict):  # defensive for wrapped responses
                maybe = result["result"].get("tasks")
                if isinstance(maybe, list):
                    tasks = [t for t in maybe if isinstance(t, dict)]
        elif isinstance(result, list):
            tasks = [t for t in result if isinstance(t, dict)]
        tasks = tasks[:max_tasks]
        items: list[RawEnvelope] = []
        highest = changed_after
        comments_read = 0
        warnings: list[str] = []
        for task in tasks:
            task_id = str(task.get("ID") or task.get("id") or "").strip()
            if not task_id:
                continue
            title = clean_text(task.get("TITLE") or task.get("title") or f"Задача #{task_id}", limit=1000)
            description = _strip_html(task.get("DESCRIPTION") or task.get("description") or "")
            changed = _parse_dt(task.get("CHANGED_DATE") or task.get("changedDate"), now) or now
            if changed > _parse_dt(highest, now) or highest == changed_after:
                # Compare parsed times; persist the greatest cursor in ISO form.
                current_highest = _parse_dt(highest, now) or now
                if changed >= current_highest:
                    highest = _iso(changed)
            due_at = _parse_dt(task.get("DEADLINE") or task.get("deadline"))
            priority, reasons = _due_reasons(due_at, now)
            task_priority = _task_priority(task.get("PRIORITY") or task.get("priority"))
            if priority == "normal" and task_priority in {"high", "low"}:
                priority = task_priority
            status = _task_status(task.get("STATUS") or task.get("status"))
            portal_url = ctx.config.get("portal_url")
            origin_url = (
                f"{portal_url}/company/personal/user/{task.get('RESPONSIBLE_ID') or 0}/tasks/task/view/{task_id}/"
                if portal_url
                else None
            )
            upsert = TaskUpsert(
                external_id=task_id,
                title=title,
                description=description,
                status=status,  # type: ignore[arg-type]
                due_at=due_at,
                owner_name=str(task.get("RESPONSIBLE_ID")) if task.get("RESPONSIBLE_ID") else None,
                origin_url=origin_url,
                priority=task_priority,  # type: ignore[arg-type]
            )
            due_text = f" · срок {due_at.astimezone(UTC).strftime('%d.%m.%Y %H:%M UTC')}" if due_at else ""
            preview = (
                clean_text(description, limit=2000) or f"Задача обновлена{(' · ' + due_text) if due_text else ''}."
            )
            if not preview.strip():
                preview = "Задача обновлена."
            items.append(
                RawEnvelope(
                    idempotency_key=f"bitrix:task:{task_id}:{_iso(changed)}"[:255],
                    normalized=NormalizedItem(
                        event_type="task.updated",
                        dedupe_key=f"bitrix:task:{task_id}:{_iso(changed)}"[:300],
                        remote_type="task",
                        remote_id=task_id,
                        remote_version=_iso(changed),
                        subject=f"Задача: {title}"[:1000],
                        preview=preview,
                        body=description or title,
                        actor_name=str(task.get("RESPONSIBLE_ID")) if task.get("RESPONSIBLE_ID") else None,
                        occurred_at=changed,
                        origin_url=origin_url,
                        group_key=f"task:bitrix:{task_id}",
                        priority=priority,  # type: ignore[arg-type]
                        priority_reasons=reasons or ["Задача обновлена в Bitrix24"],
                        extra={"bitrix_task_id": task_id, "status": status, "source": "bitrix24"},
                        task=upsert.model_dump(mode="json"),
                    ),
                )
            )
            try:
                comments = await self._call(
                    webhook_url, "task.commentitem.getlist", {"TASKID": task_id, "ORDER": {"POST_DATE": "asc"}}
                )
            except IntegrationError as exc:
                if exc.retryable:
                    raise
                warnings.append(f"Комментарии задачи {task_id} недоступны: {exc.code}")
                comments = []
            if isinstance(comments, dict):
                comments = list(comments.values())
            if not isinstance(comments, list):
                comments = []
            for comment in comments:
                if not isinstance(comment, dict):
                    continue
                comment_id = str(comment.get("ID") or comment.get("id") or "").strip()
                if not comment_id:
                    continue
                post_date = _parse_dt(comment.get("POST_DATE") or comment.get("postDate"), now) or now
                author = comment.get("AUTHOR_NAME") or comment.get("AUTHOR_ID") or comment.get("authorId")
                message_html = str(comment.get("POST_MESSAGE") or comment.get("postMessage") or "")
                message_text = _strip_html(message_html)
                if not message_text:
                    message_text = "Комментарий без текста"
                comments_read += 1
                items.append(
                    RawEnvelope(
                        idempotency_key=f"bitrix:comment:{comment_id}"[:255],
                        normalized=NormalizedItem(
                            event_type="task.comment",
                            dedupe_key=f"bitrix:comment:{comment_id}"[:300],
                            remote_type="task_comment",
                            remote_id=comment_id,
                            remote_version=post_date.isoformat(),
                            subject=f"{(str(author) if author else 'Участник')[:80]} прокомментировал(а) «{title}»"[
                                :1000
                            ],
                            preview=clean_text(message_text, limit=2000),
                            body=message_text,
                            actor_name=str(author)[:200] if author else None,
                            occurred_at=post_date,
                            origin_url=origin_url,
                            group_key=f"task:bitrix:{task_id}",
                            priority="normal",
                            priority_reasons=["Новый комментарий к задаче в Bitrix24"],
                            extra={"bitrix_task_id": task_id, "bitrix_comment_id": comment_id, "source": "bitrix24"},
                            task=upsert.model_dump(mode="json"),
                        ),
                    )
                )
        next_cursor = dict(cursor)
        if tasks or comments_read:
            next_cursor["changed_after"] = highest
        return SyncResult(items=items, next_cursor=next_cursor, warnings=warnings)
