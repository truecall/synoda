from __future__ import annotations

import uuid
from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator


class LoginRequest(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=256)


class ChangePasswordRequest(BaseModel):
    old_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=12, max_length=256)


class WorkspaceCreate(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    kind: Literal["personal", "work"] = "work"
    description: str | None = Field(default=None, max_length=500)
    allow_external_ai: bool = False

    @field_validator("name")
    @classmethod
    def _name(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Название не может быть пустым")
        return cleaned


class WorkspaceUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=500)
    allow_external_ai: bool | None = None


class EventReadRequest(BaseModel):
    read: bool = True


class EventSnoozeRequest(BaseModel):
    until: datetime


class EventArchiveRequest(BaseModel):
    archived: bool = True


class EventImportantRequest(BaseModel):
    important: bool = True


class TaskCreate(BaseModel):
    workspace_id: uuid.UUID
    title: str = Field(min_length=1, max_length=1000)
    description: str = Field(default="", max_length=20_000)
    due_at: datetime | None = None
    priority: Literal["critical", "high", "normal", "low"] = "normal"


class TaskUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=1000)
    description: str | None = Field(default=None, max_length=20_000)
    status: Literal["todo", "in_progress", "done"] | None = None
    due_at: datetime | None = None
    priority: Literal["critical", "high", "normal", "low"] | None = None


class IntegrationCreate(BaseModel):
    workspace_id: uuid.UUID
    connector_type: str = Field(min_length=2, max_length=32)
    display_name: str | None = Field(default=None, max_length=160)
    config: dict[str, Any] = Field(default_factory=dict)
    credentials: dict[str, Any] = Field(default_factory=dict)


class IntegrationUpdate(BaseModel):
    display_name: str | None = Field(default=None, max_length=160)
    status: Literal["active", "paused"] | None = None
    config: dict[str, Any] | None = None


class IntegrationReauthorize(BaseModel):
    config: dict[str, Any] | None = None
    credentials: dict[str, Any] = Field(default_factory=dict)


class AgentThreadCreate(BaseModel):
    workspace_id: uuid.UUID
    title: str | None = Field(default=None, max_length=200)


class AgentMessageCreate(BaseModel):
    content: str = Field(min_length=1, max_length=8000)

    @field_validator("content")
    @classmethod
    def _strip(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Сообщение не может быть пустым")
        return cleaned


class MemoryCreate(BaseModel):
    workspace_id: uuid.UUID
    type: Literal["preference", "fact", "procedure", "episodic", "prospective"] = "fact"
    key: str = Field(min_length=1, max_length=200)
    content: str = Field(min_length=1, max_length=8000)
    confidence: float = Field(default=1.0, ge=0.0, le=1.0)
    source_refs: list[str] = Field(default_factory=list, max_length=20)


class MemoryUpdate(BaseModel):
    key: str | None = Field(default=None, min_length=1, max_length=200)
    content: str | None = Field(default=None, min_length=1, max_length=8000)
    status: Literal["proposed", "confirmed", "disputed", "retired"] | None = None
    include_in_ai: bool | None = None
    confidence: float | None = Field(default=None, ge=0.0, le=1.0)
    source_refs: list[str] | None = Field(default=None, max_length=20)


class ObservationCreate(BaseModel):
    workspace_id: uuid.UUID
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=2000)
    keywords: list[str] = Field(default_factory=list, max_length=30)
    event_types: list[str] = Field(default_factory=list, max_length=30)
    sources: list[str] = Field(default_factory=list, max_length=10)
    match: Literal["any", "all"] = "any"
    expires_at: datetime | None = None
    cooldown_minutes: int = Field(default=30, ge=0, le=10080)
    notify: bool = True

    @field_validator("keywords", "event_types", "sources")
    @classmethod
    def _clean_list(cls, values: list[str]) -> list[str]:
        cleaned: list[str] = []
        for value in values:
            item = value.strip()
            if item and item not in cleaned:
                cleaned.append(item[:120])
        return cleaned

    @field_validator("event_types")
    @classmethod
    def _check_types(cls, values: list[str]) -> list[str]:
        for value in values:
            if not value.replace("_", "").replace(".", "").isalnum():
                raise ValueError("Некорректный тип события")
        return values


class ObservationUpdate(BaseModel):
    title: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    keywords: list[str] | None = Field(default=None, max_length=30)
    event_types: list[str] | None = Field(default=None, max_length=30)
    sources: list[str] | None = Field(default=None, max_length=10)
    match: Literal["any", "all"] | None = None
    status: Literal["active", "paused"] | None = None
    expires_at: datetime | None = None
    cooldown_minutes: int | None = Field(default=None, ge=0, le=10080)
    notify: bool | None = None


class ActionCreate(BaseModel):
    workspace_id: uuid.UUID
    tool_id: Literal["email.send"] = "email.send"
    args: dict[str, Any]


class ActionReject(BaseModel):
    reason: str | None = Field(default=None, max_length=1000)


class ActionReconcile(BaseModel):
    outcome: Literal["sent", "not_sent"]
    note: str | None = Field(default=None, max_length=1000)


class SettingsUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display_name: str | None = Field(default=None, min_length=1, max_length=200)
    timezone: str | None = Field(default=None, max_length=64)
    locale: Literal["ru", "en"] | None = None
    theme: Literal["system", "light", "dark"] | None = None
    quiet_hours_enabled: bool | None = None
    quiet_hours_start: str | None = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    quiet_hours_end: str | None = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    critical_bypass_quiet_hours: bool | None = None
    morning_briefing_enabled: bool | None = None
    morning_briefing_time: str | None = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    evening_briefing_enabled: bool | None = None
    evening_briefing_time: str | None = Field(default=None, pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    weather_enabled: bool | None = None
    weather_city: str | None = Field(default=None, max_length=120)
    weather_latitude: float | None = Field(default=None, ge=-90, le=90)
    weather_longitude: float | None = Field(default=None, ge=-180, le=180)
    telegram_chat_id: str | None = Field(default=None, max_length=64, pattern=r"^[-0-9]*$")
    telegram_notifications_enabled: bool | None = None
    daily_notification_limit: int | None = Field(default=None, ge=1, le=200)
    ai_background_analysis: bool | None = None
    retention_days: int | None = Field(default=None, ge=7, le=3650)

    @field_validator("timezone")
    @classmethod
    def _timezone(cls, value: str | None) -> str | None:
        if value is None:
            return value
        from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError) as exc:
            raise ValueError("Неизвестный часовой пояс IANA") from exc
        return value


class PushSubscriptionCreate(BaseModel):
    endpoint: str = Field(min_length=8, max_length=2000)
    keys: dict[str, str]


class ActionSendArgs(BaseModel):
    """Canonical arguments for the controlled email.send (R2) action."""

    model_config = ConfigDict(extra="forbid")

    account_id: uuid.UUID
    to: list[EmailStr] = Field(min_length=1, max_length=10)
    subject: str = Field(min_length=1, max_length=200)
    body: str = Field(min_length=1, max_length=50_000)

    @field_validator("subject")
    @classmethod
    def _subject_no_newlines(cls, value: str) -> str:
        if "\r" in value or "\n" in value:
            raise ValueError("Тема письма не должна содержать переводы строк")
        return value


def _validate_provider_url(value: str) -> str:
    from urllib.parse import urlparse

    url = value.strip().rstrip("/")
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("Укажите корректный http(s) URL API")
    if any(ch.isspace() or ord(ch) < 32 for ch in url) or len(url) > 2000:
        raise ValueError("URL содержит недопустимые символы")
    return url


class AIProviderCreate(BaseModel):
    """User-managed model connection. Secrets are sent once and stored encrypted."""

    template_id: str = Field(default="custom_openai", max_length=60)
    name: str | None = Field(default=None, max_length=120)
    protocol: Literal["openai_compatible", "anthropic"] | None = None
    base_url: str = Field(min_length=1, max_length=2000)
    model: str = Field(min_length=1, max_length=200)
    api_key: str | None = Field(default=None, max_length=12000)
    location: Literal["external", "local"] | None = None
    input_cost_per_million: float | None = Field(default=None, ge=0, le=100_000)
    output_cost_per_million: float | None = Field(default=None, ge=0, le=100_000)
    currency: str = Field(default="USD", max_length=8)
    activate: Literal["primary", "fallback", "none"] = "none"

    @field_validator("base_url")
    @classmethod
    def _url(cls, value: str) -> str:
        return _validate_provider_url(value)

    @field_validator("model", "name")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        if value is None:
            return value
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Значение не может быть пустым")
        return cleaned

    @field_validator("api_key")
    @classmethod
    def _key(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("currency")
    @classmethod
    def _currency(cls, value: str) -> str:
        cleaned = value.strip().upper()
        if not cleaned or len(cleaned) > 8 or not cleaned.isalpha():
            raise ValueError("Валюта должна быть кодом из букв, например USD")
        return cleaned


class AIProviderUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    protocol: Literal["openai_compatible", "anthropic"] | None = None
    base_url: str | None = Field(default=None, min_length=1, max_length=2000)
    model: str | None = Field(default=None, min_length=1, max_length=200)
    api_key: str | None = Field(default=None, max_length=12000)
    clear_api_key: bool = False
    location: Literal["external", "local"] | None = None
    input_cost_per_million: float | None = Field(default=None, ge=0, le=100_000)
    output_cost_per_million: float | None = Field(default=None, ge=0, le=100_000)
    currency: str | None = Field(default=None, max_length=8)

    @field_validator("base_url")
    @classmethod
    def _url(cls, value: str | None) -> str | None:
        return _validate_provider_url(value) if value is not None else None

    @field_validator("model", "name")
    @classmethod
    def _strip(cls, value: str | None) -> str | None:
        if value is None:
            return value
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Значение не может быть пустым")
        return cleaned

    @field_validator("api_key")
    @classmethod
    def _key(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("currency")
    @classmethod
    def _currency(cls, value: str | None) -> str | None:
        if value is None:
            return value
        cleaned = value.strip().upper()
        if not cleaned or len(cleaned) > 8 or not cleaned.isalpha():
            raise ValueError("Валюта должна быть кодом из букв, например USD")
        return cleaned


class AIRoutesUpdate(BaseModel):
    primary_provider_id: uuid.UUID | None = None
    fallback_provider_id: uuid.UUID | None = None
