from __future__ import annotations

import hashlib
import hmac
import json
from datetime import UTC, datetime
from typing import Any

from synoda.connectors.types import ConnectionResult, ConnectorInfo, NormalizedItem, clean_text, safe_http_url
from synoda.core.config import get_settings
from synoda.core.crypto import generate_webhook_secret
from synoda.core.errors import AppValidationError


def _parse_occurred_at(value: Any) -> datetime:
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        # Unix milliseconds are common in monitoring payloads.
        seconds = float(value) / 1000 if value > 10_000_000_000 else float(value)
        return datetime.fromtimestamp(seconds, tz=UTC)
    if isinstance(value, str) and value.strip():
        raw = value.strip().replace("Z", "+00:00")
        try:
            parsed = datetime.fromisoformat(raw)
        except ValueError:
            return datetime.now(UTC)
        if parsed.tzinfo is None:
            parsed = parsed.replace(tzinfo=UTC)
        return parsed.astimezone(UTC)
    return datetime.now(UTC)


def _infer_priority(payload: dict[str, Any], event_type: str) -> tuple[str, list[str]]:
    reasons: list[str] = []
    raw = str(payload.get("priority") or payload.get("severity") or "").strip().lower()
    mapping = {
        "critical": "critical",
        "fatal": "critical",
        "disaster": "critical",
        "emergency": "critical",
        "high": "high",
        "warning": "high",
        "warn": "high",
        "error": "high",
        "normal": "normal",
        "info": "normal",
        "low": "low",
        "notclassified": "normal",
        "unknown": "normal",
    }
    if event_type == "oncall.alert":
        reasons.append("Аварийный сигнал из подключённого источника мониторинга")
        return (
            "critical"
            if raw in {"", "critical", "fatal", "disaster", "emergency", "high", "warning", "error"}
            else mapping.get(raw, "normal"),
            reasons,
        )
    if event_type == "oncall.recovered":
        return ("normal", ["Сигнал восстановления"])
    priority = mapping.get(raw, "normal")
    if raw in mapping:
        reasons.append(f"Приоритет указан источником: {raw}")
    return priority, reasons


def normalize_webhook(payload: Any, *, delivery_key: str) -> NormalizedItem:
    """Turn a signed generic webhook into the canonical event envelope.

    Webhook payloads are authenticated by the transport but their text remains untrusted data.
    """
    if not isinstance(payload, dict):
        raise AppValidationError("Тело webhook должно быть JSON-объектом.")
    nested = payload.get("event") if isinstance(payload.get("event"), dict) else payload
    body = nested if isinstance(nested, dict) else {}
    event_type_raw = str(body.get("event_type") or body.get("type") or "webhook.event").strip().lower()
    alias = {
        "alert": "oncall.alert",
        "recovered": "oncall.recovered",
        "webhook": "webhook.event",
        "email": "email.received",
        "task": "task.updated",
        "calendar": "calendar.updated",
    }
    event_type = alias.get(event_type_raw, event_type_raw)
    if not event_type.startswith("webhook.") and "." not in event_type:
        event_type = f"webhook.{event_type}"
    # Unknown type names are mapped into the extensible webhook namespace.
    if not all(part.replace("_", "").isalnum() and part for part in event_type.split(".")):
        event_type = "webhook.event"
    event_type = event_type[:80]
    meta = body.get("metadata") if isinstance(body.get("metadata"), dict) else {}
    priority, reasons = _infer_priority(body, event_type)
    explicit_subject = body.get("subject") or body.get("title") or body.get("message")
    text_body = body.get("body") or body.get("text") or body.get("description") or body.get("message") or ""
    preview = body.get("preview") or body.get("summary") or text_body
    subject = clean_text(explicit_subject or text_body or f"Событие webhook · {event_type}", limit=1000)
    occurred = _parse_occurred_at(body.get("occurred_at") or body.get("timestamp") or body.get("created_at"))
    remote_id = clean_text(body.get("id") or body.get("event_id") or body.get("external_id") or delivery_key, limit=300)
    remote_version = clean_text(body.get("version") or body.get("updated_at") or "", limit=120) or None
    group_key = clean_text(body.get("group_key") or body.get("correlation_id") or "", limit=200) or None
    origin = safe_http_url(body.get("origin_url") or body.get("url"))
    actor = body.get("actor")
    actor_name = None
    if isinstance(actor, dict):
        actor_name = clean_text(actor.get("display_name") or actor.get("name") or "", limit=200) or None
    elif isinstance(actor, str):
        actor_name = clean_text(actor, limit=200) or None
    priority = priority if priority in {"critical", "high", "normal", "low"} else "normal"
    dedupe_key = f"webhook:{remote_id}:{delivery_key}"[:300]
    extra: dict[str, Any] = {"delivery_key": delivery_key, "source": "webhook"}
    if meta:
        extra["metadata"] = meta
    return NormalizedItem(
        event_type=event_type,
        dedupe_key=dedupe_key,
        remote_type=str(body.get("remote_type") or "webhook_event")[:80],
        remote_id=remote_id,
        remote_version=remote_version,
        subject=subject,
        preview=clean_text(preview, limit=2000),
        body=clean_text(
            text_body if isinstance(text_body, str) else json.dumps(text_body, ensure_ascii=False), limit=200_000
        ),
        actor_name=actor_name,
        occurred_at=occurred,
        origin_url=origin,
        group_key=group_key,
        priority=priority,  # type: ignore[arg-type]
        priority_reasons=reasons,
        extra=extra,
    )


def verify_webhook_signature(
    *,
    secret: str,
    timestamp_header: str | None,
    signature_header: str | None,
    body: bytes,
    now: datetime | None = None,
) -> None:
    """Verify HMAC-SHA256(timestamp + '.' + raw_body) with a bounded replay window."""

    settings = get_settings()
    if not timestamp_header or not signature_header:
        raise AppValidationError("Отсутствуют заголовки подписи webhook.", code="WEBHOOK_SIGNATURE_MISSING")
    try:
        timestamp = int(timestamp_header)
    except ValueError as exc:
        raise AppValidationError("Некорректная отметка времени webhook.", code="WEBHOOK_TIMESTAMP_INVALID") from exc
    current = int((now or datetime.now(UTC)).timestamp())
    if abs(current - timestamp) > settings.webhook_max_skew_seconds:
        raise AppValidationError("Срок действия подписи webhook истёк.", code="WEBHOOK_TIMESTAMP_EXPIRED")
    signed = str(timestamp).encode("ascii") + b"." + body
    expected = "sha256=" + hmac.new(secret.encode("utf-8"), signed, hashlib.sha256).hexdigest()
    provided = signature_header.strip()
    if not provided.startswith("sha256="):
        provided = "sha256=" + provided
    if not hmac.compare_digest(expected, provided):
        raise AppValidationError("Подпись webhook недействительна.", code="WEBHOOK_SIGNATURE_INVALID")


WEBHOOK_INFO = ConnectorInfo(
    type="webhook",
    label="Универсальный webhook",
    description="Приём подписанных событий от мониторинга, автоматизаций и других систем.",
    supports_poll=False,
    supports_webhook=True,
    requires_credentials=False,
    scopes=["ingress:webhook"],
    fields=[],
)


def validate_webhook_connection(config: dict[str, Any], credentials: dict[str, Any]) -> ConnectionResult:
    allowed = {"min_priority"}
    extra = set(config) - allowed
    if extra:
        raise AppValidationError(f"Неизвестные параметры webhook: {', '.join(sorted(extra))}")
    min_priority = config.get("min_priority", "normal")
    if min_priority not in {"low", "normal", "high", "critical"}:
        raise AppValidationError("min_priority должен быть low, normal, high или critical.")
    return ConnectionResult(config={"min_priority": min_priority}, credentials={}, scopes=["ingress:webhook"])


def create_webhook_secret() -> str:
    return generate_webhook_secret()


__all__ = [
    "WEBHOOK_INFO",
    "create_webhook_secret",
    "normalize_webhook",
    "validate_webhook_connection",
    "verify_webhook_signature",
]
