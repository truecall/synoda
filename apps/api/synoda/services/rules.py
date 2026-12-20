from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from synoda.models import Event, Observation, SourceAccount

_PRIORITY_RANK = {"low": 0, "normal": 1, "high": 2, "critical": 3}


def _keywords(condition: dict) -> list[str]:
    raw = condition.get("keywords") or []
    if isinstance(raw, str):
        raw = [part.strip() for part in raw.split(",")]
    if not isinstance(raw, list):
        return []
    return [str(k).strip().casefold() for k in raw if str(k).strip()][:30]


def observation_matches(observation: Observation, event: Event, account: SourceAccount) -> bool:
    condition = observation.condition or {}
    if observation.sources and account.connector_type not in observation.sources:
        return False
    event_types = [str(v) for v in (condition.get("event_types") or []) if str(v).strip()]
    if event_types and event.event_type not in event_types:
        return False
    keywords = _keywords(condition)
    if not keywords:
        # Require at least one criterion, so a blank observation cannot match every event.
        return bool(event_types)
    haystack = "\n".join([event.subject or "", event.body_preview or "", event.body_text or ""]).casefold()
    mode = str(condition.get("match") or "any").lower()
    if mode == "all":
        return all(keyword in haystack for keyword in keywords)
    return any(keyword in haystack for keyword in keywords)


async def apply_event_rules(
    db: AsyncSession, event: Event, account: SourceAccount, now: datetime | None = None
) -> list[Observation]:
    """Evaluate user observations inside the event's workspace and raise priority with reasons."""
    current = now or datetime.now(UTC)
    result = await db.execute(
        select(Observation).where(
            Observation.workspace_id == event.workspace_id,
            Observation.status == "active",
        )
    )
    matched: list[Observation] = []
    matched_ids: list[str] = []
    for observation in result.scalars():
        if observation.expires_at and observation.expires_at <= current:
            observation.status = "expired"
            continue
        if not observation_matches(observation, event, account):
            continue
        matched.append(observation)
        matched_ids.append(str(observation.id))
        observation.last_run_at = current
        observation.last_matched_at = current
        observation.match_count = (observation.match_count or 0) + 1
        reason = f"Совпадает с наблюдением: «{observation.title}»"
        if reason not in (event.priority_reasons or []):
            event.priority_reasons = [*(event.priority_reasons or []), reason]
        if event.priority != "critical" and _PRIORITY_RANK.get(event.priority, 1) < _PRIORITY_RANK["high"]:
            event.priority = "high"
            event.priority_origin = "rule"
    if matched_ids:
        extra = dict(event.extra or {})
        extra["matched_observations"] = matched_ids[:10]
        event.extra = extra
    return matched


def ensure_not_critical_downrank(current: str, proposed: str) -> str:
    if current == "critical":
        return "critical"
    return proposed if proposed in _PRIORITY_RANK else current
