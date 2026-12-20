from __future__ import annotations

import logging
import re
import time
import uuid
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.exceptions import HTTPException as StarletteHTTPException

from synoda.api.routes import (
    agent,
    ai_settings,
    auth,
    calendar,
    dashboard,
    events,
    export,
    integrations,
    metrics,
    notifications,
    observations,
    profile,
    search,
    stream,
    tasks,
    weather,
    webhooks,
    workspaces,
)
from synoda.core.config import get_settings
from synoda.core.database import dispose_engine, get_db
from synoda.core.errors import AppError

logger = logging.getLogger("synoda.api")
settings = get_settings()

_SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "geolocation=(), camera=(), microphone=()",
    "Cross-Origin-Resource-Policy": "same-origin",
}
_REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{8,80}$")


@asynccontextmanager
async def lifespan(_app: FastAPI):  # type: ignore[no-untyped-def]
    logging.basicConfig(
        level=getattr(logging, settings.log_level.upper(), logging.INFO),
        format='{"time":"%(asctime)s","level":"%(levelname)s","logger":"%(name)s","message":"%(message)s"}',
    )
    logger.info(
        "SYNODA API starting (environment=%s, ai_env_configured=%s)",
        settings.environment,
        settings.ai_any_configured,
    )
    yield
    await dispose_engine()


app = FastAPI(
    title="SYNODA API",
    version=settings.version,
    description="Self-hosted personal command center and controlled AI assistant.",
    docs_url="/api/docs",
    redoc_url=None,
    openapi_url="/api/openapi.json",
    lifespan=lifespan,
)

if settings.allowed_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Content-Type", "X-CSRF-Token", "X-Request-ID"],
    )


def _request_id(request: Request) -> str:
    candidate = request.headers.get("x-request-id", "")
    if _REQUEST_ID_RE.fullmatch(candidate):
        return candidate
    return "req_" + uuid.uuid4().hex[:20]


def _error_response(
    request: Request,
    status_code: int,
    code: str,
    message: str,
    *,
    details: dict | None = None,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    error: dict = {"code": code, "message": message, "request_id": getattr(request.state, "request_id", "")}
    if details:
        error["details"] = details
    response = JSONResponse(status_code=status_code, content={"error": error}, headers=headers)
    return response


@app.middleware("http")
async def request_context_and_security(request: Request, call_next):  # type: ignore[no-untyped-def]
    request_id = _request_id(request)
    request.state.request_id = request_id
    started = time.perf_counter()
    response = await call_next(request)
    duration_ms = int((time.perf_counter() - started) * 1000)
    response.headers["X-Request-ID"] = request_id
    for key, value in _SECURITY_HEADERS.items():
        response.headers.setdefault(key, value)
    path = request.url.path
    if (
        path.startswith("/api/")
        and "/docs" not in path
        and not path.endswith("/openapi.json")
        and path != "/api/v1/stream"
    ):
        # API data must not be cached by shared caches/proxies.
        response.headers.setdefault("Cache-Control", "no-store")
    if "content-security-policy" not in response.headers and path.startswith("/api/"):
        if "/docs" in path or path.endswith("/openapi.json"):
            response.headers["Content-Security-Policy"] = (
                "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
                "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; img-src 'self' data: https://fastapi.tiangolo.com; "
                "connect-src 'self'"
            )
        else:
            response.headers["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'"
    if path.startswith("/api/"):
        logger.info(
            '{"event":"http_request","method":"%s","path":"%s","status":%s,"duration_ms":%s,"request_id":"%s"}',
            request.method,
            path,
            response.status_code,
            duration_ms,
            request_id,
        )
    return response


@app.exception_handler(AppError)
async def app_error_handler(request: Request, exc: AppError) -> JSONResponse:
    return _error_response(request, exc.status_code, exc.code, exc.message, details=exc.details, headers=exc.headers)


@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError) -> JSONResponse:
    fields = []
    for error in exc.errors()[:20]:
        fields.append(
            {
                "location": ".".join(str(part) for part in error.get("loc", ())),
                "message": str(error.get("msg", "Некорректное значение"))[:300],
            }
        )
    return _error_response(
        request,
        422,
        "VALIDATION_ERROR",
        "Проверьте правильность заполнения полей.",
        details={"fields": fields},
    )


@app.exception_handler(StarletteHTTPException)
async def http_exception_handler(request: Request, exc: StarletteHTTPException) -> JSONResponse:
    codes = {401: "AUTH_REQUIRED", 403: "FORBIDDEN", 404: "NOT_FOUND", 405: "METHOD_NOT_ALLOWED", 429: "RATE_LIMITED"}
    code = codes.get(exc.status_code, "HTTP_ERROR")
    message = str(exc.detail) if isinstance(exc.detail, str) and exc.status_code < 500 else "Ошибка запроса."
    return _error_response(request, exc.status_code, code, message, headers=getattr(exc, "headers", None))


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    logger.error("Unhandled error request_id=%s type=%s", getattr(request.state, "request_id", ""), type(exc).__name__)
    return _error_response(request, 500, "INTERNAL_ERROR", "Внутренняя ошибка сервера. Попробуйте ещё раз.")


@app.get("/api/v1/health/live", tags=["health"])
async def health_live() -> dict:
    return {"status": "ok", "service": "synoda-api", "version": settings.version}


@app.get("/api/v1/health/ready", tags=["health"])
async def health_ready(db: AsyncSession = Depends(get_db)) -> dict:
    try:
        await db.execute(text("SELECT 1"))
    except Exception as exc:
        raise AppError(503, "NOT_READY", "База данных недоступна.") from exc
    return {"status": "ready", "database": "ok", "version": settings.version}


PREFIX = "/api/v1"
for router in (
    auth.router,
    ai_settings.router,
    profile.router,
    workspaces.router,
    dashboard.router,
    events.router,
    search.router,
    tasks.router,
    calendar.router,
    integrations.router,
    webhooks.router,
    notifications.router,
    observations.router,
    agent.router,
    weather.router,
    stream.router,
    export.router,
    metrics.router,
):
    app.include_router(router, prefix=PREFIX)
