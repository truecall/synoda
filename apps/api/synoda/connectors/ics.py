from __future__ import annotations

import hashlib
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from urllib.parse import urlparse
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
import icalendar
import recurring_ical_events

from synoda.connectors.base import Connector
from synoda.connectors.types import (
    CalendarUpsert,
    ConnectionResult,
    ConnectorInfo,
    NormalizedItem,
    RawEnvelope,
    SyncContext,
    SyncResult,
    clean_text,
    safe_http_url,
)
from synoda.core.errors import AppValidationError, IntegrationError

_MAX_ICS_BYTES = 8 * 1024 * 1024


def _validate_url(value: str) -> str:
    url = value.strip()
    parsed = urlparse(url)
    if parsed.scheme not in {"https", "http"} or not parsed.hostname:
        raise AppValidationError("Укажите корректный URL ICS-календаря.")
    if any(ch.isspace() or ord(ch) < 32 for ch in url) or len(url) > 2000:
        raise AppValidationError("URL ICS-календаря содержит недопустимые символы.")
    return url


def _tz(name: Any) -> ZoneInfo:
    try:
        return ZoneInfo(str(name)) if name else ZoneInfo("UTC")
    except (ZoneInfoNotFoundError, ValueError):
        return ZoneInfo("UTC")


def _decode_dt(value: Any, tz: ZoneInfo) -> tuple[datetime, bool]:
    """Return an aware UTC datetime and an all-day flag."""
    if isinstance(value, datetime):
        if value.tzinfo is None:
            value = value.replace(tzinfo=tz)
        return value.astimezone(UTC), False
    if isinstance(value, date):
        local = datetime.combine(value, time.min, tzinfo=tz)
        return local.astimezone(UTC), True
    raise ValueError("Некорректная дата в ICS")


def _component_dates(component: icalendar.cal.Component, tz_name: Any) -> tuple[datetime, datetime, bool]:
    tz = _tz(tz_name)
    raw_start = component.decoded("DTSTART")
    start, all_day = _decode_dt(raw_start, tz)
    raw_end = component.get("DTEND")
    if raw_end is not None:
        end, _ = _decode_dt(component.decoded("DTEND"), tz)
    else:
        duration = component.get("DURATION")
        if duration is not None:
            delta = component.decoded("DURATION")
            end = start + delta  # type: ignore[operator]
        else:
            end = start + timedelta(days=1 if all_day else 1, hours=0 if all_day else 1)
    if end <= start:
        end = start + timedelta(minutes=30)
    # A date-only DTEND is exclusive; that already matches our storage semantics.
    return start, end, all_day


def _occurrence_external_id(uid: str, component: icalendar.cal.Component, start: datetime) -> str:
    recurrence_id = component.get("RECURRENCE-ID")
    if recurrence_id is not None:
        try:
            raw = recurrence_id.to_ical().decode("utf-8", errors="replace")[:120]
        except Exception:
            raw = str(recurrence_id)[:120]
        return f"{uid}::{raw}"
    return uid or f"ics-{start.isoformat()}"


def parse_ics_events(ics_bytes: bytes, *, window_start: datetime, window_end: datetime) -> list[dict[str, Any]]:
    """Expand bounded occurrences from an ICS document. Pure function used by tests."""
    calendar = icalendar.Calendar.from_ical(ics_bytes)
    calendar_tz = calendar.get("X-WR-TIMEZONE")
    occurrences = recurring_ical_events.of(calendar).between(window_start, window_end)
    parsed: list[dict[str, Any]] = []
    for component in occurrences:
        if component.name != "VEVENT":
            continue
        try:
            uid = str(component.get("UID") or "").strip() or "without-uid"
            start, end, all_day = _component_dates(
                component,
                component.get("DTSTART").params.get("TZID") if component.get("DTSTART") is not None else calendar_tz,
            )
            title = clean_text(str(component.get("SUMMARY") or "Событие календаря"), limit=1000)
            description = clean_text(str(component.get("DESCRIPTION") or ""), limit=20_000)
            location = clean_text(str(component.get("LOCATION") or ""), limit=300) or None
            status_raw = str(component.get("STATUS") or "CONFIRMED").lower()
            status = status_raw if status_raw in {"confirmed", "tentative", "cancelled"} else "confirmed"
            origin_url = safe_http_url(str(component.get("URL") or "")) or None
            tzid = None
            dtstart_raw = component.get("DTSTART")
            if dtstart_raw is not None:
                tzid = dtstart_raw.params.get("TZID")
            timezone_name = str(tzid or calendar_tz or "UTC")[:64]
            try:
                ZoneInfo(timezone_name)
            except Exception:
                timezone_name = "UTC"
            external_id = _occurrence_external_id(uid, component, start)[:300]
            recurrence_ref = None
            rrule = component.get("RRULE")
            if rrule is not None:
                recurrence_ref = str(rrule.to_ical().decode("utf-8", errors="replace"))[:300]
            parsed.append(
                {
                    "external_id": external_id,
                    "uid": uid[:300],
                    "title": title,
                    "description": description,
                    "location": location,
                    "start_at": start,
                    "end_at": end,
                    "timezone": timezone_name,
                    "all_day": all_day,
                    "status": status,
                    "recurrence_ref": recurrence_ref,
                    "origin_url": origin_url,
                }
            )
        except Exception:
            # One malformed VEVENT must not discard the rest of the calendar.
            continue
    parsed.sort(key=lambda item: item["start_at"])
    return parsed


class IcsConnector(Connector):
    info = ConnectorInfo(
        type="ics",
        label="Календарь ICS / подписка",
        description="Чтение календаря по закрытой ICS-ссылке. Поддерживаются повторяющиеся события.",
        supports_poll=True,
        requires_credentials=True,
        scopes=["calendar:read"],
        fields=[
            {"name": "url", "label": "Ссылка на ICS-календарь", "type": "password", "required": True, "secret": True},
            {"name": "username", "label": "Логин (если нужен)", "type": "text", "required": False, "secret": True},
            {"name": "password", "label": "Пароль (если нужен)", "type": "password", "required": False, "secret": True},
            {"name": "days_back", "label": "Показывать события за, дней", "type": "number", "default": 30},
            {"name": "days_forward", "label": "Показывать события вперёд, дней", "type": "number", "default": 90},
            {"name": "max_events", "label": "Лимит событий за синхронизацию", "type": "number", "default": 300},
        ],
    )

    def validate_connection(self, config: dict[str, Any], credentials: dict[str, Any]) -> ConnectionResult:
        url = _validate_url(str(credentials.get("url") or ""))
        username = str(credentials.get("username") or "").strip()
        password = str(credentials.get("password") or "")
        if bool(username) != bool(password):
            raise AppValidationError("Для Basic-авторизации ICS укажите и логин, и пароль, либо оставьте оба пустыми.")
        try:
            days_back = int(config.get("days_back") or 30)
            days_forward = int(config.get("days_forward") or 90)
            max_events = int(config.get("max_events") or 300)
        except (TypeError, ValueError) as exc:
            raise AppValidationError("Параметры ICS-календаря должны быть числами.") from exc
        if not 0 <= days_back <= 365:
            raise AppValidationError("days_back должен быть от 0 до 365.")
        if not 1 <= days_forward <= 730:
            raise AppValidationError("days_forward должен быть от 1 до 730.")
        if not 1 <= max_events <= 1000:
            raise AppValidationError("max_events должен быть от 1 до 1000.")
        unknown = set(config) - {"days_back", "days_forward", "max_events"}
        if unknown:
            raise AppValidationError(f"Неизвестные параметры ICS: {', '.join(sorted(unknown))}")
        clean_credentials = {"url": url}
        if username:
            clean_credentials.update({"username": username, "password": password})
        return ConnectionResult(
            config={"days_back": days_back, "days_forward": days_forward, "max_events": max_events},
            credentials=clean_credentials,
            scopes=["calendar:read"],
        )

    async def _download(self, credentials: dict[str, Any]) -> bytes:
        auth = None
        if credentials.get("username") and credentials.get("password"):
            auth = httpx.BasicAuth(str(credentials["username"]), str(credentials["password"]))
        try:
            async with (
                httpx.AsyncClient(timeout=httpx.Timeout(30.0), follow_redirects=False, auth=auth) as client,
                client.stream("GET", str(credentials["url"])) as response,
            ):
                if response.status_code in {401, 403}:
                    raise IntegrationError(
                        "ICS_AUTH_REQUIRED",
                        "Календарь отклонил доступ. Проверьте ссылку или авторизацию.",
                        auth_required=True,
                    )
                if response.status_code == 429:
                    retry_after = None
                    import contextlib

                    with contextlib.suppress(ValueError):
                        retry_after = float(response.headers.get("Retry-After", ""))
                    raise IntegrationError(
                        "ICS_RATE_LIMIT",
                        "Сервер календаря ограничил частоту запросов.",
                        retryable=True,
                        retry_after=retry_after,
                    )
                if response.status_code >= 400:
                    raise IntegrationError(
                        "ICS_HTTP_ERROR",
                        f"Сервер календаря вернул ошибку HTTP {response.status_code}.",
                        retryable=response.status_code >= 500,
                    )
                chunks: list[bytes] = []
                total = 0
                async for chunk in response.aiter_bytes():
                    total += len(chunk)
                    if total > _MAX_ICS_BYTES:
                        raise IntegrationError("ICS_TOO_LARGE", "ICS-календарь превышает допустимый размер 8 МБ.")
                    chunks.append(chunk)
                return b"".join(chunks)
        except IntegrationError:
            raise
        except (httpx.TimeoutException, httpx.TransportError) as exc:
            raise IntegrationError(
                "ICS_NETWORK_ERROR", "Не удалось загрузить ICS-календарь. Повторим позже.", retryable=True
            ) from exc

    async def verify_connection(self, config: dict[str, Any], credentials: dict[str, Any]) -> None:
        raw = await self._download(credentials)
        if b"BEGIN:VCALENDAR" not in raw[:2000]:
            raise IntegrationError("ICS_INVALID", "По ссылке не найден ICS-календарь.")
        try:
            icalendar.Calendar.from_ical(raw)
        except Exception as exc:
            raise IntegrationError("ICS_INVALID", "Не удалось разобрать ICS-календарь.") from exc

    async def sync(self, ctx: SyncContext) -> SyncResult:
        raw = await self._download(ctx.credentials)
        now = ctx.now.astimezone(UTC)
        window_start = now - timedelta(days=int(ctx.config.get("days_back") or 30))
        window_end = now + timedelta(days=int(ctx.config.get("days_forward") or 90))
        try:
            parsed = parse_ics_events(raw, window_start=window_start, window_end=window_end)
        except Exception as exc:
            raise IntegrationError("ICS_PARSE_ERROR", "Не удалось разобрать ICS-календарь.") from exc
        limit = int(ctx.config.get("max_events") or 300)
        warnings: list[str] = []
        if len(parsed) > limit:
            warnings.append(f"В окно календаря попало {len(parsed)} событий; импортированы первые {limit}.")
            parsed = parsed[:limit]
        items: list[RawEnvelope] = []
        for entry in parsed:
            start: datetime = entry["start_at"]
            end: datetime = entry["end_at"]
            title: str = entry["title"]
            external_id: str = entry["external_id"]
            local_start = start.astimezone(UTC).strftime("%d.%m.%Y %H:%M UTC")
            preview = f"{local_start} · {title}"
            if entry.get("location"):
                preview = f"{local_start} · {entry['location']} · {title}"
            if entry["description"]:
                preview = f"{preview}. {entry['description'][:250]}"
            version_hash = hashlib.sha256(
                f"{title}|{start.isoformat()}|{end.isoformat()}|{entry['status']}|{entry['description']}|{entry['location']}".encode()
            ).hexdigest()[:16]
            dedupe = f"ics:{external_id}:{version_hash}"[:300]
            priority = "normal"
            reasons = ["Событие импортировано из подключённого календаря"]
            if entry["status"] == "cancelled":
                priority = "low"
                reasons = ["Событие отменено в календаре"]
            elif start >= now and start - now <= timedelta(hours=24):
                priority = "high"
                reasons = ["Встреча начинается в ближайшие 24 часа"]
            calendar_payload = CalendarUpsert(
                external_id=external_id,
                title=title,
                description=entry["description"],
                location=entry["location"],
                start_at=start,
                end_at=end,
                timezone=entry["timezone"],
                all_day=entry["all_day"],
                status=entry["status"],
                recurrence_ref=entry["recurrence_ref"],
                origin_url=entry["origin_url"],
            )
            items.append(
                RawEnvelope(
                    idempotency_key=hashlib.sha256(dedupe.encode()).hexdigest()[:64].join(["ics:", ""]),
                    normalized=NormalizedItem(
                        event_type="calendar.updated",
                        dedupe_key=dedupe,
                        remote_type="calendar_event",
                        remote_id=external_id,
                        remote_version=version_hash,
                        subject=f"Календарь: {title}"[:1000],
                        preview=clean_text(preview, limit=2000),
                        body=entry["description"] or title,
                        actor_name="Календарь",
                        occurred_at=now,
                        origin_url=entry["origin_url"],
                        group_key=f"calendar:{external_id}"[:200],
                        priority=priority,  # type: ignore[arg-type]
                        priority_reasons=reasons,
                        extra={"calendar_uid": entry["uid"], "source": "ics"},
                        calendar=calendar_payload.model_dump(mode="json"),
                    ),
                )
            )
        return SyncResult(items=items, next_cursor={"synced_at": now.isoformat()}, warnings=warnings)
