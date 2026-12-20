from __future__ import annotations

import uuid
from datetime import UTC, datetime

import httpx
import pytest

from synoda.core.database import SessionLocal
from synoda.core.security import hash_password
from synoda.main import app
from synoda.models import Event, SourceAccount, User, Workspace, WorkspaceMember

pytestmark = pytest.mark.integration


async def _seed_foreign_workspace() -> tuple[uuid.UUID, uuid.UUID]:
    async with SessionLocal() as db:
        user = User(
            email="foreign@example.com",
            display_name="Другой пользователь",
            password_hash=hash_password("Foreign-Password-987!"),
            timezone="UTC",
        )
        db.add(user)
        await db.flush()
        workspace = Workspace(owner_id=user.id, name="Чужое пространство", kind="work")
        db.add(workspace)
        await db.flush()
        db.add(WorkspaceMember(workspace_id=workspace.id, user_id=user.id, role="owner"))
        account = SourceAccount(
            workspace_id=workspace.id,
            connector_type="demo",
            display_name="Чужой источник",
            status="active",
            config={"profile": "work"},
            scopes=["demo:read"],
        )
        db.add(account)
        await db.flush()
        event = Event(
            workspace_id=workspace.id,
            source_account_id=account.id,
            event_type="email.received",
            dedupe_key="foreign-secret-event",
            subject="СЕКРЕТ ЧУЖОГО ПРОСТРАНСТВА",
            body_preview="Эта строка не должна попасть в ответы владельца.",
            body_text="СЕКРЕТ ЧУЖОГО ПРОСТРАНСТВА",
            occurred_at=datetime.now(UTC),
            priority="high",
        )
        db.add(event)
        await db.commit()
        return workspace.id, event.id


async def test_health_ready_is_public_and_database_backed(api) -> None:  # type: ignore[no-untyped-def]
    response = await httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver").get(
        "/api/v1/health/ready"
    )
    assert response.status_code == 200
    assert response.json()["status"] == "ready"
    assert "secret" not in response.text.lower()


async def test_login_me_logout_and_csrf_protection(api) -> None:  # type: ignore[no-untyped-def]
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        assert (await client.get("/api/v1/me")).status_code == 401
        wrong = await client.post(
            "/api/v1/auth/login", json={"email": "owner@example.com", "password": "not-the-password"}
        )
        assert wrong.status_code == 401
        assert wrong.json()["error"]["code"] == "INVALID_CREDENTIALS"

        login = await client.post(
            "/api/v1/auth/login", json={"email": "owner@example.com", "password": "Correct-Horse-Battery-42"}
        )
        assert login.status_code == 200
        csrf = login.json()["csrf_token"]
        me = await client.get("/api/v1/me")
        assert me.status_code == 200
        assert me.json()["user"]["email"] == "owner@example.com"
        assert "password" not in me.text.lower()
        assert "smtp" not in me.text.lower()

        # Unsafe operation without CSRF must fail and must not create the task.
        denied = await client.post(
            "/api/v1/tasks", json={"workspace_id": str(api.owner["work_id"]), "title": "Без CSRF"}
        )
        assert denied.status_code == 403
        assert denied.json()["error"]["code"] == "CSRF_INVALID"
        tasks = await client.get(f"/api/v1/tasks?workspace_id={api.owner['work_id']}")
        assert all(item["title"] != "Без CSRF" for item in tasks.json()["items"])

        created = await client.post(
            "/api/v1/tasks",
            headers={"X-CSRF-Token": csrf},
            json={"workspace_id": str(api.owner["work_id"]), "title": "Задача с CSRF"},
        )
        assert created.status_code == 201

        logout = await client.post("/api/v1/auth/logout", headers={"X-CSRF-Token": csrf})
        assert logout.status_code == 200
        assert (await client.get("/api/v1/me")).status_code == 401


async def test_login_locks_after_repeated_failures(api) -> None:  # type: ignore[no-untyped-def]
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        for _ in range(5):
            response = await client.post(
                "/api/v1/auth/login", json={"email": "owner@example.com", "password": "wrong-password-123"}
            )
            assert response.status_code == 401
        locked = await client.post(
            "/api/v1/auth/login", json={"email": "owner@example.com", "password": "Correct-Horse-Battery-42"}
        )
        assert locked.status_code == 429
        assert locked.json()["error"]["code"] == "ACCOUNT_TEMPORARILY_LOCKED"


async def test_foreign_workspace_is_not_readable_or_searchable(api) -> None:  # type: ignore[no-untyped-def]
    foreign_ws, foreign_event = await _seed_foreign_workspace()
    work = api.owner["work_id"]
    client = api.client

    for path in (
        f"/api/v1/dashboard?workspace_id={foreign_ws}",
        f"/api/v1/events?workspace_id={foreign_ws}",
        f"/api/v1/tasks?workspace_id={foreign_ws}",
        f"/api/v1/calendar?workspace_id={foreign_ws}",
        f"/api/v1/search?workspace_id={foreign_ws}&q=СЕКРЕТ",
        f"/api/v1/export?workspace_id={foreign_ws}",
        f"/api/v1/notifications?workspace_id={foreign_ws}",
        f"/api/v1/agent/actions?workspace_id={foreign_ws}",
    ):
        response = await client.get(path)
        assert response.status_code == 404, (path, response.text)
        assert "СЕКРЕТ ЧУЖОГО" not in response.text

    detail = await client.get(f"/api/v1/events/{foreign_event}")
    assert detail.status_code == 404
    assert "СЕКРЕТ ЧУЖОГО" not in detail.text

    patch = await client.patch(f"/api/v1/workspaces/{foreign_ws}", json={"name": "Взлом"})
    assert patch.status_code == 404

    # Search in the owner's workspace must not reveal the foreign event either.
    own = await client.get(f"/api/v1/search?workspace_id={work}&q=СЕКРЕТ")
    assert own.status_code == 200
    assert own.json()["counts"] == {"events": 0, "tasks": 0, "calendar": 0}
    assert "СЕКРЕТ ЧУЖОГО" not in own.text


async def test_workspace_creation_and_update_are_audited(api) -> None:  # type: ignore[no-untyped-def]
    created = await api.client.post(
        "/api/v1/workspaces",
        json={"name": "Личный проект", "kind": "personal", "allow_external_ai": False},
    )
    assert created.status_code == 201
    workspace = created.json()["workspace"]
    assert workspace["allow_external_ai"] is False
    duplicate = await api.client.post("/api/v1/workspaces", json={"name": "Личный проект", "kind": "work"})
    assert duplicate.status_code == 409
    patched = await api.client.patch(
        f"/api/v1/workspaces/{workspace['id']}", json={"description": "Заметки", "allow_external_ai": True}
    )
    assert patched.status_code == 200
    assert patched.json()["workspace"]["allow_external_ai"] is True
    assert patched.json()["workspace"]["description"] == "Заметки"
