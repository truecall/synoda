from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

DEV_SECRET = "dev-only-change-this-synoda-secret-key-please"


class Settings(BaseSettings):
    """Runtime configuration. All variables use the SYNODA_ prefix."""

    model_config = SettingsConfigDict(
        env_prefix="SYNODA_",
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=False,
    )

    environment: Literal["development", "test", "production"] = "development"
    version: str = "0.1.0"
    database_url: str = "postgresql+asyncpg://synoda:synoda@localhost:5432/synoda"

    secret_key: str = DEV_SECRET
    encryption_key: str | None = None
    cookie_secure: bool = True
    session_cookie_name: str = "synoda_session"
    session_ttl_hours: int = 24 * 30
    login_max_attempts: int = 5
    login_lock_minutes: int = 15

    public_base_url: str = "http://localhost:8080"

    bootstrap_email: str | None = None
    bootstrap_password: str | None = None
    bootstrap_name: str = "Владелец SYNODA"

    webhook_max_skew_seconds: int = 300
    max_webhook_bytes: int = 256 * 1024

    raw_retention_days: int = 7
    audit_retention_days: int = 90
    notification_retention_days: int = 90

    sync_interval_minutes: int = 5
    scheduler_tick_seconds: int = 15
    worker_poll_seconds: float = 1.0
    worker_max_attempts: int = 5

    # Optional Telegram notification channel (bot token is global, chat id is per user).
    telegram_bot_token: str | None = None
    telegram_api_base: str = "https://api.telegram.org"

    # Weather uses Open-Meteo and never requests device geolocation.
    weather_timeout_seconds: float = 4.0

    # Model gateway. The operator explicitly enables it; workspaces additionally opt in.
    ai_enabled: bool = False
    ai_provider_label: str = "OpenAI-compatible"
    ai_base_url: str | None = None
    ai_api_key: str | None = None
    ai_model: str | None = None
    ai_location: Literal["external", "local"] = "external"
    ai_fallback_label: str = "Резервный OpenAI-compatible"
    ai_fallback_base_url: str | None = None
    ai_fallback_api_key: str | None = None
    ai_fallback_model: str | None = None
    ai_fallback_location: Literal["external", "local"] = "external"
    ai_timeout_seconds: float = 60.0
    ai_max_tool_iterations: int = 4
    ai_daily_token_limit: int = 200_000
    ai_input_cost_per_million: float | None = None
    ai_output_cost_per_million: float | None = None

    log_level: str = "INFO"
    cors_origins: str = ""

    @model_validator(mode="after")
    def _validate_production_secrets(self) -> Settings:
        if self.environment == "production":
            if self.secret_key == DEV_SECRET or len(self.secret_key) < 32:
                raise ValueError("SYNODA_SECRET_KEY must be a unique value of at least 32 characters in production")
            if not self.cookie_secure:
                raise ValueError("SYNODA_COOKIE_SECURE must be true in production")
        return self

    @property
    def ai_primary_configured(self) -> bool:
        return bool(self.ai_enabled and self.ai_base_url and self.ai_model)

    @property
    def ai_fallback_configured(self) -> bool:
        return bool(self.ai_enabled and self.ai_fallback_base_url and self.ai_fallback_model)

    @property
    def ai_any_configured(self) -> bool:
        return self.ai_primary_configured or self.ai_fallback_configured

    @property
    def telegram_configured(self) -> bool:
        return bool(self.telegram_bot_token)

    @property
    def sync_interval_seconds(self) -> int:
        return self.sync_interval_minutes * 60

    @property
    def allowed_origins(self) -> list[str]:
        return [origin.strip() for origin in self.cors_origins.split(",") if origin.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()


def reset_settings_cache() -> None:
    get_settings.cache_clear()
