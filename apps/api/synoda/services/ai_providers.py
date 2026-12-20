from __future__ import annotations

import asyncio
import logging
import time
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.agent.model_gateway import ModelError, ModelGateway, ModelRoute
from synoda.agent.provider_templates import (
    AI_PROVIDER_TEMPLATES,
    PROTOCOL_LABELS,
    template_by_id,
)
from synoda.core.config import get_settings
from synoda.core.crypto import encrypt_json
from synoda.core.errors import AppValidationError, NotFoundError
from synoda.models import AIProvider, utcnow
from synoda.schemas import AIProviderCreate, AIProviderUpdate
from synoda.services.audit import add_audit, publish_global_change

logger = logging.getLogger(__name__)


def provider_out(provider: AIProvider) -> dict[str, Any]:
    template = template_by_id(provider.template_id) or {}
    return {
        "id": str(provider.id),
        "name": provider.name,
        "template_id": provider.template_id,
        "template_label": template.get("label") or provider.template_id,
        "protocol": provider.protocol,
        "protocol_label": PROTOCOL_LABELS.get(provider.protocol, provider.protocol),
        "base_url": provider.base_url,
        "model": provider.model,
        "location": provider.location,
        "is_local": provider.location == "local",
        "has_api_key": bool(provider.api_key_encrypted),
        "is_primary": provider.is_primary,
        "is_fallback": provider.is_fallback,
        "input_cost_per_million": provider.input_cost_per_million,
        "output_cost_per_million": provider.output_cost_per_million,
        "currency": provider.currency,
        "last_check_at": provider.last_check_at,
        "last_check_ok": provider.last_check_ok,
        "last_check_error": provider.last_check_error,
        "last_check_latency_ms": provider.last_check_latency_ms,
        "created_at": provider.created_at,
        "updated_at": provider.updated_at,
    }


def templates_out() -> list[dict[str, Any]]:
    return [dict(item) for item in AI_PROVIDER_TEMPLATES]


def _resolve_create_fields(payload: AIProviderCreate) -> dict[str, Any]:
    template = template_by_id(payload.template_id)
    if template is None:
        raise AppValidationError("Неизвестный шаблон провайдера модели.")
    protocol = payload.protocol or template.get("protocol") or "openai_compatible"
    if protocol not in PROTOCOL_LABELS:
        raise AppValidationError("Неподдерживаемый протокол провайдера модели.")
    location = payload.location or ("local" if template.get("is_local") else "external")
    api_key = payload.api_key
    if template.get("api_key_required") and not api_key:
        raise AppValidationError(f"Для шаблона «{template.get('label')}» укажите API-ключ.")
    name = (payload.name or template.get("label") or payload.model).strip()[:120]
    return {
        "name": name,
        "protocol": protocol,
        "location": location,
        "api_key": api_key,
    }


async def create_provider(
    db: AsyncSession, payload: AIProviderCreate, *, actor_id: uuid.UUID | None = None
) -> AIProvider:
    fields = _resolve_create_fields(payload)
    provider = AIProvider(
        name=fields["name"],
        template_id=payload.template_id,
        protocol=fields["protocol"],
        base_url=payload.base_url,
        model=payload.model,
        api_key_encrypted=encrypt_json({"api_key": fields["api_key"]}) if fields["api_key"] else None,
        location=fields["location"],
        input_cost_per_million=payload.input_cost_per_million,
        output_cost_per_million=payload.output_cost_per_million,
        currency=payload.currency,
        is_primary=False,
        is_fallback=False,
    )
    db.add(provider)
    await db.flush()
    has_active = bool(
        (
            await db.execute(
                select(AIProvider.id).where((AIProvider.is_primary.is_(True)) | (AIProvider.is_fallback.is_(True)))
            )
        ).first()
    )
    if payload.activate == "primary":
        provider.is_primary = True
    elif payload.activate == "fallback":
        provider.is_fallback = True
    elif not has_active:
        provider.is_primary = True
    await add_audit(
        db,
        action="ai.provider_created",
        object_type="ai_provider",
        actor_type="user",
        actor_id=actor_id,
        object_id=provider.id,
        details={
            "template_id": provider.template_id,
            "protocol": provider.protocol,
            "model": provider.model,
            "location": provider.location,
            "role": "primary" if provider.is_primary else ("fallback" if provider.is_fallback else "saved"),
        },
    )
    await publish_global_change(db, "ai_settings", provider.id, "created")
    return provider


async def get_provider(db: AsyncSession, provider_id: uuid.UUID) -> AIProvider:
    provider = await db.get(AIProvider, provider_id)
    if provider is None:
        raise NotFoundError("Провайдер модели")
    return provider


async def update_provider(
    db: AsyncSession,
    provider: AIProvider,
    payload: AIProviderUpdate,
    *,
    actor_id: uuid.UUID | None = None,
) -> AIProvider:
    data = payload.model_dump(exclude_unset=True)
    if payload.clear_api_key and payload.api_key:
        raise AppValidationError("Нельзя одновременно задать и очистить API-ключ.")
    if payload.protocol is not None and payload.protocol not in PROTOCOL_LABELS:
        raise AppValidationError("Неподдерживаемый протокол провайдера модели.")
    template = template_by_id(provider.template_id) or {}
    changed: list[str] = []
    connection_changed = False
    for key in ("name", "protocol", "base_url", "model", "location", "currency"):
        if key not in data or data[key] is None:
            continue
        value = data[key]
        if getattr(provider, key) != value:
            setattr(provider, key, value)
            changed.append(key)
            if key != "name":
                connection_changed = True
    for key in ("input_cost_per_million", "output_cost_per_million"):
        if key in data and data[key] != getattr(provider, key):
            setattr(provider, key, data[key])
            changed.append(key)
    if payload.clear_api_key:
        if template.get("api_key_required"):
            raise AppValidationError("Для этого провайдера API-ключ обязателен; укажите новый ключ вместо очистки.")
        if provider.api_key_encrypted is not None:
            provider.api_key_encrypted = None
            changed.append("api_key")
            connection_changed = True
    elif payload.api_key:
        provider.api_key_encrypted = encrypt_json({"api_key": payload.api_key})
        changed.append("api_key")
        connection_changed = True
    if template.get("api_key_required") and not provider.api_key_encrypted:
        raise AppValidationError("Для этого провайдера API-ключ обязателен.")
    if changed:
        provider.updated_at = utcnow()
        if connection_changed:
            provider.last_check_at = None
            provider.last_check_ok = None
            provider.last_check_error = None
            provider.last_check_latency_ms = None
        await add_audit(
            db,
            action="ai.provider_updated",
            object_type="ai_provider",
            actor_type="user",
            actor_id=actor_id,
            object_id=provider.id,
            details={"changed": sorted(changed)},
        )
        await publish_global_change(db, "ai_settings", provider.id, "updated")
    await db.flush()
    return provider


async def delete_provider(db: AsyncSession, provider: AIProvider, *, actor_id: uuid.UUID | None = None) -> None:
    provider_id = provider.id
    await db.delete(provider)
    await add_audit(
        db,
        action="ai.provider_deleted",
        object_type="ai_provider",
        actor_type="user",
        actor_id=actor_id,
        object_id=provider_id,
    )
    await publish_global_change(db, "ai_settings", provider_id, "deleted")


async def set_ai_routes(
    db: AsyncSession,
    *,
    primary_provider_id: uuid.UUID | None,
    fallback_provider_id: uuid.UUID | None,
    actor_id: uuid.UUID | None = None,
) -> tuple[AIProvider | None, AIProvider | None]:
    if primary_provider_id is not None and primary_provider_id == fallback_provider_id:
        raise AppValidationError("Основной и резервный маршрут должны быть разными провайдерами.")
    rows = list((await db.execute(select(AIProvider))).scalars())
    by_id = {row.id: row for row in rows}
    for provider_id in (primary_provider_id, fallback_provider_id):
        if provider_id is not None and provider_id not in by_id:
            raise NotFoundError("Провайдер модели")
    for row in rows:
        row.is_primary = False
        row.is_fallback = False
    primary = by_id.get(primary_provider_id) if primary_provider_id else None
    fallback = by_id.get(fallback_provider_id) if fallback_provider_id else None
    if primary is not None:
        primary.is_primary = True
    if fallback is not None:
        fallback.is_fallback = True
    now = utcnow()
    for row in (primary, fallback):
        if row is not None:
            row.updated_at = now
    await add_audit(
        db,
        action="ai.routes_updated",
        object_type="ai_routes",
        actor_type="user",
        actor_id=actor_id,
        object_id="ai_routes",
        details={
            "primary_provider_id": str(primary_provider_id) if primary_provider_id else None,
            "fallback_provider_id": str(fallback_provider_id) if fallback_provider_id else None,
        },
    )
    await publish_global_change(db, "ai_settings", "ai_routes", "updated")
    await db.flush()
    return primary, fallback


async def test_provider(db: AsyncSession, provider: AIProvider, *, actor_id: uuid.UUID | None = None) -> AIProvider:
    gateway = ModelGateway()
    route = gateway._route_from_provider(provider, "primary")  # noqa: SLF001 - same domain package
    started = time.monotonic()
    ok = False
    error: str | None = None
    timeout_seconds = max(10.0, min(30.0, get_settings().ai_timeout_seconds))
    try:
        await asyncio.wait_for(
            gateway.complete_on_route(
                route,
                messages=[{"role": "user", "content": "Ответь одним словом: OK"}],
                tools=None,
            ),
            timeout=timeout_seconds,
        )
        ok = True
    except ModelError as exc:
        error = f"{exc.code}: {exc.message}"[:1000]
    except TimeoutError:
        error = "MODEL_TIMEOUT: Модель не ответила вовремя."
    except Exception:
        logger.exception("Unexpected AI provider test error for %s", provider.id)
        error = "MODEL_TEST_ERROR: Не удалось проверить соединение. Проверьте настройки провайдера."
    provider.last_check_at = utcnow()
    provider.last_check_ok = ok
    provider.last_check_error = error
    provider.last_check_latency_ms = int((time.monotonic() - started) * 1000)
    provider.updated_at = utcnow()
    await add_audit(
        db,
        action="ai.provider_tested",
        object_type="ai_provider",
        actor_type="user",
        actor_id=actor_id,
        object_id=provider.id,
        outcome="ok" if ok else "error",
        details={
            "ok": ok,
            "latency_ms": provider.last_check_latency_ms,
            "code": error.split(":", 1)[0] if error else None,
        },
    )
    await publish_global_change(db, "ai_settings", provider.id, "updated")
    await db.flush()
    return provider


async def build_ai_status(db: AsyncSession) -> dict[str, Any]:
    """Safe summary of effective routes, compatible with the previous /me.ai shape."""
    gateway = ModelGateway()
    routes, source = await gateway.get_effective_routes(db)
    primary = next((route for route in routes if route.name == "primary"), None)
    fallback = next((route for route in routes if route.name == "fallback"), None)
    active = primary or fallback
    return {
        "configured": bool(routes),
        "enabled": bool(routes),
        "source": source,
        "location": active.location if active else None,
        "provider_label": active.label if active else None,
        "model": active.model if active else None,
        "protocol": active.protocol if active else None,
        "primary_provider_id": primary.provider_id if primary else None,
        "fallback_configured": fallback is not None,
        "fallback_model": fallback.model if fallback else None,
        "fallback_location": fallback.location if fallback else None,
        "fallback_provider_id": fallback.provider_id if fallback else None,
    }


def route_public(route: ModelRoute | None) -> dict[str, Any]:
    if route is None:
        return {
            "configured": False,
            "label": None,
            "model": None,
            "location": None,
            "is_local": False,
            "protocol": None,
            "provider_id": None,
        }
    return {
        "configured": True,
        "label": route.label,
        "model": route.model,
        "location": route.location,
        "is_local": route.location == "local",
        "protocol": route.protocol,
        "provider_id": route.provider_id,
    }
