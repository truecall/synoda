from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.agent.model_gateway import ModelGateway
from synoda.api.deps import AuthContext, accessible_workspaces, get_auth, get_workspace, user_settings
from synoda.core.config import get_settings
from synoda.core.database import get_db
from synoda.core.errors import AppValidationError
from synoda.models import Workspace
from synoda.schemas import SettingsUpdate
from synoda.services.ai_providers import build_ai_status, route_public
from synoda.services.audit import add_audit
from synoda.services.notifications import telegram_configured_for_workspace
from synoda.services.presenters import settings_out, user_out, workspace_out

router = APIRouter(tags=["profile"])


@router.get("/me")
async def me(auth: AuthContext = Depends(get_auth), db: AsyncSession = Depends(get_db)) -> dict:
    row = await user_settings(db, auth.user)
    await db.commit()
    workspaces = await accessible_workspaces(db, auth.user)
    return {
        "user": user_out(auth.user),
        "workspaces": [workspace_out(w) for w in workspaces],
        "settings": settings_out(row),
        "csrf_token": auth.session.csrf_token,
        "ai": await build_ai_status(db),
    }


@router.patch("/settings")
async def update_settings(
    body: SettingsUpdate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    data = body.model_dump(exclude_unset=True)
    row = await user_settings(db, auth.user)
    user_fields = {"display_name", "timezone", "locale"}
    changed: list[str] = []
    for key, value in data.items():
        if key in user_fields:
            if getattr(auth.user, key) != value:
                setattr(auth.user, key, value)
                changed.append(key)
        elif hasattr(row, key) and getattr(row, key) != value:
            setattr(row, key, value)
            changed.append(key)
    # Validate complete external-channel and weather settings after merging.
    if row.telegram_notifications_enabled and not row.telegram_chat_id:
        raise AppValidationError("Для Telegram-уведомлений укажите chat_id.")
    if row.weather_enabled and (
        row.weather_latitude is None
        or row.weather_longitude is None
        or row.weather_latitude < -90
        or row.weather_latitude > 90
        or row.weather_longitude < -180
        or row.weather_longitude > 180
    ):
        raise AppValidationError("Для погоды укажите город, широту и долготу (или отключите погодный блок).")
    if (row.weather_latitude is None) != (row.weather_longitude is None):
        raise AppValidationError("Широта и долгота должны быть указаны вместе.")
    if changed:
        from synoda.models import utcnow

        row.updated_at = utcnow()
        await add_audit(
            db,
            action="settings.updated",
            object_type="user",
            actor_id=auth.user.id,
            object_id=auth.user.id,
            details={"changed": sorted(changed)},
        )
    await db.commit()
    return {"user": user_out(auth.user), "settings": settings_out(row), "ai": await build_ai_status(db)}


@router.get("/settings/models")
async def model_routes(
    workspace: Workspace = Depends(get_workspace),
    db: AsyncSession = Depends(get_db),
    auth: AuthContext = Depends(get_auth),
) -> dict:
    cfg = get_settings()
    row = await user_settings(db, auth.user)
    gateway = ModelGateway()
    routes, source = await gateway.get_effective_routes(db)
    primary = next((route for route in routes if route.name == "primary"), None)
    fallback = next((route for route in routes if route.name == "fallback"), None)
    status = await build_ai_status(db)
    allowed_for_workspace = bool(gateway.filter_allowed(routes, workspace))
    return {
        "ai": status,
        "primary": {**route_public(primary), "source": source},
        "fallback": {**route_public(fallback), "source": source},
        "workspace": {
            "id": str(workspace.id),
            "allow_external_ai": workspace.allow_external_ai,
            "allowed_for_workspace": allowed_for_workspace,
        },
        "limits": {
            "timeout_seconds": cfg.ai_timeout_seconds,
            "max_tool_iterations": cfg.ai_max_tool_iterations,
            "daily_token_limit": cfg.ai_daily_token_limit,
        },
        "background_analysis_enabled": bool(routes and row.ai_background_analysis),
        "telegram_configured": await telegram_configured_for_workspace(db, workspace.id),
        "source": source,
    }
