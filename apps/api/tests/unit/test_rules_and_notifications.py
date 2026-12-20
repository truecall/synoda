from __future__ import annotations

from datetime import UTC, datetime, time, timedelta
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from synoda.services.notifications import is_quiet_now, local_day_bounds
from synoda.services.rules import ensure_not_critical_downrank, observation_matches


def _observation(**condition: object) -> SimpleNamespace:
    return SimpleNamespace(sources=[], condition=condition)


def _event(subject: str = "Ответ по переносу серверов", body: str = "", priority: str = "normal") -> SimpleNamespace:
    return SimpleNamespace(
        subject=subject,
        body_preview=body,
        body_text=body,
        event_type="email.received",
        priority=priority,
    )


def _account(connector_type: str = "imap") -> SimpleNamespace:
    return SimpleNamespace(connector_type=connector_type)


def test_observation_matches_any_and_all_keywords_case_insensitively() -> None:
    obs_any = _observation(keywords=["перенос", "сервер"])
    obs_all = _observation(keywords=["перенос", "сервер"], match="all")
    event = _event("Ответ по переносу серверов")
    assert observation_matches(obs_any, event, _account())
    assert observation_matches(obs_all, event, _account())
    assert not observation_matches(_observation(keywords=["перенос", "отпуск"], match="all"), event, _account())


def test_observation_matches_event_type_and_source_scope() -> None:
    event = _event("anything")
    assert observation_matches(_observation(event_types=["email.received"]), event, _account("imap"))
    assert not observation_matches(_observation(event_types=["oncall.alert"]), event, _account("imap"))
    obs_with_source = SimpleNamespace(sources=["webhook"], condition={"keywords": ["anything"]})
    assert not observation_matches(obs_with_source, event, _account("imap"))
    # Blank observation cannot match everything.
    assert not observation_matches(_observation(), event, _account())


def test_critical_priority_cannot_be_downranked() -> None:
    assert ensure_not_critical_downrank("critical", "low") == "critical"
    assert ensure_not_critical_downrank("high", "normal") == "normal"


def test_quiet_hours_overnight_and_daytime_windows() -> None:
    settings = SimpleNamespace(
        quiet_hours_enabled=True,
        quiet_hours_start="22:00",
        quiet_hours_end="08:00",
    )
    tz = ZoneInfo("Asia/Yekaterinburg")
    assert is_quiet_now(datetime(2026, 12, 20, 23, 30, tzinfo=tz), settings)
    assert is_quiet_now(datetime(2026, 12, 21, 3, 0, tzinfo=tz), settings)
    assert not is_quiet_now(datetime(2026, 12, 21, 8, 0, tzinfo=tz), settings)
    assert not is_quiet_now(datetime(2026, 12, 21, 15, 0, tzinfo=tz), settings)

    day_settings = SimpleNamespace(
        quiet_hours_enabled=True,
        quiet_hours_start="13:00",
        quiet_hours_end="15:00",
    )
    assert is_quiet_now(datetime(2026, 12, 21, 14, 0, tzinfo=tz), day_settings)
    assert not is_quiet_now(datetime(2026, 12, 21, 15, 0, tzinfo=tz), day_settings)

    disabled = SimpleNamespace(
        quiet_hours_enabled=False,
        quiet_hours_start="22:00",
        quiet_hours_end="08:00",
    )
    assert not is_quiet_now(datetime(2026, 12, 21, 23, 0, tzinfo=tz), disabled)


def test_local_day_bounds_respects_user_timezone() -> None:
    instant = datetime(2026, 12, 20, 20, 30, tzinfo=UTC)  # already 01:30 next day in Yekaterinburg
    start, end = local_day_bounds(instant, "Asia/Yekaterinburg")
    assert start == datetime(2026, 12, 20, 19, 0, tzinfo=UTC)
    assert end == datetime(2026, 12, 21, 19, 0, tzinfo=UTC)
    assert start < instant < end
    assert end - start == timedelta(days=1)
    # Unknown timezone falls back to UTC rather than crashing ingestion.
    start_utc, _end_utc = local_day_bounds(instant, "Not/AZone")
    assert start_utc.hour == 0


def test_time_constants_are_sane() -> None:
    assert time(22, 0) > time(8, 0)
