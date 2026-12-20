from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.api.deps import AuthContext, ensure_workspace_access, get_auth, get_workspace, get_workspace_ids
from synoda.connectors.registry import connector_infos
from synoda.core.config import get_settings
from synoda.core.database import get_db
from synoda.core.errors import AppValidationError, ConflictError
from synoda.models import SourceAccount, Workspace, utcnow
from synoda.schemas import IntegrationCreate, IntegrationReauthorize, IntegrationUpdate
from synoda.services.audit import add_audit, publish_change
from synoda.services.integrations import (
    create_integration,
    delete_integration,
    get_integration_for_workspace,
    reauthorize_integration,
    rotate_webhook_secret,
    update_integration,
)
from synoda.services.jobs import enqueue_job
from synoda.services.presenters import account_out

router = APIRouter(prefix="/integrations", tags=["integrations"])


@router.get("/connectors")
async def list_connectors(auth: AuthContext = Depends(get_auth)) -> dict:
    return {"items": [info.model_dump() for info in connector_infos()]}


@router.get("")
async def list_integrations(
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    cfg = get_settings()
    rows = list(
        (
            await db.execute(
                select(SourceAccount)
                .where(SourceAccount.workspace_id == workspace.id)
                .order_by(SourceAccount.created_at.asc())
            )
        ).scalars()
    )
    return {"items": [account_out(account, webhook_base_url=cfg.public_base_url) for account in rows]}


@router.post("", status_code=201)
async def add_integration(
    body: IntegrationCreate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await ensure_workspace_access(db, auth.user, body.workspace_id)
    account, webhook_secret = await create_integration(
        db,
        workspace,
        connector_type=body.connector_type,
        display_name=body.display_name,
        config=body.config,
        credentials=body.credentials,
        actor_id=auth.user.id,
    )
    await db.commit()
    out = account_out(account, webhook_base_url=get_settings().public_base_url)
    return {"integration": out, "webhook_secret": webhook_secret}


@router.patch("/{account_id}")
async def patch_integration(
    account_id: uuid.UUID,
    body: IntegrationUpdate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
    workspace_ids: set[uuid.UUID] = Depends(get_workspace_ids),
) -> dict:
    account = await get_integration_for_workspace(db, account_id, workspace_ids)
    await update_integration(
        db,
        account,
        display_name=body.display_name,
        status=body.status,
        config=body.config,
        actor_id=auth.user.id,
    )
    await db.commit()
    return {"integration": account_out(account, webhook_base_url=get_settings().public_base_url)}


@router.post("/{account_id}/sync")
async def request_sync(
    account_id: uuid.UUID,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
    workspace_ids: set[uuid.UUID] = Depends(get_workspace_ids),
) -> dict:
    account = await get_integration_for_workspace(db, account_id, workspace_ids)
    if account.status == "disabled":
        raise ConflictError("INTEGRATION_DISABLED", "Интеграция отключена.")
    if account.status == "paused":
        raise ConflictError("INTEGRATION_PAUSED", "Сначала возобновите интеграцию.")
    if account.status == "auth_required":
        raise ConflictError("INTEGRATION_AUTH_REQUIRED", "Сначала обновите учётные данные интеграции.")
    if account.connector_type == "webhook":
        raise AppValidationError("Webhook-источник работает по push и не поддерживает ручную синхронизацию.")
    if account.status == "degraded" and account.next_retry_at and account.next_retry_at > utcnow():
        # Manual sync is still allowed, but reset backoff for the explicit retry.
        pass
    account.next_sync_at = utcnow()
    account.next_retry_at = None
    await enqueue_job(db, "sync_account", {"account_id": str(account.id)})
    await add_audit(
        db,
        action="integration.sync_requested",
        object_type="integration",
        workspace_id=account.workspace_id,
        actor_id=auth.user.id,
        object_id=account.id,
    )
    publish_change(db, account.workspace_id, "integration", account.id, "updated")
    await db.commit()
    return {"accepted": True, "integration": account_out(account, webhook_base_url=get_settings().public_base_url)}


@router.post("/{account_id}/reauthorize")
async def reauthorize(
    account_id: uuid.UUID,
    body: IntegrationReauthorize,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
    workspace_ids: set[uuid.UUID] = Depends(get_workspace_ids),
) -> dict:
    account = await get_integration_for_workspace(db, account_id, workspace_ids)
    await reauthorize_integration(db, account, config=body.config, credentials=body.credentials, actor_id=auth.user.id)
    await db.commit()
    return {"integration": account_out(account, webhook_base_url=get_settings().public_base_url)}


@router.post("/{account_id}/rotate-webhook-secret")
async def rotate_secret(
    account_id: uuid.UUID,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
    workspace_ids: set[uuid.UUID] = Depends(get_workspace_ids),
) -> dict:
    account = await get_integration_for_workspace(db, account_id, workspace_ids)
    secret = await rotate_webhook_secret(db, account, actor_id=auth.user.id)
    await db.commit()
    return {
        "webhook_secret": secret,
        "integration": account_out(account, webhook_base_url=get_settings().public_base_url),
    }


@router.delete("/{account_id}")
async def remove_integration(
    account_id: uuid.UUID,
    delete_local_data: bool = Query(default=False),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
    workspace_ids: set[uuid.UUID] = Depends(get_workspace_ids),
) -> dict:
    account = await get_integration_for_workspace(db, account_id, workspace_ids)
    await delete_integration(db, account, delete_local_data=delete_local_data, actor_id=auth.user.id)
    await db.commit()
    return {"ok": True}
