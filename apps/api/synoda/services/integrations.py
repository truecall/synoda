from __future__ import annotations

import logging
import random
import secrets
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.connectors.registry import get_connector
from synoda.connectors.types import SyncContext
from synoda.connectors.webhook import generate_webhook_secret
from synoda.core.config import get_settings
from synoda.core.crypto import decrypt_json, encrypt_json
from synoda.core.errors import AppError, AppValidationError, ConflictError, IntegrationError, NotFoundError
from synoda.models import SourceAccount, SyncCheckpoint, Workspace, utcnow
from synoda.services.audit import add_audit, publish_change
from synoda.services.ingestion import insert_raw
from synoda.services.jobs import enqueue_job

logger = logging.getLogger(__name__)

_POLL_TYPES = {"imap", "bitrix24", "ics", "demo", "mcp", "telegram"}
_POLLABLE = _POLL_TYPES - {"demo"}


async def create_integration(
    db: AsyncSession,
    workspace: Workspace,
    *,
    connector_type: str,
    display_name: str | None,
    config: dict[str, Any] | None,
    credentials: dict[str, Any] | None,
    actor_id: Any | None = None,
) -> tuple[SourceAccount, str | None]:
    connector = get_connector(connector_type)
    validation = connector.validate_connection(config or {}, credentials or {})
    name = (display_name or "").strip() or connector.info.label
    now = utcnow()
    account = SourceAccount(
        workspace_id=workspace.id,
        connector_type=connector_type,
        display_name=name[:160],
        status="active",
        config=validation.config,
        scopes=validation.scopes,
        next_sync_at=None,
    )
    webhook_secret: str | None = None
    if connector_type == "webhook":
        account.webhook_endpoint_id = secrets.token_urlsafe(24)[:40]
        webhook_secret = generate_webhook_secret()
        account.webhook_secret_encrypted = encrypt_json({"secret": webhook_secret})
    else:
        if validation.credentials:
            account.credentials_encrypted = encrypt_json(validation.credentials)
        if connector_type in _POLL_TYPES:
            account.next_sync_at = now if connector_type in _POLLABLE else None
    db.add(account)
    await db.flush()
    if connector_type in _POLL_TYPES:
        await enqueue_job(db, "sync_account", {"account_id": str(account.id)})
    await add_audit(
        db,
        action="integration.created",
        object_type="integration",
        workspace_id=workspace.id,
        actor_id=actor_id,
        object_id=account.id,
        correlation_id=str(account.id),
        details={"connector_type": connector_type, "display_name": name},
    )
    publish_change(db, workspace.id, "integration", account.id, "created")
    return account, webhook_secret


async def get_integration_for_workspace(
    db: AsyncSession, account_id: Any, allowed_workspace_ids: set[Any]
) -> SourceAccount:
    account = await db.get(SourceAccount, account_id)
    if account is None or account.workspace_id not in allowed_workspace_ids:
        raise NotFoundError("Интеграция")
    return account


def _credentials(account: SourceAccount) -> dict[str, Any]:
    try:
        return decrypt_json(account.credentials_encrypted)
    except ValueError as exc:
        raise AppError(
            409,
            "CREDENTIALS_UNREADABLE",
            "Не удалось расшифровать учётные данные интеграции. Переподключите источник.",
        ) from exc


async def update_integration(
    db: AsyncSession,
    account: SourceAccount,
    *,
    display_name: str | None = None,
    status: str | None = None,
    config: dict[str, Any] | None = None,
    actor_id: Any | None = None,
) -> SourceAccount:
    if status is not None and status not in {"active", "paused"}:
        raise AppValidationError("Допустимые значения status: active или paused.")
    if account.status == "disabled":
        raise ConflictError("INTEGRATION_DISABLED", "Интеграция отключена. Создайте новое подключение.")
    connector = get_connector(account.connector_type)
    now = utcnow()
    changed: list[str] = []
    if display_name is not None and display_name.strip() and display_name.strip() != account.display_name:
        account.display_name = display_name.strip()[:160]
        changed.append("display_name")
    if config is not None:
        if account.connector_type == "webhook":
            validation = connector.validate_connection(config, {})
        else:
            validation = connector.validate_connection({**(account.config or {}), **config}, _credentials(account))
        account.config = validation.config
        changed.append("config")
    if status is not None and status != account.status:
        account.status = status
        changed.append("status")
        if status == "paused":
            account.next_sync_at = None
            account.next_retry_at = None
        else:
            account.last_error_code = None
            account.last_error_message = None
            account.next_retry_at = None
            account.failure_count = 0
            if account.connector_type in _POLL_TYPES:
                account.next_sync_at = now
                await enqueue_job(db, "sync_account", {"account_id": str(account.id)})
    if "config" in changed and account.status == "active" and account.connector_type in _POLL_TYPES:
        account.next_sync_at = now
        await enqueue_job(db, "sync_account", {"account_id": str(account.id)})
    if changed:
        account.updated_at = now
        await add_audit(
            db,
            action="integration.updated",
            object_type="integration",
            workspace_id=account.workspace_id,
            actor_id=actor_id,
            object_id=account.id,
            details={"changed": changed, "status": account.status},
        )
        publish_change(db, account.workspace_id, "integration", account.id, "updated")
    return account


async def reauthorize_integration(
    db: AsyncSession,
    account: SourceAccount,
    *,
    config: dict[str, Any] | None,
    credentials: dict[str, Any],
    actor_id: Any | None = None,
) -> SourceAccount:
    if account.status == "disabled":
        raise ConflictError("INTEGRATION_DISABLED", "Интеграция отключена. Создайте новое подключение.")
    if account.connector_type == "webhook":
        raise AppValidationError("Для webhook используйте ротацию секрета.")
    connector = get_connector(account.connector_type)
    validation = connector.validate_connection({**(account.config or {}), **(config or {})}, credentials)
    now = utcnow()
    account.config = validation.config
    account.scopes = validation.scopes
    account.credentials_encrypted = encrypt_json(validation.credentials) if validation.credentials else None
    account.status = "active"
    account.last_error_code = None
    account.last_error_message = None
    account.next_retry_at = None
    account.failure_count = 0
    if account.connector_type in _POLL_TYPES:
        account.next_sync_at = now
        await enqueue_job(db, "sync_account", {"account_id": str(account.id)})
    account.updated_at = now
    await add_audit(
        db,
        action="integration.reauthorized",
        object_type="integration",
        workspace_id=account.workspace_id,
        actor_id=actor_id,
        object_id=account.id,
    )
    publish_change(db, account.workspace_id, "integration", account.id, "updated")
    return account


async def rotate_webhook_secret(db: AsyncSession, account: SourceAccount, *, actor_id: Any | None = None) -> str:
    if account.connector_type != "webhook":
        raise AppValidationError("Ротация секрета доступна только для webhook-источника.")
    if account.status == "disabled":
        raise ConflictError("INTEGRATION_DISABLED", "Интеграция отключена.")
    secret = generate_webhook_secret()
    account.webhook_secret_encrypted = encrypt_json({"secret": secret})
    if not account.webhook_endpoint_id:
        account.webhook_endpoint_id = secrets.token_urlsafe(24)[:40]
    account.updated_at = utcnow()
    await add_audit(
        db,
        action="integration.webhook_secret_rotated",
        object_type="integration",
        workspace_id=account.workspace_id,
        actor_id=actor_id,
        object_id=account.id,
    )
    publish_change(db, account.workspace_id, "integration", account.id, "updated")
    return secret


async def delete_integration(
    db: AsyncSession, account: SourceAccount, *, delete_local_data: bool, actor_id: Any | None = None
) -> None:
    workspace_id = account.workspace_id
    account_id = account.id
    connector_type = account.connector_type
    if delete_local_data:
        # FK ON DELETE CASCADE removes raw inbox, events, tasks, calendar rows and checkpoints.
        await db.delete(account)
    else:
        account.status = "disabled"
        account.credentials_encrypted = None
        account.webhook_secret_encrypted = None
        account.webhook_endpoint_id = None
        account.next_sync_at = None
        account.next_retry_at = None
        account.updated_at = utcnow()
    await add_audit(
        db,
        action="integration.deleted",
        object_type="integration",
        workspace_id=workspace_id,
        actor_id=actor_id,
        object_id=account_id,
        details={"delete_local_data": delete_local_data, "connector_type": connector_type},
    )
    publish_change(db, workspace_id, "integration", account_id, "deleted")


async def _record_sync_error(
    db: AsyncSession,
    account: SourceAccount,
    checkpoint: SyncCheckpoint | None,
    error: IntegrationError,
    now: datetime,
) -> None:
    account.last_attempt_at = now
    account.failure_count = (account.failure_count or 0) + 1
    account.last_error_code = error.code[:64]
    account.last_error_message = error.message[:1000]
    if checkpoint is not None:
        checkpoint.last_error = f"{error.code}: {error.message}"[:1000]
        checkpoint.updated_at = now
    if error.auth_required:
        account.status = "auth_required"
        account.next_retry_at = None
        account.next_sync_at = None
    elif error.retryable:
        account.status = "degraded"
        base = min(3600.0, 30.0 * (2 ** min(6, max(0, account.failure_count - 1))))
        delay = max(error.retry_after or 0.0, base + random.uniform(0, 3.0))
        account.next_retry_at = now + timedelta(seconds=delay)
        account.next_sync_at = account.next_retry_at
    else:
        account.status = "degraded"
        account.next_retry_at = None
        account.next_sync_at = None
    account.updated_at = now
    await add_audit(
        db,
        action="integration.sync_failed",
        object_type="integration",
        workspace_id=account.workspace_id,
        actor_type="system",
        object_id=account.id,
        outcome="error",
        details={"code": error.code, "auth_required": error.auth_required, "retryable": error.retryable},
    )
    publish_change(db, account.workspace_id, "integration", account.id, "updated")


async def sync_account(db: AsyncSession, account_id: Any) -> dict[str, Any]:
    """Fetch one bounded page, persist raw rows and cursor in one transaction.

    Returns a small summary dictionary. Connector errors are recorded on the integration and do
    not crash the worker; they are retried by the scheduler according to next_sync_at.
    """
    lookup = await db.execute(
        select(SourceAccount).where(SourceAccount.id == account_id).with_for_update(skip_locked=True)
    )
    account = lookup.scalar_one_or_none()
    if account is None:
        return {"skipped": "account_missing_or_locked"}
    if account.status in {"paused", "disabled", "auth_required"}:
        return {"skipped": f"status_{account.status}"}
    connector = get_connector(account.connector_type)
    if account.connector_type == "webhook":
        return {"skipped": "webhook_is_push_only"}
    now = utcnow()
    checkpoint = (
        await db.execute(
            select(SyncCheckpoint).where(
                SyncCheckpoint.source_account_id == account.id, SyncCheckpoint.stream == "default"
            )
        )
    ).scalar_one_or_none()
    if checkpoint is None:
        checkpoint = SyncCheckpoint(source_account_id=account.id, stream="default", cursor={})
        db.add(checkpoint)
        await db.flush()
    account.last_attempt_at = now
    try:
        creds = _credentials(account)
    except AppError:
        await _record_sync_error(
            db,
            account,
            checkpoint,
            IntegrationError(
                "CREDENTIALS_UNREADABLE",
                "Не удалось расшифровать учётные данные. Переподключите источник.",
                auth_required=True,
            ),
            now,
        )
        return {"error": "credentials_unreadable"}
    ctx = SyncContext(
        account_id=str(account.id),
        workspace_id=str(account.workspace_id),
        connector_type=account.connector_type,
        display_name=account.display_name,
        config=dict(account.config or {}),
        credentials=creds,
        cursor=dict(checkpoint.cursor or {}),
        now=now,
    )
    try:
        result = await connector.sync(ctx)
    except IntegrationError as exc:
        await _record_sync_error(db, account, checkpoint, exc, utcnow())
        return {"error": exc.code}
    except Exception:
        logger.exception("Unexpected connector failure for account %s", account.id)
        await _record_sync_error(
            db,
            account,
            checkpoint,
            IntegrationError(
                "CONNECTOR_INTERNAL_ERROR", "Внутренняя ошибка синхронизации. Повторим позже.", retryable=True
            ),
            utcnow(),
        )
        return {"error": "connector_internal_error"}

    accepted = 0
    for envelope in result.items:
        payload = envelope.model_dump(mode="json")
        raw_id = await insert_raw(db, account, idempotency_key=envelope.idempotency_key, payload=payload, enqueue=True)
        if raw_id is not None:
            accepted += 1
    done = utcnow()
    checkpoint.cursor = result.next_cursor
    checkpoint.last_success_at = done
    checkpoint.last_error = None
    checkpoint.updated_at = done
    account.last_success_at = done
    account.last_attempt_at = done
    account.status = "active"
    account.last_error_code = None
    account.last_error_message = None
    account.next_retry_at = None
    account.failure_count = 0
    if account.connector_type in _POLLABLE:
        account.next_sync_at = done + timedelta(seconds=get_settings().sync_interval_seconds)
    else:
        account.next_sync_at = None
    account.updated_at = done
    await add_audit(
        db,
        action="integration.sync_succeeded",
        object_type="integration",
        workspace_id=account.workspace_id,
        actor_type="system",
        object_id=account.id,
        details={"accepted": accepted, "fetched": len(result.items), "warnings": len(result.warnings)},
    )
    publish_change(db, account.workspace_id, "integration", account.id, "updated")
    return {"accepted": accepted, "fetched": len(result.items), "warnings": result.warnings}


async def enqueue_due_syncs(db: AsyncSession, *, now: datetime | None = None) -> int:
    current = now or utcnow()
    result = await db.execute(
        select(SourceAccount)
        .where(
            SourceAccount.status.in_(["active", "degraded"]),
            SourceAccount.connector_type.in_(list(_POLLABLE)),
            SourceAccount.next_sync_at.is_not(None),
            SourceAccount.next_sync_at <= current,
        )
        .with_for_update(skip_locked=True)
        .limit(50)
    )
    accounts = list(result.scalars())
    for account in accounts:
        account.next_sync_at = current + timedelta(seconds=get_settings().sync_interval_seconds)
        await enqueue_job(db, "sync_account", {"account_id": str(account.id)})
    return len(accounts)
