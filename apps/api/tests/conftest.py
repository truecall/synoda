from __future__ import annotations

import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

# Configure the application before importing synoda modules. Tests use a separate database.
TEST_DB_URL = os.environ.get(
    "SYNODA_TEST_DATABASE_URL", "postgresql+asyncpg://synoda:synoda@127.0.0.1:55440/synoda_test"
)
os.environ["SYNODA_DATABASE_URL"] = TEST_DB_URL
os.environ.setdefault("SYNODA_ENVIRONMENT", "test")
os.environ.setdefault("SYNODA_SECRET_KEY", "test-secret-key-for-synoda-tests-0123456789abcdef")
os.environ.setdefault("SYNODA_COOKIE_SECURE", "false")
os.environ.setdefault("SYNODA_PUBLIC_BASE_URL", "http://testserver")
os.environ.setdefault("SYNODA_BOOTSTRAP_EMAIL", "owner@example.com")
os.environ.setdefault("SYNODA_BOOTSTRAP_PASSWORD", "Correct-Horse-Battery-42")

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import text

from synoda.core.config import get_settings
from synoda.core.database import SessionLocal, engine
from synoda.core.security import hash_password
from synoda.main import app
from synoda.models import Base, User, UserSettings, Workspace, WorkspaceMember
from synoda.services.integrations import create_integration
from synoda.worker.runner import run_pending_until_idle


@dataclass
class Api:
    client: httpx.AsyncClient
    owner: dict[str, Any]
    csrf: str


@pytest.fixture(scope="session", autouse=True)
def migrated_database() -> None:
    apps_api = Path(__file__).resolve().parents[1]
    env = {**os.environ, "SYNODA_DATABASE_URL": TEST_DB_URL, "PYTHONUTF8": "1"}
    result = subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        cwd=str(apps_api),
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )
    if result.returncode != 0:
        raise RuntimeError(f"alembic upgrade failed:\n{result.stdout}\n{result.stderr}")


@pytest_asyncio.fixture(autouse=True)
async def clean_database() -> None:
    tables = [table.name for table in Base.metadata.sorted_tables]
    async with engine.begin() as conn:
        await conn.execute(text(f"TRUNCATE TABLE {', '.join(tables)} RESTART IDENTITY CASCADE"))


async def _seed_owner(email: str, password: str, name: str = "Владелец") -> dict[str, Any]:
    async with SessionLocal() as db:
        user = User(
            email=email,
            display_name=name,
            password_hash=hash_password(password),
            timezone="Asia/Yekaterinburg",
            status="active",
        )
        db.add(user)
        await db.flush()
        db.add(UserSettings(user_id=user.id, theme="system"))
        work = Workspace(owner_id=user.id, name="Работа", kind="work", allow_external_ai=False)
        personal = Workspace(owner_id=user.id, name="Личное", kind="personal", allow_external_ai=False)
        db.add_all([work, personal])
        await db.flush()
        db.add_all(
            [
                WorkspaceMember(workspace_id=work.id, user_id=user.id, role="owner"),
                WorkspaceMember(workspace_id=personal.id, user_id=user.id, role="owner"),
            ]
        )
        await db.commit()
        return {
            "id": user.id,
            "email": email,
            "password": password,
            "name": name,
            "work_id": work.id,
            "personal_id": personal.id,
        }


@pytest_asyncio.fixture
async def seeded_owner(clean_database) -> dict[str, Any]:  # type: ignore[no-untyped-def]
    return await _seed_owner("owner@example.com", "Correct-Horse-Battery-42", "Алексей")


@pytest_asyncio.fixture
async def demo_owner(seeded_owner) -> dict[str, Any]:  # type: ignore[no-untyped-def]
    async with SessionLocal() as db:
        work = await db.get(Workspace, seeded_owner["work_id"])
        personal = await db.get(Workspace, seeded_owner["personal_id"])
        assert work is not None and personal is not None
        work_account, _ = await create_integration(
            db, work, connector_type="demo", display_name="Демо · Работа", config={"profile": "work"}, credentials={}
        )
        personal_account, _ = await create_integration(
            db,
            personal,
            connector_type="demo",
            display_name="Демо · Личное",
            config={"profile": "personal"},
            credentials={},
        )
        await db.commit()
        seeded_owner["accounts"] = {"work": work_account.id, "personal": personal_account.id}
    await run_pending_until_idle()
    return seeded_owner


@pytest_asyncio.fixture
async def api(seeded_owner) -> Any:  # type: ignore[no-untyped-def]
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        response = await client.post(
            "/api/v1/auth/login",
            json={"email": seeded_owner["email"], "password": seeded_owner["password"]},
        )
        assert response.status_code == 200, response.text
        csrf = response.json()["csrf_token"]
        client.headers["X-CSRF-Token"] = csrf
        yield Api(client=client, owner=seeded_owner, csrf=csrf)


@pytest_asyncio.fixture
async def demo_api(demo_owner) -> Any:  # type: ignore[no-untyped-def]
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://testserver") as client:
        response = await client.post(
            "/api/v1/auth/login",
            json={"email": demo_owner["email"], "password": demo_owner["password"]},
        )
        assert response.status_code == 200, response.text
        csrf = response.json()["csrf_token"]
        client.headers["X-CSRF-Token"] = csrf
        yield Api(client=client, owner=demo_owner, csrf=csrf)


@pytest.fixture
def settings():
    return get_settings()
