from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select

from synoda.connectors.types import SyncResult
from synoda.core.crypto import encrypt_json
from synoda.core.database import SessionLocal
from synoda.core.errors import IntegrationError
from synoda.models import AuditLog, SourceAccount, SyncCheckpoint
from synoda.services.integrations import sync_account
from synoda.worker.runner import run_scheduler_tick

pytestmark = pytest.mark.integration


async def _seed_imap(owner: dict) -> SourceAccount:
    async with SessionLocal() as db:
        account = SourceAccount(
            workspace_id=owner["work_id"],
            connector_type="imap",
            display_name="Рабочая почта",
            status="active",
            config={"host": "imap.example.com", "port": 993, "security": "ssl", "username": "u", "mailbox": "INBOX"},
            scopes=["imap:read"],
            credentials_encrypted=encrypt_json({"password": "secret-value-not-in-logs"}),
            next_sync_at=datetime.now(UTC) - timedelta(minutes=1),
        )
        db.add(account)
        await db.commit()
        await db.refresh(account)
        return account


class _FailingConnector:
    def __init__(self, error: IntegrationError) -> None:
        self.error = error

    async def sync(self, ctx):  # type: ignore[no-untyped-def]
        raise self.error


class _SuccessfulConnector:
    async def sync(self, ctx):  # type: ignore[no-untyped-def]
        return SyncResult(items=[], next_cursor={"last_uid": 42})


async def test_transient_error_degrades_and_backs_off_without_stopping_other_accounts(api, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    first = await _seed_imap(api.owner)
    async with SessionLocal() as db:
        second = SourceAccount(
            workspace_id=api.owner["work_id"],
            connector_type="imap",
            display_name="Второй ящик",
            status="active",
            config={},
            scopes=["imap:read"],
            credentials_encrypted=encrypt_json({"password": "x"}),
            next_sync_at=datetime.now(UTC) + timedelta(hours=1),
        )
        db.add(second)
        await db.commit()
        second_id = second.id

    error = IntegrationError(
        "IMAP_NETWORK_ERROR", "Соединение прервано. Повторим позже.", retryable=True, retry_after=10
    )
    monkeypatch.setattr("synoda.services.integrations.get_connector", lambda _type: _FailingConnector(error))
    async with SessionLocal() as db:
        result = await sync_account(db, first.id)
        await db.commit()
        assert result["error"] == "IMAP_NETWORK_ERROR"

    async with SessionLocal() as db:
        account = await db.get(SourceAccount, first.id)
        checkpoint = (
            await db.execute(select(SyncCheckpoint).where(SyncCheckpoint.source_account_id == first.id))
        ).scalar_one()
        other = await db.get(SourceAccount, second_id)
        assert account is not None and other is not None
        assert account.status == "degraded"
        assert account.last_error_code == "IMAP_NETWORK_ERROR"
        assert "secret-value-not-in-logs" not in (account.last_error_message or "")
        assert account.failure_count == 1
        assert account.next_retry_at is not None
        assert account.next_retry_at > datetime.now(UTC)
        assert account.next_sync_at == account.next_retry_at
        assert checkpoint.last_error == "IMAP_NETWORK_ERROR: Соединение прервано. Повторим позже."
        # A failure of one integration does not change the other account.
        assert other.status == "active"
        audits = list(
            (
                await db.execute(
                    select(AuditLog).where(
                        AuditLog.action == "integration.sync_failed", AuditLog.object_id == str(first.id)
                    )
                )
            ).scalars()
        )
        assert audits and "secret-value-not-in-logs" not in str(audits[0].details)


async def test_auth_error_requires_reauth_and_stops_automatic_retry(api, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    account = await _seed_imap(api.owner)
    error = IntegrationError("IMAP_AUTH_FAILED", "IMAP-сервер отклонил вход.", auth_required=True)
    monkeypatch.setattr("synoda.services.integrations.get_connector", lambda _type: _FailingConnector(error))
    async with SessionLocal() as db:
        result = await sync_account(db, account.id)
        await db.commit()
        assert result["error"] == "IMAP_AUTH_FAILED"
    async with SessionLocal() as db:
        updated = await db.get(SourceAccount, account.id)
        assert updated is not None
        assert updated.status == "auth_required"
        assert updated.next_sync_at is None
        assert updated.next_retry_at is None
        assert updated.last_error_code == "IMAP_AUTH_FAILED"
        # A future sync request is skipped while auth_required.
        skipped = await sync_account(db, account.id)
        assert skipped == {"skipped": "status_auth_required"}


async def test_successful_sync_clears_error_and_advances_cursor(api, monkeypatch) -> None:  # type: ignore[no-untyped-def]
    account = await _seed_imap(api.owner)
    async with SessionLocal() as db:
        row = await db.get(SourceAccount, account.id)
        assert row is not None
        row.status = "degraded"
        row.failure_count = 3
        row.last_error_code = "IMAP_NETWORK_ERROR"
        row.last_error_message = "old error"
        await db.commit()
    monkeypatch.setattr("synoda.services.integrations.get_connector", lambda _type: _SuccessfulConnector())
    async with SessionLocal() as db:
        result = await sync_account(db, account.id)
        await db.commit()
        assert result["fetched"] == 0
    async with SessionLocal() as db:
        updated = await db.get(SourceAccount, account.id)
        checkpoint = (
            await db.execute(select(SyncCheckpoint).where(SyncCheckpoint.source_account_id == account.id))
        ).scalar_one()
        assert updated is not None
        assert updated.status == "active"
        assert updated.failure_count == 0
        assert updated.last_error_code is None
        assert updated.last_success_at is not None
        assert updated.next_retry_at is None
        assert updated.next_sync_at is not None
        assert checkpoint.cursor == {"last_uid": 42}
        assert checkpoint.last_success_at is not None


async def test_scheduler_is_leader_elected_and_enqueues_due_syncs_once(api) -> None:  # type: ignore[no-untyped-def]
    account = await _seed_imap(api.owner)
    first = await run_scheduler_tick()
    second = await run_scheduler_tick()
    # Both sequential ticks acquire the transaction advisory lock, but the first re-schedules
    # next_sync_at into the future so the second tick must not enqueue a duplicate job.
    assert first["leader"] is True and second["leader"] is True
    assert first["syncs_enqueued"] == 1
    assert second["syncs_enqueued"] == 0
    async with SessionLocal() as db:
        row = await db.get(SourceAccount, account.id)
        assert row is not None
        assert row.next_sync_at is not None and row.next_sync_at > datetime.now(UTC)
