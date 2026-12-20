from __future__ import annotations

import hashlib
import json

from fastapi import APIRouter, Depends, Request, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.connectors.webhook import verify_webhook_signature
from synoda.core.config import get_settings
from synoda.core.crypto import decrypt_json
from synoda.core.database import get_db
from synoda.core.errors import AppError, AppValidationError, NotFoundError
from synoda.models import SourceAccount
from synoda.services.ingestion import insert_raw

router = APIRouter(prefix="/webhooks", tags=["webhooks"])


@router.post("/{connector_type}/{endpoint_id}", status_code=status.HTTP_202_ACCEPTED)
async def receive_webhook(
    connector_type: str,
    endpoint_id: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> dict:
    cfg = get_settings()
    account = (
        await db.execute(
            select(SourceAccount).where(
                SourceAccount.webhook_endpoint_id == endpoint_id,
                SourceAccount.connector_type == connector_type,
                SourceAccount.connector_type == "webhook",
            )
        )
    ).scalar_one_or_none()
    if account is None:
        raise NotFoundError("Webhook-источник")
    if account.status == "disabled":
        raise AppError(404, "WEBHOOK_NOT_FOUND", "Webhook-источник не найден или отключён.")
    if account.status != "active":
        raise AppError(409, "WEBHOOK_PAUSED", "Webhook-источник приостановлен.")
    content_length = request.headers.get("content-length")
    if content_length and content_length.isdigit() and int(content_length) > cfg.max_webhook_bytes:
        raise AppError(413, "PAYLOAD_TOO_LARGE", "Тело webhook превышает допустимый размер.")
    body = await request.body()
    if len(body) > cfg.max_webhook_bytes:
        raise AppError(413, "PAYLOAD_TOO_LARGE", "Тело webhook превышает допустимый размер.")
    try:
        secret_data = decrypt_json(account.webhook_secret_encrypted)
    except ValueError as exc:
        raise AppError(503, "WEBHOOK_NOT_CONFIGURED", "Webhook-источник не настроен.") from exc
    secret = secret_data.get("secret")
    if not isinstance(secret, str) or not secret:
        raise AppError(503, "WEBHOOK_NOT_CONFIGURED", "Webhook-источник не настроен.")
    verify_webhook_signature(
        secret=secret,
        timestamp_header=request.headers.get("x-synoda-timestamp"),
        signature_header=request.headers.get("x-synoda-signature"),
        body=body,
    )
    try:
        payload = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise AppValidationError("Тело webhook должно быть корректным JSON.", code="INVALID_JSON") from exc
    if not isinstance(payload, dict):
        raise AppValidationError("Тело webhook должно быть JSON-объектом.")
    delivery = (request.headers.get("x-synoda-delivery") or "").strip()[:200]
    if not delivery:
        delivery = str(payload.get("event_id") or payload.get("id") or "").strip()[:200]
    if not delivery:
        delivery = hashlib.sha256(body).hexdigest()[:48]
    raw_id = await insert_raw(db, account, idempotency_key="wh:" + delivery, payload=payload, enqueue=True)
    await db.commit()
    return {"accepted": True, "duplicate": raw_id is None}
