from __future__ import annotations

import asyncio
import email
import hashlib
import imaplib
import re
import socket
import ssl
from datetime import UTC, datetime, timedelta
from email.header import decode_header, make_header
from email.message import Message
from email.utils import parseaddr, parsedate_to_datetime
from html.parser import HTMLParser
from typing import Any

from synoda.connectors.base import Connector
from synoda.connectors.types import (
    ConnectionResult,
    ConnectorInfo,
    NormalizedItem,
    RawEnvelope,
    SyncContext,
    SyncResult,
    clean_text,
)
from synoda.core.errors import AppValidationError, IntegrationError

_HOST_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9.\-]{0,251}[A-Za-z0-9])?$")
_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]


class _TextExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self._ignore_depth = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag.lower() in {"script", "style", "head"}:
            self._ignore_depth += 1
        if tag.lower() in {"br", "p", "div", "li", "tr"} and not self._ignore_depth:
            self.parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        if tag.lower() in {"script", "style", "head"} and self._ignore_depth:
            self._ignore_depth -= 1
        if tag.lower() in {"p", "div", "li", "tr"} and not self._ignore_depth:
            self.parts.append("\n")

    def handle_data(self, data: str) -> None:
        if not self._ignore_depth:
            self.parts.append(data)

    def text(self) -> str:
        return "".join(self.parts)


def html_to_text(html: str) -> str:
    parser = _TextExtractor()
    try:
        parser.feed(html)
        parser.close()
    except Exception:
        # A malformed HTML document must never break mail ingestion.
        return re.sub(r"<[^>]+>", " ", html)
    text = parser.text()
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n\s*\n\s*\n+", "\n\n", text)
    return text.strip()


def _decode_header_value(value: str | None) -> str:
    if not value:
        return ""
    try:
        return str(make_header(decode_header(value)))
    except Exception:
        return value


def _decode_payload(part: Message) -> str:
    payload = part.get_payload(decode=True)
    if payload is None:
        if isinstance(part.get_payload(), str):
            return part.get_payload()  # type: ignore[return-value]
        return ""
    if not isinstance(payload, bytes):
        return ""
    charset = part.get_content_charset() or "utf-8"
    try:
        return payload.decode(charset, errors="replace")
    except LookupError:
        return payload.decode("utf-8", errors="replace")


def _extract_body(message: Message) -> str:
    plain: list[str] = []
    html: list[str] = []
    parts = message.walk() if message.is_multipart() else [message]
    for part in parts:
        if part.is_multipart():
            continue
        disposition = (part.get_content_disposition() or "").lower()
        if disposition == "attachment":
            continue
        content_type = (part.get_content_type() or "").lower()
        try:
            if content_type == "text/plain":
                plain.append(_decode_payload(part))
            elif content_type == "text/html":
                html.append(html_to_text(_decode_payload(part)))
        except Exception:
            continue
    if plain:
        return clean_text("\n\n".join(plain), limit=200_000)
    if html:
        return clean_text("\n\n".join(html), limit=200_000)
    return ""


def _parse_date(value: str | None, fallback: datetime) -> datetime:
    if not value:
        return fallback
    try:
        parsed = parsedate_to_datetime(value)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=UTC)
        return parsed.astimezone(UTC)
    except Exception:
        return fallback


def parse_imap_message(raw: bytes, *, uid: int, uidvalidity: int, fallback_now: datetime) -> NormalizedItem:
    """Safely parse a raw RFC 822 message without loading remote content."""
    message = email.message_from_bytes(raw)
    message_id = _decode_header_value(message.get("Message-ID")).strip().strip("<>")
    if not message_id:
        digest = hashlib.sha256(raw[:20_000]).hexdigest()[:24]
        message_id = f"imap-{uidvalidity}-{uid}-{digest}"
    subject = clean_text(_decode_header_value(message.get("Subject")) or "(без темы)", limit=1000)
    from_value = _decode_header_value(message.get("From"))
    from_name, from_addr = parseaddr(from_value)
    body = _extract_body(message)
    text_preview = re.sub(r"\s+", " ", body).strip()[:300]
    occurred = _parse_date(message.get("Date"), fallback_now)
    reply_to = _decode_header_value(message.get("In-Reply-To")).strip()
    references = _decode_header_value(message.get("References")).strip()
    thread_ref = reply_to or (references.split()[0] if references else "") or message_id
    group_key = "email:" + thread_ref.strip("<>")[:180]
    actor = clean_text(from_name or from_addr or "Неизвестный отправитель", limit=200)
    return NormalizedItem(
        event_type="email.received",
        dedupe_key=f"imap:{uidvalidity}:{message_id}"[:300],
        remote_type="email_message",
        remote_id=message_id[:300],
        remote_version=str(uid),
        subject=subject,
        preview=text_preview,
        body=body,
        actor_name=actor,
        occurred_at=occurred,
        group_key=group_key,
        priority="normal",
        priority_reasons=["Новое письмо в подключённом ящике"],
        extra={
            "mailbox": "INBOX",
            "uid": uid,
            "message_id": message_id,
            "from_address": from_addr[:320] if from_addr else None,
        },
    )


def _validate_host(host: str) -> str:
    value = host.strip()
    if not _HOST_RE.fullmatch(value) or ".." in value:
        raise AppValidationError("Укажите корректное имя IMAP-сервера без схемы и пути.")
    return value


class ImapConnector(Connector):
    info = ConnectorInfo(
        type="imap",
        label="Почта IMAP",
        description="Чтение входящих писем из одного ящика. Письма не помечаются прочитанными.",
        supports_poll=True,
        requires_credentials=True,
        scopes=["imap:read"],
        fields=[
            {
                "name": "host",
                "label": "IMAP-сервер",
                "type": "text",
                "required": True,
                "placeholder": "imap.example.com",
            },
            {"name": "port", "label": "Порт", "type": "number", "default": 993},
            {
                "name": "security",
                "label": "Шифрование",
                "type": "select",
                "options": ["ssl", "starttls"],
                "default": "ssl",
            },
            {"name": "username", "label": "Логин", "type": "text", "required": True},
            {"name": "password", "label": "Пароль приложения", "type": "password", "required": True, "secret": True},
            {"name": "mailbox", "label": "Папка", "type": "text", "default": "INBOX"},
            {"name": "days_back", "label": "Глубина первого импорта, дней", "type": "number", "default": 14},
            {"name": "max_messages", "label": "Лимит писем за синхронизацию", "type": "number", "default": 30},
        ],
    )

    def validate_connection(self, config: dict[str, Any], credentials: dict[str, Any]) -> ConnectionResult:
        host = _validate_host(str(config.get("host") or ""))
        try:
            port = int(config.get("port") or 993)
        except (TypeError, ValueError) as exc:
            raise AppValidationError("Порт IMAP должен быть числом.") from exc
        if not 1 <= port <= 65535:
            raise AppValidationError("Порт IMAP вне допустимого диапазона.")
        security = str(config.get("security") or "ssl").lower()
        if security not in {"ssl", "starttls"}:
            raise AppValidationError("Для IMAP разрешены только ssl или starttls.")
        username = str(config.get("username") or "").strip()
        if not username:
            raise AppValidationError("Укажите логин IMAP.")
        mailbox = str(config.get("mailbox") or "INBOX").strip()
        if not mailbox or any(ord(ch) < 32 for ch in mailbox) or len(mailbox) > 100:
            raise AppValidationError("Некорректное имя папки IMAP.")
        try:
            days_back = int(config.get("days_back") or 14)
            max_messages = int(config.get("max_messages") or 30)
        except (TypeError, ValueError) as exc:
            raise AppValidationError("Параметры глубины импорта должны быть числами.") from exc
        if not 1 <= days_back <= 365:
            raise AppValidationError("days_back должен быть от 1 до 365.")
        if not 1 <= max_messages <= 100:
            raise AppValidationError("max_messages должен быть от 1 до 100.")
        password = str(credentials.get("password") or "")
        if not password:
            raise AppValidationError("Укажите пароль приложения для IMAP.")

        clean_config: dict[str, Any] = {
            "host": host,
            "port": port,
            "security": security,
            "username": username,
            "mailbox": mailbox,
            "days_back": days_back,
            "max_messages": max_messages,
        }
        scopes = ["imap:read"]

        # Optional outbound SMTP settings on the same mail account for the controlled R2 action.
        smtp_host_raw = config.get("smtp_host")
        from_address = str(config.get("from_address") or "").strip()
        if smtp_host_raw or from_address:
            smtp_host = _validate_host(str(smtp_host_raw or ""))
            if not from_address or "@" not in from_address or "\n" in from_address or "\r" in from_address:
                raise AppValidationError("Для отправки писем укажите корректный from_address.")
            smtp_security = str(config.get("smtp_security") or "ssl").lower()
            if smtp_security not in {"ssl", "starttls"}:
                raise AppValidationError("Для SMTP разрешены только ssl или starttls.")
            try:
                smtp_port = int(config.get("smtp_port") or (465 if smtp_security == "ssl" else 587))
            except (TypeError, ValueError) as exc:
                raise AppValidationError("Порт SMTP должен быть числом.") from exc
            if not 1 <= smtp_port <= 65535:
                raise AppValidationError("Порт SMTP вне допустимого диапазона.")
            clean_config.update(
                {
                    "smtp_host": smtp_host,
                    "smtp_port": smtp_port,
                    "smtp_security": smtp_security,
                    "from_address": from_address,
                }
            )
            scopes.append("smtp:send")

        known = {
            "host",
            "port",
            "security",
            "username",
            "mailbox",
            "days_back",
            "max_messages",
            "smtp_host",
            "smtp_port",
            "smtp_security",
            "from_address",
        }
        unknown = set(config) - known
        if unknown:
            raise AppValidationError(f"Неизвестные параметры IMAP: {', '.join(sorted(unknown))}")
        return ConnectionResult(config=clean_config, credentials={"password": password}, scopes=scopes)

    def _connect(self, config: dict[str, Any], credentials: dict[str, Any]) -> imaplib.IMAP4:
        host = str(config["host"])
        port = int(config["port"])
        timeout = 25
        try:
            if config.get("security") == "starttls":
                conn: imaplib.IMAP4 = imaplib.IMAP4(host, port, timeout=timeout)
                conn.starttls(ssl_context=ssl.create_default_context())
            else:
                conn = imaplib.IMAP4_SSL(host, port, ssl_context=ssl.create_default_context(), timeout=timeout)
        except (socket.gaierror, TimeoutError, OSError, ssl.SSLError) as exc:
            raise IntegrationError(
                "IMAP_NETWORK_ERROR", "Не удалось установить защищённое соединение с IMAP-сервером.", retryable=True
            ) from exc
        try:
            conn.login(str(config["username"]), str(credentials["password"]))
            status, _ = conn.select(str(config.get("mailbox") or "INBOX"), readonly=True)
            if status != "OK":
                raise imaplib.IMAP4.error("SELECT failed")
        except imaplib.IMAP4.error as exc:
            import contextlib

            with contextlib.suppress(Exception):
                conn.logout()
            raise IntegrationError(
                "IMAP_AUTH_FAILED",
                "IMAP-сервер отклонил вход или не открыл указанную папку. Нужна повторная авторизация.",
                auth_required=True,
            ) from exc
        return conn

    def _verify_sync(self, config: dict[str, Any], credentials: dict[str, Any]) -> None:
        conn = self._connect(config, credentials)
        try:
            status, _ = conn.noop()
            if status != "OK":
                raise IntegrationError("IMAP_VERIFY_FAILED", "IMAP-сервер не прошёл проверку.", retryable=True)
        finally:
            import contextlib

            with contextlib.suppress(Exception):
                conn.logout()

    async def verify_connection(self, config: dict[str, Any], credentials: dict[str, Any]) -> None:
        await asyncio.to_thread(self._verify_sync, config, credentials)

    def _uidvalidity(self, conn: imaplib.IMAP4) -> int:
        try:
            _, values = conn.response("UIDVALIDITY")
            if values and values[0] is not None:
                return int(values[0])
        except Exception:
            pass
        return 0

    def _fetch_sync(self, ctx: SyncContext) -> SyncResult:
        config = ctx.config
        conn = self._connect(config, ctx.credentials)
        try:
            uidvalidity = self._uidvalidity(conn)
            cursor = dict(ctx.cursor or {})
            last_uid = 0
            if cursor.get("uidvalidity") not in (None, uidvalidity):
                # Mailbox UID space was reset; start a bounded fresh import.
                cursor = {}
            if uidvalidity:
                last_uid = int(cursor.get("last_uid") or 0)
            now = ctx.now.astimezone(UTC)
            days_back = int(config.get("days_back") or 14)
            since_date = (now - timedelta(days=days_back)).date()
            since_str = f"{since_date.day:02d}-{_MONTHS[since_date.month - 1]}-{since_date.year}"
            status, data = conn.uid("search", None, "SINCE", since_str)
            if status != "OK":
                raise IntegrationError("IMAP_SEARCH_FAILED", "IMAP-сервер не выполнил поиск писем.", retryable=True)
            raw_uids = data[0].split() if data and data[0] else []
            uids = sorted({int(part) for part in raw_uids if part.isdigit() and int(part) > last_uid})
            limit = int(config.get("max_messages") or 30)
            uids = uids[:limit]
            items: list[RawEnvelope] = []
            highest = last_uid
            for uid in uids:
                try:
                    status, fetched = conn.uid("fetch", str(uid), "(BODY.PEEK[])")
                except imaplib.IMAP4.error as exc:
                    raise IntegrationError(
                        "IMAP_FETCH_FAILED", "IMAP-сервер не вернул письмо.", retryable=True
                    ) from exc
                if status != "OK":
                    raise IntegrationError("IMAP_FETCH_FAILED", "IMAP-сервер не вернул письмо.", retryable=True)
                raw_bytes: bytes | None = None
                for part in fetched or []:
                    if isinstance(part, tuple) and len(part) >= 2 and isinstance(part[1], (bytes, bytearray)):
                        raw_bytes = bytes(part[1])
                        break
                if not raw_bytes:
                    continue
                item = parse_imap_message(raw_bytes, uid=uid, uidvalidity=uidvalidity, fallback_now=now)
                item.extra["mailbox"] = str(config.get("mailbox") or "INBOX")
                highest = max(highest, uid)
                if len(raw_bytes) > 5 * 1024 * 1024:
                    item.extra["truncated_oversize"] = True
                items.append(RawEnvelope(idempotency_key=f"imap:{uidvalidity}:{uid}"[:255], normalized=item))
            next_cursor = {"uidvalidity": uidvalidity, "last_uid": highest}
            return SyncResult(items=items, next_cursor=next_cursor)
        finally:
            import contextlib

            with contextlib.suppress(Exception):
                conn.logout()

    async def sync(self, ctx: SyncContext) -> SyncResult:
        try:
            return await asyncio.to_thread(self._fetch_sync, ctx)
        except IntegrationError:
            raise
        except (socket.gaierror, TimeoutError, OSError, ssl.SSLError) as exc:
            raise IntegrationError(
                "IMAP_NETWORK_ERROR", "Соединение с IMAP-сервером прервано. Повторим попытку позже.", retryable=True
            ) from exc
        except imaplib.IMAP4.error as exc:
            raise IntegrationError(
                "IMAP_ERROR", "IMAP-сервер вернул ошибку. Проверьте настройки подключения.", retryable=True
            ) from exc
