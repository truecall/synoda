from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.api.deps import AuthContext, accessible_workspaces, ensure_workspace_access, get_auth
from synoda.core.database import get_db
from synoda.core.errors import ConflictError
from synoda.models import Workspace, WorkspaceMember, utcnow
from synoda.schemas import WorkspaceCreate, WorkspaceUpdate
from synoda.services.audit import add_audit, publish_change
from synoda.services.presenters import workspace_out

router = APIRouter(prefix="/workspaces", tags=["workspaces"])


@router.get("")
async def list_workspaces(auth: AuthContext = Depends(get_auth), db: AsyncSession = Depends(get_db)) -> dict:
    rows = await accessible_workspaces(db, auth.user)
    return {"items": [workspace_out(w) for w in rows]}


@router.post("", status_code=201)
async def create_workspace(
    body: WorkspaceCreate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    exists = (
        await db.execute(select(Workspace).where(Workspace.owner_id == auth.user.id, Workspace.name == body.name))
    ).scalar_one_or_none()
    if exists is not None:
        raise ConflictError("WORKSPACE_NAME_EXISTS", "Пространство с таким названием уже существует.")
    workspace = Workspace(
        owner_id=auth.user.id,
        name=body.name.strip(),
        kind=body.kind,
        description=body.description,
        allow_external_ai=body.allow_external_ai,
    )
    db.add(workspace)
    await db.flush()
    db.add(WorkspaceMember(workspace_id=workspace.id, user_id=auth.user.id, role="owner"))
    await add_audit(
        db,
        action="workspace.created",
        object_type="workspace",
        workspace_id=workspace.id,
        actor_id=auth.user.id,
        object_id=workspace.id,
        details={"kind": workspace.kind},
    )
    await db.commit()
    return {"workspace": workspace_out(workspace)}


@router.get("/{workspace_id}")
async def get_workspace(
    workspace_id: uuid.UUID,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await ensure_workspace_access(db, auth.user, workspace_id)
    return {"workspace": workspace_out(workspace)}


@router.patch("/{workspace_id}")
async def update_workspace(
    workspace_id: uuid.UUID,
    body: WorkspaceUpdate,
    auth: AuthContext = Depends(get_auth),
    db: AsyncSession = Depends(get_db),
) -> dict:
    workspace = await ensure_workspace_access(db, auth.user, workspace_id)
    changed: list[str] = []
    if body.name is not None:
        clean = body.name.strip()
        if not clean:
            raise ConflictError("WORKSPACE_NAME_EMPTY", "Название пространства не может быть пустым.")
        clash = (
            await db.execute(
                select(Workspace).where(
                    Workspace.owner_id == auth.user.id, Workspace.name == clean, Workspace.id != workspace.id
                )
            )
        ).scalar_one_or_none()
        if clash is not None:
            raise ConflictError("WORKSPACE_NAME_EXISTS", "Пространство с таким названием уже существует.")
        if clean != workspace.name:
            workspace.name = clean
            changed.append("name")
    if body.description is not None and body.description != workspace.description:
        workspace.description = body.description
        changed.append("description")
    if body.allow_external_ai is not None and body.allow_external_ai != workspace.allow_external_ai:
        workspace.allow_external_ai = body.allow_external_ai
        changed.append("allow_external_ai")
    if changed:
        workspace.updated_at = utcnow()
        await add_audit(
            db,
            action="workspace.updated",
            object_type="workspace",
            workspace_id=workspace.id,
            actor_id=auth.user.id,
            object_id=workspace.id,
            details={"changed": changed},
        )
        publish_change(db, workspace.id, "workspace", workspace.id, "updated")
    await db.commit()
    return {"workspace": workspace_out(workspace)}
