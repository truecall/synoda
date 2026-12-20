from __future__ import annotations

import contextlib
from datetime import UTC, datetime
from typing import Any

import httpx

from synoda.connectors.base import Connector
from synoda.connectors.types import (
    ConnectionResult,
    ConnectorInfo,
    NormalizedItem,
    RawEnvelope,
    SyncContext,
    SyncResult,
    clean_text,
    safe_http_url,
)
from synoda.core.config import get_settings
from synoda.core.errors import AppValidationError, IntegrationError

_UPDATE_MESSAGE_KEYS = ("message", "edited_message", "channel_post", "edited_channel_post")
_ATTACHMENT_LABELS = {
    "photo": "фото",
    "document": "документ",
    "voice": "голосовое сообщение",
    "audio": "аудио",
    "video": "видео",
    "video_note": "видеосообщение",
    "sticker": "стикер",
    "animation": "анимация",
    "location": "геолокация",
    "contact": "контакт",
    "poll": "опрос",
}


def _validate_api_base(value: str) -> str:
    url = value.strip().rstrip("/")
    from urllib.parse import urlparse

    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise AppValidationError("Укажите корректный API base для Telegram Bot API.")
    if any(ch.isspace() or ord(ch) < 32 for ch in url) or len(url) > 500:
        raise AppValidationError("API base Telegram содержит недопустимые символы.")
    return url


def _parse_chat_ids(value: Any) -> list[int]:
    if value in (None, ""):
        return []
    raw_values: list[Any]
    if isinstance(value, str):
        raw_values = [part.strip() for part in value.split(",") if part.strip()]
    elif isinstance(value, list):
        raw_values = value
    else:
        raise AppValidationError("allowed_chat_ids должен быть списком числовых chat id.")
    parsed: list[int] = []
    for item in raw_values:
        try:
            chat_id = int(str(item).strip())
        except (TypeError, ValueError) as exc:
            raise AppValidationError("chat id Telegram должен быть целым числом (например -1001234567890).") from exc
        if chat_id not in parsed:
            parsed.append(chat_id)
    if len(parsed) > 100:
        raise AppValidationError("Можно указать не более 100 chat id.")
    return parsed


def _telegram_datetime(value: Any, fallback: datetime) -> datetime:
    try:
        seconds = int(value)
        return datetime.fromtimestamp(seconds, tz=UTC)
    except (TypeError, ValueError, OverflowError, OSError):
        return fallback


def _sender_name(message: dict[str, Any], chat: dict[str, Any]) -> str:
    sender = message.get("from") if isinstance(message.get("from"), dict) else None
    if sender is not None:
        parts = [sender.get("first_name"), sender.get("last_name")]
        name = " ".join(str(part).strip() for part in parts if part)
        if name:
            return name[:200]
        if sender.get("username"):
            return "@" + str(sender["username"])[:190]
    sender_chat = message.get("sender_chat") if isinstance(message.get("sender_chat"), dict) else None
    if sender_chat and sender_chat.get("title"):
        return str(sender_chat["title"])[:200]
    if chat.get("title"):
        return str(chat["title"])[:200]
    if chat.get("username"):
        return "@" + str(chat["username"])[:190]
    return "Telegram"


def _chat_label(chat: dict[str, Any]) -> str:
    return clean_text(
        str(chat.get("title") or chat.get("username") or chat.get("first_name") or chat.get("id") or "Telegram"),
        limit=160,
    )


def _message_text(message: dict[str, Any]) -> tuple[str, str]:
    """Return visible text/caption and a placeholder for unsupported attachments."""
    text = str(message.get("text") or message.get("caption") or "").strip()
    if text:
        return clean_text(text, limit=200_000), ""
    for key, label in _ATTACHMENT_LABELS.items():
        if message.get(key) is not None:
            return "", f"[Вложение: {label}]"
    return "", ""


class TelegramConnector(Connector):
    """Telegram Bot API connector: polls getUpdates and ingests only chats visible to the bot."""

    info = ConnectorInfo(
        type="telegram",
        label="Telegram · бот",
        description=(
            "Сообщения из чатов и каналов, где состоит ваш бот, и исходящие уведомления SYNODA через того же бота. "
            "Личные переписки других людей боту недоступны. Для группового чата добавьте бота в чат; getUpdates должен быть свободен (webhook не установлен)."
        ),
        supports_poll=True,
        requires_credentials=True,
        scopes=["telegram:read", "telegram:send"],
        fields=[
            {
                "name": "bot_token",
                "label": "Токен бота от @BotFather",
                "type": "password",
                "required": True,
                "secret": True,
                "placeholder": "123456789:AA...",
            },
            {
                "name": "allowed_chat_ids",
                "label": "Разрешённые chat id (через запятую; пусто — все чаты бота)",
                "type": "text",
                "required": False,
                "placeholder": "-1001234567890, 123456789",
            },
            {
                "name": "api_base",
                "label": "Telegram Bot API base (для локального Bot API)",
                "type": "text",
                "required": False,
                "default": "https://api.telegram.org",
                "placeholder": "https://api.telegram.org",
            },
            {
                "name": "max_updates",
                "label": "Лимит updates за синхронизацию",
                "type": "number",
                "required": False,
                "default": 100,
            },
        ],
    )

    def validate_connection(self, config: dict[str, Any], credentials: dict[str, Any]) -> ConnectionResult:
        token = str(credentials.get("bot_token") or "").strip()
        if len(token) < 20 or len(token) > 300 or any(ch.isspace() or ord(ch) < 32 for ch in token):
            raise AppValidationError("Укажите корректный токен бота Telegram от @BotFather.")
        chat_ids = _parse_chat_ids(config.get("allowed_chat_ids", []))
        api_base = _validate_api_base(str(config.get("api_base") or get_settings().telegram_api_base))
        try:
            max_updates = int(config.get("max_updates") or 100)
        except (TypeError, ValueError) as exc:
            raise AppValidationError("max_updates должен быть числом.") from exc
        if not 1 <= max_updates <= 100:
            raise AppValidationError("max_updates должен быть от 1 до 100.")
        unknown = set(config) - {"allowed_chat_ids", "api_base", "max_updates"}
        if unknown:
            raise AppValidationError(f"Неизвестные параметры Telegram: {', '.join(sorted(unknown))}")
        return ConnectionResult(
            config={"allowed_chat_ids": chat_ids, "api_base": api_base, "max_updates": max_updates},
            credentials={"bot_token": token},
            scopes=["telegram:read", "telegram:send"],
        )

    async def _call(self, api_base: str, token: str, method: str, params: dict[str, Any] | None = None) -> Any:
        url = f"{api_base.rstrip('/')}/bot{token}/{method}"
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(25.0, connect=10.0)) as client:
                response = await client.post(url, json=params or {})
        except httpx.TimeoutException as exc:
            raise IntegrationError("TELEGRAM_TIMEOUT", "Telegram Bot API не ответил вовремя.", retryable=True) from exc
        except httpx.TransportError as exc:
            raise IntegrationError(
                "TELEGRAM_NETWORK_ERROR", "Не удалось связаться с Telegram Bot API.", retryable=True
            ) from exc
        if response.status_code in {401, 404}:
            raise IntegrationError(
                "TELEGRAM_AUTH_REQUIRED",
                "Telegram отклонил токен бота. Проверьте токен @BotFather.",
                auth_required=True,
            )
        if response.status_code == 409:
            raise IntegrationError(
                "TELEGRAM_WEBHOOK_ACTIVE",
                "У бота установлен webhook — getUpdates недоступен. Снимите webhook (deleteWebhook) или используйте другой бот.",
            )
        if response.status_code == 429:
            retry_after = None
            with contextlib.suppress(ValueError):
                retry_after = float(response.headers.get("Retry-After", ""))
            raise IntegrationError(
                "TELEGRAM_RATE_LIMIT", "Telegram ограничил частоту запросов.", retryable=True, retry_after=retry_after
            )
        if response.status_code >= 500:
            raise IntegrationError("TELEGRAM_HTTP_ERROR", "Telegram Bot API временно недоступен.", retryable=True)
        if response.status_code >= 400:
            raise IntegrationError(
                "TELEGRAM_API_ERROR", f"Telegram Bot API отклонил запрос (HTTP {response.status_code})."
            )
        try:
            data = response.json()
        except ValueError as exc:
            raise IntegrationError(
                "TELEGRAM_BAD_RESPONSE", "Telegram Bot API вернул некорректный ответ.", retryable=True
            ) from exc
        if not isinstance(data, dict):
            raise IntegrationError(
                "TELEGRAM_BAD_RESPONSE", "Telegram Bot API вернул неожиданный ответ.", retryable=True
            )
        if not data.get("ok"):
            description = str(data.get("description") or "неизвестная ошибка")[:200]
            raise IntegrationError("TELEGRAM_API_ERROR", f"Telegram Bot API: {description}")
        return data.get("result")

    async def verify_connection(self, config: dict[str, Any], credentials: dict[str, Any]) -> None:
        api_base = str(config.get("api_base") or get_settings().telegram_api_base)
        token = str(credentials["bot_token"])
        me = await self._call(api_base, token, "getMe")
        if not isinstance(me, dict) or not me.get("is_bot"):
            raise IntegrationError("TELEGRAM_BAD_TOKEN", "Telegram вернул некорректный профиль бота.")
        hook = await self._call(api_base, token, "getWebhookInfo")
        if isinstance(hook, dict) and hook.get("url"):
            raise IntegrationError(
                "TELEGRAM_WEBHOOK_ACTIVE",
                "У бота установлен webhook — getUpdates недоступен. Снимите webhook (deleteWebhook) или используйте другой бот.",
            )

    async def sync(self, ctx: SyncContext) -> SyncResult:
        config = dict(ctx.config or {})
        credentials = dict(ctx.credentials or {})
        api_base = str(config.get("api_base") or get_settings().telegram_api_base)
        token = str(credentials["bot_token"])
        cursor = dict(ctx.cursor or {})
        last_update_id = cursor.get("last_update_id")
        params: dict[str, Any] = {
            "timeout": 0,
            "limit": int(config.get("max_updates") or 100),
            "allowed_updates": ["message", "edited_message", "channel_post", "edited_channel_post"],
        }
        if isinstance(last_update_id, int):
            params["offset"] = last_update_id + 1
        result = await self._call(api_base, token, "getUpdates", params)
        updates = result if isinstance(result, list) else []
        allowed = {int(chat_id) for chat_id in (config.get("allowed_chat_ids") or [])}
        now = ctx.now.astimezone(UTC)
        items: list[RawEnvelope] = []
        highest = last_update_id if isinstance(last_update_id, int) else None
        for update in updates:
            if not isinstance(update, dict):
                continue
            update_id = update.get("update_id")
            if isinstance(update_id, int) and (highest is None or update_id > highest):
                highest = update_id
            if not isinstance(update_id, int):
                continue
            message = next((update[key] for key in _UPDATE_MESSAGE_KEYS if isinstance(update.get(key), dict)), None)
            if message is None:
                continue
            chat = message.get("chat") if isinstance(message.get("chat"), dict) else {}
            chat_id = chat.get("id")
            if not isinstance(chat_id, int):
                continue
            is_edited = "edited_message" in update or "edited_channel_post" in update
            if allowed and chat_id not in allowed:
                continue
            text, attachment = _message_text(message)
            if not text and not attachment:
                continue
            body = text or attachment
            message_id = message.get("message_id")
            if not isinstance(message_id, int):
                continue
            occurred = _telegram_datetime(message.get("edit_date") or message.get("date"), now)
            version = str(message.get("edit_date") or message.get("date") or message_id)
            chat_title = _chat_label(chat)
            sender = _sender_name(message, chat)
            first_line = " ".join(body.split())[:120]
            subject = clean_text(f"{sender} · {first_line}" if first_line else f"{sender} · {attachment}", limit=1000)
            username = str(chat.get("username") or "").strip()
            origin_url = safe_http_url(f"https://t.me/{username}/{message_id}") if username else None
            preview = clean_text(body, limit=2000)
            dedupe = f"telegram:{chat_id}:{message_id}:{version}"
            items.append(
                RawEnvelope(
                    idempotency_key=dedupe[:255],
                    normalized=NormalizedItem(
                        event_type="chat.message",
                        dedupe_key=dedupe[:300],
                        remote_type="telegram_message",
                        remote_id=f"{chat_id}:{message_id}"[:300],
                        remote_version=version[:120],
                        subject=subject,
                        preview=preview or attachment,
                        body=body,
                        actor_name=sender,
                        occurred_at=occurred,
                        origin_url=origin_url,
                        group_key=f"telegram:{chat_id}"[:200],
                        priority="normal",
                        priority_reasons=["Новое сообщение в Telegram"],
                        extra={
                            "source": "telegram",
                            "telegram_chat_id": chat_id,
                            "telegram_message_id": message_id,
                            "chat_title": chat_title,
                            "edited": is_edited,
                        },
                    ),
                )
            )
        next_cursor = dict(cursor)
        if highest is not None:
            next_cursor["last_update_id"] = highest
        return SyncResult(items=items, next_cursor=next_cursor)
