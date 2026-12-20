from __future__ import annotations

import asyncio
import logging
import sys

from pydantic import EmailStr, TypeAdapter, ValidationError
from sqlalchemy import select

from synoda.core.config import get_settings
from synoda.core.database import SessionLocal
from synoda.core.security import hash_password, validate_password_strength
from synoda.models import User, UserSettings, Workspace, WorkspaceMember
from synoda.services.audit import add_audit
from synoda.services.integrations import create_integration
from synoda.services.notifications import create_due_briefings, deliver_pending_notifications
from synoda.worker.runner import run_pending_until_idle

logger = logging.getLogger(__name__)


async def bootstrap_owner() -> int:
    cfg = get_settings()
    async with SessionLocal() as db:
        existing = (await db.execute(select(User).limit(1))).scalar_one_or_none()
        if existing is not None:
            print("SYNODA already initialized; bootstrap skipped.")
            return 0
        email_raw = (cfg.bootstrap_email or "").strip().lower()
        password = cfg.bootstrap_password or ""
        if not email_raw or not password:
            print(
                "SYNODA owner is not configured. Set SYNODA_BOOTSTRAP_EMAIL and SYNODA_BOOTSTRAP_PASSWORD "
                "for the first start.",
                file=sys.stderr,
            )
            return 2
        try:
            email = str(TypeAdapter(EmailStr).validate_python(email_raw))
        except ValidationError:
            print("SYNODA_BOOTSTRAP_EMAIL is not a valid email address.", file=sys.stderr)
            return 2
        problem = validate_password_strength(password)
        if problem:
            print(f"SYNODA_BOOTSTRAP_PASSWORD is too weak: {problem}", file=sys.stderr)
            return 2
        display_name = (cfg.bootstrap_name or "Владелец SYNODA").strip()[:200] or "Владелец SYNODA"
        user = User(
            email=email,
            display_name=display_name,
            password_hash=hash_password(password),
            locale="ru",
            timezone="Asia/Yekaterinburg",
            status="active",
        )
        db.add(user)
        await db.flush()
        db.add(UserSettings(user_id=user.id, theme="system"))
        work = Workspace(
            owner_id=user.id,
            name="Работа",
            kind="work",
            description="Рабочие проекты, задачи, встречи и коммуникации.",
            allow_external_ai=False,
        )
        personal = Workspace(
            owner_id=user.id,
            name="Личное",
            kind="personal",
            description="Личные дела, напоминания и планы.",
            allow_external_ai=False,
        )
        db.add_all([work, personal])
        await db.flush()
        db.add_all(
            [
                WorkspaceMember(workspace_id=work.id, user_id=user.id, role="owner"),
                WorkspaceMember(workspace_id=personal.id, user_id=user.id, role="owner"),
            ]
        )
        await add_audit(
            db,
            action="system.bootstrap",
            object_type="user",
            actor_type="system",
            actor_id=user.id,
            object_id=user.id,
            details={"demo_workspaces": 2},
        )
        await db.flush()
        for workspace, profile, label in (
            (work, "work", "Демо · Работа"),
            (personal, "personal", "Демо · Личное"),
        ):
            await create_integration(
                db,
                workspace,
                connector_type="demo",
                display_name=label,
                config={"profile": profile},
                credentials={},
                actor_id=user.id,
            )
        await db.commit()
    print(f"SYNODA initialized for {cfg.bootstrap_email}.")
    processed = await run_pending_until_idle()
    async with SessionLocal() as db:
        await create_due_briefings(db)
        await deliver_pending_notifications(db)
        await db.commit()
    print(f"Demo data processed ({processed} background steps).")
    return 0


def main() -> int:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    try:
        return asyncio.run(bootstrap_owner())
    except Exception:
        # Do not print configuration values or credentials.
        logger.exception("Bootstrap failed.")
        return 1


if __name__ == "__main__":
    sys.exit(main())
