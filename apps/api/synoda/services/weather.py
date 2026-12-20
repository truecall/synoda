from __future__ import annotations

import time
from typing import Any

import httpx

from synoda.core.config import get_settings

_CACHE: dict[tuple[float, float], tuple[float, dict[str, Any]]] = {}
_TTL_SECONDS = 30 * 60
_WMO = {
    0: "Ясно",
    1: "Преимущественно ясно",
    2: "Переменная облачность",
    3: "Пасмурно",
    45: "Туман",
    48: "Изморозь",
    51: "Небольшая морось",
    53: "Морось",
    55: "Сильная морось",
    56: "Ледяная морось",
    57: "Сильная ледяная морось",
    61: "Небольшой дождь",
    63: "Дождь",
    65: "Сильный дождь",
    66: "Ледяной дождь",
    67: "Сильный ледяной дождь",
    71: "Небольшой снег",
    73: "Снег",
    75: "Сильный снег",
    77: "Снежные зёрна",
    80: "Небольшие ливни",
    81: "Ливни",
    82: "Сильные ливни",
    85: "Снегопад",
    86: "Сильный снегопад",
    95: "Гроза",
    96: "Гроза с градом",
    99: "Сильная гроза с градом",
}


def clear_weather_cache() -> None:
    _CACHE.clear()


async def fetch_weather(*, latitude: float, longitude: float, city: str | None) -> dict[str, Any]:
    key = (round(latitude, 3), round(longitude, 3))
    now = time.time()
    cached = _CACHE.get(key)
    if cached and now - cached[0] < _TTL_SECONDS:
        return {**cached[1], "cached": True, "city": city or cached[1].get("city")}
    cfg = get_settings()
    try:
        async with httpx.AsyncClient(timeout=cfg.weather_timeout_seconds) as client:
            response = await client.get(
                "https://api.open-meteo.com/v1/forecast",
                params={
                    "latitude": latitude,
                    "longitude": longitude,
                    "current": "temperature_2m,apparent_temperature,weather_code,wind_speed_10m",
                    "wind_speed_unit": "kmh",
                    "timezone": "auto",
                },
            )
        if response.status_code != 200:
            return {"available": False, "reason": "provider_unavailable"}
        data = response.json()
        current = data.get("current") or {}
        temperature = current.get("temperature_2m")
        if temperature is None:
            return {"available": False, "reason": "provider_unavailable"}
        code = int(current.get("weather_code") or 0)
        result: dict[str, Any] = {
            "available": True,
            "city": city,
            "temperature_c": float(temperature),
            "feels_like_c": current.get("apparent_temperature"),
            "weather_code": code,
            "description": _WMO.get(code, "Погода без описания"),
            "wind_kph": current.get("wind_speed_10m"),
            "fetched_at": now,
            "cached": False,
        }
        _CACHE[key] = (now, result)
        return result
    except (httpx.TimeoutException, httpx.TransportError, ValueError):
        # Cached data may still be useful even if the provider is temporarily down.
        if cached:
            return {**cached[1], "cached": True, "stale": True, "city": city or cached[1].get("city")}
        return {"available": False, "reason": "provider_unavailable"}
