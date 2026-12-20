from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.agent.model_gateway import ModelGateway
from synoda.api.deps import AuthContext, get_auth
from synoda.core.config import get_settings
from synoda.core.database import get_db
from synoda.models import AIProvider
from synoda.schemas import AIProviderCreate, AIProviderUpdate, AIRoutesUpdate
from synoda.services.ai_providers import (
    build_ai_status,
    create_provider,
    delete_provider,
    get_provider,
    provider_out,
    set_ai_routes,
    templates_out,
    test_provider,
    update_provider,
)

router = APIRouter(prefix="/settings/ai", tags=["ai-settings"])


@router.get("")
async def ai_settings_index(auth: AuthContext = Depends(get_auth), db: AsyncSession = Depends(get_db)) -> dict:
    rows = list((await db.execute(select(AIProvider).order_by(AIProvider.created_at.asc()))).scalars())
    gateway = ModelGateway()
    routes, source = await gateway.get_effective_routes(db)
    primary_id = next(
        (route.provider_id for route in routes if route.name == "primary" and route.provider_id),
        None,
    )
    fallback_id = next(
        (route.provider_id for route in routes if route.name == "fallback" and route.provider_id),
        None,
    )
    cfg = get_settings()
    return {
        "providers": [provider_out(row) for row in rows],
        "templates": templates_out(),
        "routes": {
            "primary_provider_id": primary_id,
            "fallback_provider_id": fallback_id,
            "source": source,
        },
        "effective": await build_ai_status(db),
        "limits": {
            "daily_token_limit": cfg.ai_daily_token_limit,
            "timeout_seconds": cfg.ai_timeout_seconds,
            "max_tool_iterations": cfg.ai_max_tool_iterations,
        },
        "env": {
            "ai_enabled": cfg.ai_enabled,
            "configured": cfg.ai_any_configured,
        },
    }


@router.post("/providers", status_code=201)
async def add_ai_provider(
    body: AIProviderCreate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    provider = await create_provider(db, body, actor_id=auth.user.id)
    await db.commit()
    return {"provider": provider_out(provider), "ai": await build_ai_status(db)}


@router.patch("/providers/{provider_id}")
async def edit_ai_provider(
    provider_id: uuid.UUID,
    body: AIProviderUpdate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    provider = await get_provider(db, provider_id)
    await update_provider(db, provider, body, actor_id=auth.user.id)
    await db.commit()
    return {"provider": provider_out(provider), "ai": await build_ai_status(db)}


@router.delete("/providers/{provider_id}")
async def remove_ai_provider(
    provider_id: uuid.UUID,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    provider = await get_provider(db, provider_id)
    await delete_provider(db, provider, actor_id=auth.user.id)
    await db.commit()
    return {"ok": True, "ai": await build_ai_status(db)}


@router.put("/routes")
async def update_ai_routes(
    body: AIRoutesUpdate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    await set_ai_routes(
        db,
        primary_provider_id=body.primary_provider_id,
        fallback_provider_id=body.fallback_provider_id,
        actor_id=auth.user.id,
    )
    await db.commit()
    return {
        "routes": {
            "primary_provider_id": str(body.primary_provider_id) if body.primary_provider_id else None,
            "fallback_provider_id": str(body.fallback_provider_id) if body.fallback_provider_id else None,
        },
        "ai": await build_ai_status(db),
    }


@router.post("/providers/{provider_id}/test")
async def check_ai_provider(
    provider_id: uuid.UUID,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    provider = await get_provider(db, provider_id)
    await test_provider(db, provider, actor_id=auth.user.id)
    await db.commit()
    return {
        "ok": bool(provider.last_check_ok),
        "error": provider.last_check_error,
        "latency_ms": provider.last_check_latency_ms,
        "provider": provider_out(provider),
    }
