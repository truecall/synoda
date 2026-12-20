from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.api.deps import AuthContext, get_auth, get_workspace
from synoda.core.database import get_db
from synoda.models import UserSettings, Workspace
from synoda.services.weather import fetch_weather

router = APIRouter(prefix="/weather", tags=["weather"])


@router.get("")
async def weather(
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    settings = await db.get(UserSettings, auth.user.id)
    if settings is None or not settings.weather_enabled:
        return {"available": False, "reason": "disabled"}
    if settings.weather_latitude is None or settings.weather_longitude is None:
        return {"available": False, "reason": "not_configured"}
    data = await fetch_weather(
        latitude=settings.weather_latitude,
        longitude=settings.weather_longitude,
        city=settings.weather_city,
    )
    return data
