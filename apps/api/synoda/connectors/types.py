from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

Priority = Literal["critical", "high", "normal", "low"]


def clean_text(value: Any, *, limit: int) -> str:
    if value is None:
        return ""
    text = str(value).replace("\x00", "")
    # Normalize CRLF; do not execute or render HTML here.
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    text = "\n".join(line.rstrip() for line in text.split("\n"))
    return text.strip()[:limit]


def safe_http_url(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    url = value.strip()
    if not url or len(url) > 2000:
        return None
    lower = url.lower()
    if not (lower.startswith("https://") or lower.startswith("http://")):
        return None
    # Control characters and whitespace are never valid in a URL we persist.
    if any(ch.isspace() or ord(ch) < 32 for ch in url):
        return None
    return url


class TaskUpsert(BaseModel):
    model_config = ConfigDict(extra="ignore")

    external_id: str = Field(min_length=1, max_length=200)
    title: str = Field(min_length=1, max_length=1000)
    description: str = ""
    status: Literal["todo", "in_progress", "done"] = "todo"
    due_at: datetime | None = None
    owner_name: str | None = Field(default=None, max_length=200)
    origin_url: str | None = None
    priority: Priority = "normal"

    @field_validator("description")
    @classmethod
    def _clean_description(cls, value: str) -> str:
        return clean_text(value, limit=20_000)

    @field_validator("origin_url")
    @classmethod
    def _clean_url(cls, value: str | None) -> str | None:
        return safe_http_url(value)


class CalendarUpsert(BaseModel):
    model_config = ConfigDict(extra="ignore")

    external_id: str = Field(min_length=1, max_length=300)
    title: str = Field(min_length=1, max_length=1000)
    description: str = ""
    location: str | None = Field(default=None, max_length=300)
    start_at: datetime
    end_at: datetime
    timezone: str = "UTC"
    all_day: bool = False
    status: Literal["confirmed", "tentative", "cancelled"] = "confirmed"
    recurrence_ref: str | None = Field(default=None, max_length=300)
    origin_url: str | None = None

    @field_validator("description")
    @classmethod
    def _clean_description(cls, value: str) -> str:
        return clean_text(value, limit=20_000)

    @field_validator("origin_url")
    @classmethod
    def _clean_url(cls, value: str | None) -> str | None:
        return safe_http_url(value)


class NormalizedItem(BaseModel):
    """Canonical envelope produced by a connector and persisted before processing."""

    model_config = ConfigDict(extra="ignore")

    event_type: str = Field(min_length=2, max_length=80, pattern=r"^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$")
    dedupe_key: str = Field(min_length=1, max_length=300)
    remote_type: str = Field(min_length=1, max_length=80)
    remote_id: str = Field(min_length=1, max_length=300)
    remote_version: str | None = Field(default=None, max_length=120)
    subject: str = Field(min_length=1, max_length=1000)
    preview: str = ""
    body: str = ""
    actor_name: str | None = Field(default=None, max_length=200)
    occurred_at: datetime
    origin_url: str | None = None
    group_key: str | None = Field(default=None, max_length=200)
    priority: Priority = "normal"
    priority_reasons: list[str] = Field(default_factory=list)
    extra: dict[str, Any] = Field(default_factory=dict)
    task: TaskUpsert | None = None
    calendar: CalendarUpsert | None = None

    @field_validator("preview")
    @classmethod
    def _preview(cls, value: str) -> str:
        return clean_text(value, limit=2_000)

    @field_validator("body")
    @classmethod
    def _body(cls, value: str) -> str:
        return clean_text(value, limit=200_000)

    @field_validator("subject")
    @classmethod
    def _subject(cls, value: str) -> str:
        return clean_text(value, limit=1000) or "Без темы"

    @field_validator("origin_url")
    @classmethod
    def _url(cls, value: str | None) -> str | None:
        return safe_http_url(value)

    @field_validator("priority_reasons")
    @classmethod
    def _reasons(cls, value: list[str]) -> list[str]:
        return [clean_text(reason, limit=240) for reason in value if str(reason).strip()][:8]

    @field_validator("extra")
    @classmethod
    def _extra(cls, value: dict[str, Any]) -> dict[str, Any]:
        # Metadata is auxiliary. Keep it bounded; full untrusted content lives in body.
        import json

        encoded = json.dumps(value, ensure_ascii=False, default=str)
        if len(encoded.encode("utf-8")) > 32_000:
            return {"_truncated": True}
        return value


class RawEnvelope(BaseModel):
    model_config = ConfigDict(extra="ignore")

    idempotency_key: str = Field(min_length=1, max_length=255)
    normalized: NormalizedItem


class ConnectorInfo(BaseModel):
    type: str
    label: str
    description: str
    read_only: bool = True
    supports_poll: bool = True
    supports_webhook: bool = False
    requires_credentials: bool = True
    scopes: list[str] = Field(default_factory=list)
    fields: list[dict[str, Any]] = Field(default_factory=list)


class ConnectionResult(BaseModel):
    config: dict[str, Any]
    credentials: dict[str, Any] = Field(default_factory=dict)
    scopes: list[str] = Field(default_factory=list)


class SyncContext(BaseModel):
    model_config = ConfigDict(arbitrary_types_allowed=True)

    account_id: str
    workspace_id: str
    connector_type: str
    display_name: str
    config: dict[str, Any]
    credentials: dict[str, Any]
    cursor: dict[str, Any]
    now: datetime


class SyncResult(BaseModel):
    items: list[RawEnvelope] = Field(default_factory=list)
    next_cursor: dict[str, Any] = Field(default_factory=dict)
    warnings: list[str] = Field(default_factory=list)
