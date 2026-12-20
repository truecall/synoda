from __future__ import annotations

from typing import Any


class AppError(Exception):
    """Domain error rendered in the unified API error envelope."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        *,
        details: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details
        self.headers = headers or {}


class NotFoundError(AppError):
    def __init__(self, entity: str = "Ресурс") -> None:
        super().__init__(404, "NOT_FOUND", f"{entity} не найден(а) или недоступен(а).")


class ForbiddenError(AppError):
    def __init__(self, message: str = "Недостаточно прав для выполнения операции.") -> None:
        super().__init__(403, "FORBIDDEN", message)


class ConflictError(AppError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(409, code, message)


class AuthRequiredError(AppError):
    def __init__(self, code: str = "AUTH_REQUIRED", message: str = "Требуется вход в систему.") -> None:
        super().__init__(401, code, message)


class AppValidationError(AppError):
    def __init__(self, message: str, *, code: str = "VALIDATION_ERROR") -> None:
        super().__init__(422, code, message)


class RetryableJobError(Exception):
    """Worker error that should be retried with backoff."""

    def __init__(self, message: str, *, code: str = "TRANSIENT_ERROR", retry_after: float | None = None) -> None:
        super().__init__(message)
        self.code = code
        self.retry_after = retry_after


class PermanentJobError(Exception):
    """Worker error that must not be retried."""

    def __init__(self, message: str, *, code: str = "PERMANENT_ERROR") -> None:
        super().__init__(message)
        self.code = code


class IntegrationError(Exception):
    """Sanitized connector failure. Never include credentials in the message."""

    def __init__(
        self,
        code: str,
        message: str,
        *,
        retryable: bool = False,
        auth_required: bool = False,
        retry_after: float | None = None,
    ) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable
        self.auth_required = auth_required
        self.retry_after = retry_after
