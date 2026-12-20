from __future__ import annotations

import uuid
from datetime import UTC

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.api.deps import AuthContext, ensure_workspace_access, get_auth, get_workspace
from synoda.connectors.registry import connector_types
from synoda.core.database import get_db
from synoda.core.errors import AppValidationError, NotFoundError
from synoda.models import Observation, Workspace, utcnow
from synoda.schemas import ObservationCreate, ObservationUpdate
from synoda.services.audit import add_audit, publish_change
from synoda.services.presenters import observation_out

router = APIRouter(prefix="/observations", tags=["observations"])


def _condition(keywords: list[str], event_types: list[str], match: str) -> dict:
    return {"keywords": keywords, "event_types": event_types, "match": match}


def _validate_criteria(condition: dict) -> None:
    if not condition.get("keywords") and not condition.get("event_types"):
        raise AppValidationError("Добавьте хотя бы одно ключевое слово или тип события для наблюдения.")


def _validate_sources(sources: list[str]) -> None:
    unknown = [source for source in sources if source not in connector_types()]
    if unknown:
        raise AppValidationError(f"Неизвестные источники наблюдения: {', '.join(unknown)}")


@router.get("")
async def list_observations(
    workspace: Workspace = Depends(get_workspace),
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
    status: str | None = Query(default=None),
) -> dict:
    rows = list(
        (
            await db.execute(
                select(Observation)
                .where(Observation.workspace_id == workspace.id)
                .order_by(Observation.created_at.desc())
            )
        ).scalars()
    )
    now = utcnow()
    for row in rows:
        if row.status == "active" and row.expires_at and row.expires_at <= now:
            row.status = "expired"
    await db.commit()
    if status:
        rows = [row for row in rows if row.status == status]
    return {"items": [observation_out(row) for row in rows]}


@router.post("", status_code=201)
async def create_observation(
    body: ObservationCreate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await ensure_workspace_access(db, auth.user, body.workspace_id)
    _validate_sources(body.sources)
    condition = _condition(body.keywords, body.event_types, body.match)
    _validate_criteria(condition)
    expires_at = body.expires_at
    if expires_at is not None:
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=UTC)
        if expires_at <= utcnow():
            raise AppValidationError("Срок действия наблюдения должен быть в будущем.")
    observation = Observation(
        workspace_id=workspace.id,
        title=body.title.strip(),
        description=body.description.strip(),
        condition=condition,
        sources=body.sources,
        status="active",
        expires_at=expires_at,
        cooldown_minutes=body.cooldown_minutes,
        notify=body.notify,
    )
    db.add(observation)
    await db.flush()
    await add_audit(
        db,
        action="observation.created",
        object_type="observation",
        workspace_id=workspace.id,
        actor_id=auth.user.id,
        object_id=observation.id,
        details={"notify": observation.notify},
    )
    publish_change(db, workspace.id, "observation", observation.id, "created")
    await db.commit()
    return {"observation": observation_out(observation)}


async def _get_observation(db: AsyncSession, auth: AuthContext, observation_id: uuid.UUID) -> Observation:
    observation = await db.get(Observation, observation_id)
    if observation is None:
        raise NotFoundError("Наблюдение")
    await ensure_workspace_access(db, auth.user, observation.workspace_id)
    return observation


@router.patch("/{observation_id}")
async def update_observation(
    observation_id: uuid.UUID,
    body: ObservationUpdate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    observation = await _get_observation(db, auth, observation_id)
    data = body.model_dump(exclude_unset=True)
    if "sources" in data:
        _validate_sources(data["sources"])
        observation.sources = data["sources"]
    condition = dict(observation.condition or {})
    if any(key in data for key in ("keywords", "event_types", "match")):
        condition = _condition(
            data.get("keywords", condition.get("keywords", [])),
            data.get("event_types", condition.get("event_types", [])),
            data.get("match", condition.get("match", "any")),
        )
        _validate_criteria(condition)
        observation.condition = condition
    if "expires_at" in data:
        expires_at = data["expires_at"]
        if expires_at is not None:
            if expires_at.tzinfo is None:
                expires_at = expires_at.replace(tzinfo=UTC)
            if expires_at <= utcnow() and data.get("status", observation.status) == "active":
                raise AppValidationError("Срок действия наблюдения должен быть в будущем.")
        observation.expires_at = expires_at
    if "status" in data and data["status"] is not None:
        if data["status"] == "active" and observation.expires_at and observation.expires_at <= utcnow():
            raise AppValidationError("Нельзя возобновить наблюдение с истёкшим сроком. Установите новый срок.")
        observation.status = data["status"]
    for key in ("title", "description", "cooldown_minutes", "notify"):
        if key in data and data[key] is not None:
            value = data[key].strip() if isinstance(data[key], str) else data[key]
            setattr(observation, key, value)
    observation.updated_at = utcnow()
    await add_audit(
        db,
        action="observation.updated",
        object_type="observation",
        workspace_id=observation.workspace_id,
        actor_id=auth.user.id,
        object_id=observation.id,
        details={"changed": sorted(data.keys())},
    )
    publish_change(db, observation.workspace_id, "observation", observation.id, "updated")
    await db.commit()
    return {"observation": observation_out(observation)}


@router.delete("/{observation_id}")
async def delete_observation(
    observation_id: uuid.UUID,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    observation = await _get_observation(db, auth, observation_id)
    workspace_id = observation.workspace_id
    await db.delete(observation)
    await add_audit(
        db,
        action="observation.deleted",
        object_type="observation",
        workspace_id=workspace_id,
        actor_id=auth.user.id,
        object_id=observation_id,
    )
    publish_change(db, workspace_id, "observation", observation_id, "deleted")
    await db.commit()
    return {"ok": True}
