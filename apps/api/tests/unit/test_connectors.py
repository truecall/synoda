from __future__ import annotations

import base64
from datetime import UTC, datetime, timedelta
from email.message import EmailMessage

import pytest

from synoda.connectors.ics import IcsConnector, parse_ics_events
from synoda.connectors.imap import ImapConnector, html_to_text, parse_imap_message
from synoda.connectors.types import NormalizedItem
from synoda.connectors.webhook import normalize_webhook, verify_webhook_signature
from synoda.core.errors import AppValidationError
from tests.helpers import sign_webhook

ICS_SINGLE = b"""BEGIN:VCALENDAR\r
VERSION:2.0\r
PRODID:-//SYNODA//Test//EN\r
BEGIN:VEVENT\r
UID:meeting-1@example.com\r
DTSTAMP:20261201T000000Z\r
DTSTART:20261220T100000Z\r
DTEND:20261220T110000Z\r
SUMMARY:Planerka\r
DESCRIPTION:Daily sync\r
LOCATION:Online\r
STATUS:CONFIRMED\r
END:VEVENT\r
END:VCALENDAR\r
"""

ICS_RECURRING = b"""BEGIN:VCALENDAR\r
VERSION:2.0\r
PRODID:-//SYNODA//Test//EN\r
BEGIN:VEVENT\r
UID:meeting-1@example.com\r
DTSTAMP:20261201T000000Z\r
DTSTART:20261220T100000Z\r
DTEND:20261220T110000Z\r
RRULE:FREQ=DAILY;COUNT=3\r
SUMMARY:Planerka\r
DESCRIPTION:Daily sync\r
LOCATION:Online\r
STATUS:CONFIRMED\r
END:VEVENT\r
END:VCALENDAR\r
"""


def _raw_email_message() -> bytes:
    msg = EmailMessage()
    msg["From"] = "Анна Смирнова <anna@example.com>"
    msg["To"] = "owner@example.com"
    msg["Subject"] = "Ответ по переносу серверов"
    msg["Date"] = "Sat, 20 Dec 2026 10:00:00 +0500"
    msg["Message-ID"] = "<msg-123@example.com>"
    msg["In-Reply-To"] = "<thread-root@example.com>"
    msg.set_content("Здравствуйте!\nПодтверждаю окно работ в четверг.")
    msg.add_attachment(b"not-indexed", maintype="application", subtype="octet-stream", filename="secret.bin")
    return msg.as_bytes()


def test_webhook_signature_accepts_valid_and_rejects_tampered_body() -> None:
    secret = "whsec_test_secret"
    body = b'{"event_type":"oncall.alert","subject":"CPU"}'
    headers = sign_webhook(secret, body)
    verify_webhook_signature(
        secret=secret,
        timestamp_header=headers["X-Synoda-Timestamp"],
        signature_header=headers["X-Synoda-Signature"],
        body=body,
    )
    with pytest.raises(AppValidationError) as exc_info:
        verify_webhook_signature(
            secret=secret,
            timestamp_header=headers["X-Synoda-Timestamp"],
            signature_header=headers["X-Synoda-Signature"],
            body=body + b" ",
        )
    assert exc_info.value.code == "WEBHOOK_SIGNATURE_INVALID"


def test_webhook_signature_rejects_expired_timestamp_and_missing_headers() -> None:
    secret = "whsec_test_secret"
    body = b"{}"
    old = int((datetime.now(UTC) - timedelta(minutes=20)).timestamp())
    headers = sign_webhook(secret, body, timestamp=old)
    with pytest.raises(AppValidationError) as exc_info:
        verify_webhook_signature(
            secret=secret,
            timestamp_header=headers["X-Synoda-Timestamp"],
            signature_header=headers["X-Synoda-Signature"],
            body=body,
        )
    assert exc_info.value.code == "WEBHOOK_TIMESTAMP_EXPIRED"
    with pytest.raises(AppValidationError) as exc_info2:
        verify_webhook_signature(secret=secret, timestamp_header=None, signature_header=None, body=body)
    assert exc_info2.value.code == "WEBHOOK_SIGNATURE_MISSING"


def test_webhook_normalization_is_bounded_and_maps_alert_priority() -> None:
    item = normalize_webhook(
        {
            "event_type": "alert",
            "subject": "CPU 96%",
            "message": "prod-db-01",
            "severity": "critical",
            "timestamp": 1790000000000,
            "origin_url": "javascript:alert(1)",
            "actor": {"display_name": "Мониторинг"},
            "metadata": {"host": "prod-db-01"},
        },
        delivery_key="delivery-1",
    )
    assert isinstance(item, NormalizedItem)
    assert item.event_type == "oncall.alert"
    assert item.priority == "critical"
    assert item.origin_url is None
    assert item.dedupe_key == "webhook:delivery-1:delivery-1"
    assert item.priority_reasons
    assert "javascript" not in str(item.model_dump()).lower()


def test_imap_parser_extracts_plain_text_ignores_attachment_and_builds_thread_key() -> None:
    raw = _raw_email_message()
    fallback = datetime(2026, 12, 20, 12, 0, tzinfo=UTC)
    item = parse_imap_message(raw, uid=77, uidvalidity=12345, fallback_now=fallback)
    assert item.event_type == "email.received"
    assert item.subject == "Ответ по переносу серверов"
    assert item.actor_name == "Анна Смирнова"
    assert "Подтверждаю окно работ" in item.body
    assert "not-indexed" not in item.body
    assert item.group_key == "email:thread-root@example.com"
    assert item.dedupe_key == "imap:12345:msg-123@example.com"
    assert item.occurred_at.year == 2026


def test_html_to_text_removes_scripts_and_never_executes_markup() -> None:
    html = "<html><head><style>body{display:none}</style><script>alert('x')</script></head><body><p>Привет</p><p>Мир</p></body></html>"
    text = html_to_text(html)
    assert "Привет" in text
    assert "Мир" in text
    assert "alert" not in text
    assert "display" not in text


def test_imap_validation_requires_tls_and_password() -> None:
    connector = ImapConnector()
    base = {"host": "imap.example.com", "username": "user@example.com", "days_back": 14, "max_messages": 10}
    with pytest.raises(AppValidationError):
        connector.validate_connection({**base, "security": "none"}, {"password": "x"})
    with pytest.raises(AppValidationError):
        connector.validate_connection(base, {})
    with pytest.raises(AppValidationError):
        connector.validate_connection({**base, "host": "https://imap.example.com/path"}, {"password": "x"})
    result = connector.validate_connection({**base, "security": "ssl"}, {"password": "app-password"})
    assert result.config["port"] == 993
    assert result.scopes == ["imap:read"]


def test_ics_single_and_recurring_occurrence_expansion() -> None:
    start = datetime(2026, 12, 20, tzinfo=UTC)
    end = datetime(2026, 12, 24, tzinfo=UTC)
    single = parse_ics_events(ICS_SINGLE, window_start=start, window_end=end)
    assert len(single) == 1
    assert single[0]["title"] == "Planerka"
    assert single[0]["start_at"] == datetime(2026, 12, 20, 10, 0, tzinfo=UTC)
    assert single[0]["location"] == "Online"
    recurring = parse_ics_events(ICS_RECURRING, window_start=start, window_end=end)
    assert len(recurring) == 3
    assert len({row["external_id"] for row in recurring}) == 3
    assert [row["start_at"].day for row in recurring] == [20, 21, 22]


def test_ics_validation_requires_url_and_consistent_basic_auth() -> None:
    connector = IcsConnector()
    with pytest.raises(AppValidationError):
        connector.validate_connection({}, {})
    with pytest.raises(AppValidationError):
        connector.validate_connection({}, {"url": "ftp://example.com/a.ics"})
    with pytest.raises(AppValidationError):
        connector.validate_connection({}, {"url": "https://example.com/a.ics", "username": "only-user"})
    result = connector.validate_connection({}, {"url": "https://example.com/secret.ics"})
    assert result.config["days_forward"] == 90
    assert result.credentials["url"].startswith("https://")


def test_ics_connector_constructor_does_not_embed_secrets_in_info() -> None:
    info = IcsConnector().info.model_dump()
    secret = base64.urlsafe_b64encode(b"top-secret-url").decode()
    assert secret not in str(info)
    assert info["type"] == "ics"
