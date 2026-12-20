from __future__ import annotations

import hashlib
import json
import uuid
from datetime import timedelta
from typing import Any

from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.api.deps import AuthContext
from synoda.core.crypto import decrypt_json
from synoda.core.errors import AppValidationError, ConflictError, NotFoundError
from synoda.models import ActionRequest, SourceAccount, ToolExecution, User, Workspace, utcnow
from synoda.schemas import ActionSendArgs
from synoda.services.audit import add_audit, publish_change
from synoda.services.mailer import EmailSendError, send_email_smtp

RISK_BY_TOOL: dict[str, str] = {"email.send": "R2"}


def _canonical_hash(args: dict[str, Any]) -> str:
    encoded = json.dumps(args, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _validate_email_args(args: dict[str, Any]) -> dict[str, Any]:
    try:
        parsed = ActionSendArgs.model_validate(args)
    except ValidationError as exc:
        locations = ", ".join(".".join(str(p) for p in e.get("loc", ())) for e in exc.errors()[:4])
        raise AppValidationError(f"Некорректные параметры письма: {locations}.") from exc
    return {
        "account_id": str(parsed.account_id),
        "to": [str(address) for address in parsed.to],
        "subject": parsed.subject,
        "body": parsed.body,
    }


async def create_email_action(
    db: AsyncSession,
    workspace: Workspace,
    args: dict[str, Any],
    *,
    run_id: uuid.UUID | None = None,
    actor_id: uuid.UUID | None = None,
    title: str | None = None,
    summary: str | None = None,
) -> ActionRequest:
    canonical = _validate_email_args(args)
    account = await db.get(SourceAccount, uuid.UUID(canonical["account_id"]))
    if account is None or account.workspace_id != workspace.id:
        raise AppValidationError("Почтовый аккаунт не найден в этом рабочем пространстве.")
    if account.connector_type != "imap" or "smtp:send" not in (account.scopes or []):
        raise AppValidationError("Для отправки письма подключите SMTP в настройках почтового аккаунта.")
    if account.status in {"disabled", "paused", "auth_required"}:
        raise ConflictError("EMAIL_ACCOUNT_UNAVAILABLE", "Почтовый аккаунт недоступен. Проверьте интеграцию.")
    digest = _canonical_hash(canonical)
    if run_id is not None:
        existing = (
            await db.execute(
                select(ActionRequest).where(
                    ActionRequest.workspace_id == workspace.id,
                    ActionRequest.run_id == run_id,
                    ActionRequest.args_hash == digest,
                    ActionRequest.approval_state == "awaiting_approval",
                )
            )
        ).scalar_one_or_none()
        if existing is not None:
            return existing
    now = utcnow()
    action = ActionRequest(
        workspace_id=workspace.id,
        run_id=run_id,
        tool_id="email.send",
        title=(title or f"Отправить письмо: {canonical['subject']}")[:240],
        summary=(
            summary or f"Получатели: {', '.join(canonical['to'])}. Требуется явное подтверждение перед отправкой."
        )[:2000],
        target=", ".join(canonical["to"])[:300],
        canonical_args=canonical,
        args_hash=digest,
        risk=RISK_BY_TOOL["email.send"],
        approval_state="awaiting_approval",
        expires_at=now + timedelta(hours=24),
    )
    db.add(action)
    await db.flush()
    await add_audit(
        db,
        action="action.proposed",
        object_type="action_request",
        workspace_id=workspace.id,
        actor_type="agent" if run_id else "user",
        actor_id=actor_id,
        object_id=action.id,
        details={"tool_id": action.tool_id, "risk": action.risk},
    )
    publish_change(db, workspace.id, "action", action.id, "created")
    return action


async def get_action_for_auth(db: AsyncSession, auth: AuthContext, action_id: uuid.UUID) -> ActionRequest:
    action = await db.get(ActionRequest, action_id)
    if action is None:
        raise NotFoundError("Заявка на действие")
    from synoda.api.deps import ensure_workspace_access

    await ensure_workspace_access(db, auth.user, action.workspace_id)
    return action


async def reject_action(
    db: AsyncSession, action_id: uuid.UUID, user: User, *, reason: str | None = None
) -> ActionRequest:
    action = (
        await db.execute(select(ActionRequest).where(ActionRequest.id == action_id).with_for_update())
    ).scalar_one_or_none()
    if action is None:
        raise NotFoundError("Заявка на действие")
    if action.approval_state != "awaiting_approval":
        raise ConflictError("ACTION_NOT_PENDING", "Заявка уже обработана. Повторный отказ невозможен.")
    action.approval_state = "rejected"
    action.decided_at = utcnow()
    action.decided_by = user.id
    await add_audit(
        db,
        action="action.rejected",
        object_type="action_request",
        workspace_id=action.workspace_id,
        actor_type="user",
        actor_id=user.id,
        object_id=action.id,
        details={"reason": (reason or "")[:500]},
    )
    publish_change(db, action.workspace_id, "action", action.id, "updated")
    await db.commit()
    return action


async def approve_and_execute(db: AsyncSession, action_id: uuid.UUID, user: User) -> ActionRequest:
    """Claim an approval durably, execute once, and record uncertain outcomes without blind retry."""
    action = (
        await db.execute(select(ActionRequest).where(ActionRequest.id == action_id).with_for_update())
    ).scalar_one_or_none()
    if action is None:
        raise NotFoundError("Заявка на действие")
    if action.approval_state != "awaiting_approval":
        raise ConflictError(
            "ACTION_NOT_PENDING",
            "Заявка уже обработана или выполняется. Повторное подтверждение не запускает действие заново.",
        )
    now = utcnow()
    if action.expires_at <= now:
        raise ConflictError("ACTION_EXPIRED", "Срок действия заявки истёк. Создайте новое действие.")
    if action.tool_id not in RISK_BY_TOOL or action.risk != RISK_BY_TOOL[action.tool_id]:
        raise ConflictError("ACTION_FORBIDDEN", "Этот инструмент не разрешён к исполнению.")
    if action.risk == "R3":
        raise ConflictError("ACTION_FORBIDDEN", "Операции R3 запрещены политикой SYNODA.")
    if _canonical_hash(action.canonical_args) != action.args_hash:
        raise ConflictError("ACTION_INTEGRITY_ERROR", "Аргументы действия изменены после создания заявки.")
    canonical = _validate_email_args(action.canonical_args)
    account = await db.get(SourceAccount, uuid.UUID(canonical["account_id"]))
    if account is None or account.workspace_id != action.workspace_id:
        raise ConflictError("ACTION_TARGET_MISSING", "Целевой аккаунт больше не существует в этом пространстве.")
    if account.status not in {"active", "degraded"} or "smtp:send" not in (account.scopes or []):
        raise ConflictError("ACTION_TARGET_UNAVAILABLE", "Почтовый аккаунт недоступен или не имеет права отправки.")
    config = dict(account.config or {})
    try:
        credentials = decrypt_json(account.credentials_encrypted)
    except ValueError as exc:
        raise ConflictError("ACTION_CREDENTIALS_UNREADABLE", "Не удалось расшифровать учётные данные почты.") from exc

    # First durable claim. A crash from here on leaves 'executing', never a silently re-sendable pending action.
    action.approval_state = "executing"
    action.decided_at = now
    action.decided_by = user.id
    action.updated_at = now
    execution = ToolExecution(
        action_id=action.id,
        execution_key=f"action:{action.id}:v1",
        state="executing",
        started_at=now,
        sanitized_result={},
    )
    db.add(execution)
    await add_audit(
        db,
        action="action.approved",
        object_type="action_request",
        workspace_id=action.workspace_id,
        actor_type="user",
        actor_id=user.id,
        object_id=action.id,
        details={"tool_id": action.tool_id, "risk": action.risk, "args_hash": action.args_hash},
    )
    await db.commit()
    action_id_value = action.id
    workspace_id_value = action.workspace_id
    to = list(canonical["to"])
    subject = str(canonical["subject"])
    body = str(canonical["body"])

    try:
        external_ref = send_email_smtp(config=config, credentials=credentials, to=to, subject=subject, body=body)
        final_state = "succeeded"
        error_text: str | None = None
        sanitized = {"recipients": len(to), "message_id": external_ref}
    except EmailSendError as exc:
        external_ref = None
        final_state = "unknown" if exc.uncertain else "failed"
        error_text = f"{exc.code}: {exc.message}"
        sanitized = {"recipients": len(to), "error_code": exc.code}
    except Exception:
        # Unknown SDK/runtime failures after approval are conservatively treated as ambiguous.
        external_ref = None
        final_state = "unknown"
        error_text = "INTERNAL_EXECUTION_ERROR: Статус отправки неизвестен. Проверьте «Отправленные»."
        sanitized = {"recipients": len(to), "error_code": "INTERNAL_EXECUTION_ERROR"}

    finished = utcnow()
    action = (
        await db.execute(select(ActionRequest).where(ActionRequest.id == action_id_value).with_for_update())
    ).scalar_one()
    execution = (
        (
            await db.execute(
                select(ToolExecution)
                .where(ToolExecution.action_id == action_id_value)
                .order_by(ToolExecution.started_at.desc())
            )
        )
        .scalars()
        .first()
    )
    action.approval_state = final_state
    action.updated_at = finished
    if execution is not None:
        execution.state = final_state
        execution.completed_at = finished
        execution.external_ref = external_ref
        execution.sanitized_result = sanitized
        execution.error = error_text
    await add_audit(
        db,
        action=f"action.{final_state}",
        object_type="action_request",
        workspace_id=workspace_id_value,
        actor_type="system",
        actor_id=user.id,
        object_id=action_id_value,
        outcome="ok" if final_state == "succeeded" else "error",
        details={"state": final_state, "error_code": sanitized.get("error_code")},
    )
    publish_change(db, workspace_id_value, "action", action_id_value, "updated")
    await db.commit()
    return action


async def reconcile_action(
    db: AsyncSession, action_id: uuid.UUID, user: User, *, outcome: str, note: str | None = None
) -> ActionRequest:
    action = (
        await db.execute(select(ActionRequest).where(ActionRequest.id == action_id).with_for_update())
    ).scalar_one_or_none()
    if action is None:
        raise NotFoundError("Заявка на действие")
    if action.approval_state not in {"unknown", "executing"}:
        raise ConflictError(
            "ACTION_NOT_RECONCILABLE", "Сверка доступна только для действий в состоянии unknown/executing."
        )
    if outcome not in {"sent", "not_sent"}:
        raise AppValidationError("outcome должен быть sent или not_sent.")
    final_state = "succeeded" if outcome == "sent" else "failed"
    action.approval_state = final_state
    action.updated_at = utcnow()
    execution = (
        (
            await db.execute(
                select(ToolExecution)
                .where(ToolExecution.action_id == action.id)
                .order_by(ToolExecution.started_at.desc())
            )
        )
        .scalars()
        .first()
    )
    if execution is not None:
        execution.state = final_state
        execution.completed_at = utcnow()
        execution.sanitized_result = {**(execution.sanitized_result or {}), "reconciled_by_user": outcome}
        if outcome == "sent":
            execution.error = None
        else:
            execution.error = "RECONCILED_NOT_SENT: Пользователь подтвердил, что письмо не отправлено."
    await add_audit(
        db,
        action="action.reconciled",
        object_type="action_request",
        workspace_id=action.workspace_id,
        actor_type="user",
        actor_id=user.id,
        object_id=action.id,
        details={"outcome": outcome, "note": (note or "")[:500]},
    )
    publish_change(db, action.workspace_id, "action", action.id, "updated")
    await db.commit()
    return action


async def expire_actions(db: AsyncSession, now: Any | None = None) -> int:
    current = now or utcnow()
    rows = list(
        (
            await db.execute(
                select(ActionRequest)
                .where(ActionRequest.approval_state == "awaiting_approval", ActionRequest.expires_at <= current)
                .with_for_update(skip_locked=True)
            )
        ).scalars()
    )
    for action in rows:
        action.approval_state = "expired"
        action.updated_at = current
        publish_change(db, action.workspace_id, "action", action.id, "updated")
    return len(rows)
