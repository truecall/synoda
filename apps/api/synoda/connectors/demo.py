from __future__ import annotations

from datetime import UTC, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from synoda.connectors.base import Connector
from synoda.connectors.types import (
    CalendarUpsert,
    ConnectionResult,
    ConnectorInfo,
    NormalizedItem,
    RawEnvelope,
    SyncContext,
    SyncResult,
    TaskUpsert,
)
from synoda.core.errors import AppValidationError


def _iso(value: datetime) -> str:
    return value.astimezone(UTC).isoformat()


def _envelope(item: NormalizedItem) -> RawEnvelope:
    return RawEnvelope(idempotency_key=item.dedupe_key[:255], normalized=item)


class DemoConnector(Connector):
    """Synthetic read-only source. Every record is explicitly marked as demo data."""

    info = ConnectorInfo(
        type="demo",
        label="Демо-источник",
        description="Синтетические письма, задачи и встречи для знакомства с системой.",
        fields=[
            {
                "name": "profile",
                "label": "Набор данных",
                "type": "select",
                "options": ["work", "personal"],
                "default": "work",
                "required": False,
            }
        ],
        requires_credentials=False,
        scopes=["demo:read"],
    )

    def validate_connection(self, config: dict[str, Any], credentials: dict[str, Any]) -> ConnectionResult:
        profile = config.get("profile", "work")
        if profile not in {"work", "personal"}:
            raise AppValidationError("profile демо-источника должен быть work или personal.")
        unknown = set(config) - {"profile"}
        if unknown:
            raise AppValidationError(f"Неизвестные параметры демо-источника: {', '.join(sorted(unknown))}")
        return ConnectionResult(config={"profile": profile}, credentials={}, scopes=["demo:read"])

    async def verify_connection(self, config: dict[str, Any], credentials: dict[str, Any]) -> None:
        return None

    async def sync(self, ctx: SyncContext) -> SyncResult:
        profile = ctx.config.get("profile", "work")
        now = ctx.now.astimezone(UTC)
        if not ctx.cursor.get("seeded"):
            items = _seed_items(profile, now)
            return SyncResult(items=items, next_cursor={"seeded": True, "manual_sequence": 0})

        sequence = int(ctx.cursor.get("manual_sequence", 0)) + 1
        item = _followup_item(profile, sequence, now)
        return SyncResult(items=[item], next_cursor={"seeded": True, "manual_sequence": sequence})


class _Items:
    def __init__(self, now: datetime) -> None:
        self.now = now
        self.items: list[RawEnvelope] = []

    def add(self, **kwargs: Any) -> None:
        kwargs.setdefault("occurred_at", self.now)
        kwargs.setdefault("extra", {})
        kwargs["extra"].setdefault("demo", True)
        self.items.append(_envelope(NormalizedItem(**kwargs)))


def _seed_items(profile: str, now: datetime) -> list[RawEnvelope]:
    b = _Items(now)
    if profile == "personal":
        _seed_personal(b, now)
    else:
        _seed_work(b, now)
    return b.items


def _seed_work(b: _Items, now: datetime) -> None:
    tz = ZoneInfo("Asia/Yekaterinburg")
    local_now = now.astimezone(tz)
    tomorrow_local = (local_now + timedelta(days=1)).date()
    due_soon = local_now.replace(minute=0, second=0, microsecond=0) + timedelta(hours=3)

    b.add(
        event_type="email.received",
        dedupe_key="demo-work-email-client",
        remote_type="email_message",
        remote_id="demo-work-msg-client",
        remote_version="1",
        subject="Ответ по переносу серверов",
        preview="Анна подтвердила окно работ в четверг и просит прислать финальный план миграции.",
        body=(
            "Здравствуйте!\n\n"
            "Подтверждаю окно работ в четверг с 22:00 до 02:00. Пришлите, пожалуйста, финальный план "
            "миграции и список контактных лиц со стороны сопровождения.\n\n"
            "С уважением,\nАнна Смирнова\nООО «Северный ветер»"
        ),
        actor_name="Анна Смирнова",
        occurred_at=now - timedelta(minutes=42),
        group_key="email:demo-work-migration",
        priority="high",
        priority_reasons=["Ожидаемый ответ по активному проекту", "Отправитель отмечен как клиент"],
    )
    task = TaskUpsert(
        external_id="demo-work-task-101",
        title="Перенос серверов SYNODA",
        description="Согласовать окно работ и финальный план миграции с командой сопровождения.",
        status="in_progress",
        due_at=now + timedelta(days=1, hours=2),
        owner_name="Вы",
        priority="high",
    )
    b.add(
        event_type="task.updated",
        dedupe_key="demo-work-task-101-updated",
        remote_type="task",
        remote_id="demo-work-task-101",
        remote_version="2",
        subject="Перенос серверов SYNODA: срок завтра",
        preview="Задача в работе. Осталось согласовать финальный план миграции.",
        body="Задача «Перенос серверов SYNODA» обновлена. Срок выполнения — завтра.",
        actor_name="Вы",
        occurred_at=now - timedelta(hours=3),
        group_key="task:demo-work-task-101",
        priority="high",
        priority_reasons=["Срок задачи истекает менее чем через 36 часов"],
        task=task.model_dump(mode="json"),
    )
    b.add(
        event_type="task.comment",
        dedupe_key="demo-work-task-comment-1",
        remote_type="task_comment",
        remote_id="demo-work-comment-1",
        subject="Михаил прокомментировал «Перенос серверов SYNODA»",
        preview="Резервные копии проверены — можно переходить к миграции.",
        body="Михаил Петров: «Проверил резервные копии, восстановление на тестовом стенде прошло успешно».",
        actor_name="Михаил Петров",
        occurred_at=now - timedelta(minutes=18),
        group_key="task:demo-work-task-101",
        priority="normal",
        priority_reasons=["Новый комментарий к задаче"],
        task=task.model_dump(mode="json"),
    )
    b.add(
        event_type="oncall.alert",
        dedupe_key="demo-work-alert-prod-db",
        remote_type="monitoring_alert",
        remote_id="demo-work-alert-prod-db-cpu",
        remote_version="1",
        subject="CPU на prod-db-01 выше 95%",
        preview="Критическая нагрузка на основной сервер базы данных продолжается более 5 минут.",
        body="Хост prod-db-01 · сервис PostgreSQL · CPU utilization 96.4% · длительность 7 минут.",
        actor_name="Мониторинг",
        occurred_at=now - timedelta(minutes=7),
        group_key="monitor:prod-db-01:cpu",
        priority="critical",
        priority_reasons=["Аварийный сигнал из доверенного источника мониторинга"],
    )
    b.add(
        event_type="task.updated",
        dedupe_key="demo-work-task-102-created",
        remote_type="task",
        remote_id="demo-work-task-102",
        remote_version="1",
        subject="Проверить доступность резервного канала",
        preview="Плановая проверка резервного канала связи. Срок — сегодня.",
        body="Убедиться, что резервный канал поднимается менее чем за 5 минут и передать результат в сопровождение.",
        actor_name="Вы",
        occurred_at=now - timedelta(hours=1),
        group_key="task:demo-work-task-102",
        priority="high",
        priority_reasons=["Срок истекает сегодня"],
        task=TaskUpsert(
            external_id="demo-work-task-102",
            title="Проверить доступность резервного канала",
            description="Убедиться, что резервный канал поднимается менее чем за 5 минут.",
            status="todo",
            due_at=due_soon,
            owner_name="Вы",
            priority="high",
        ).model_dump(mode="json"),
    )
    b.add(
        event_type="calendar.updated",
        dedupe_key="demo-work-calendar-sync",
        remote_type="calendar_event",
        remote_id="demo-work-cal-1",
        subject="Созвон с командой сопровождения",
        preview="Обсуждение плана миграции и окна работ. Сегодня, 16:00–16:45.",
        body="Созвон с Анной Смирновой и командой сопровождения. Подключение — по ссылке из календаря.",
        actor_name="Календарь",
        occurred_at=now - timedelta(minutes=50),
        group_key="calendar:demo-work-cal-1",
        priority="normal",
        calendar=CalendarUpsert(
            external_id="demo-work-cal-1",
            title="Созвон с командой сопровождения",
            description="Обсуждение плана миграции и окна работ.",
            location="Онлайн",
            start_at=now + timedelta(hours=2),
            end_at=now + timedelta(hours=2, minutes=45),
            timezone="Asia/Yekaterinburg",
            status="confirmed",
        ).model_dump(mode="json"),
    )
    b.add(
        event_type="email.received",
        dedupe_key="demo-work-digest",
        remote_type="email_message",
        remote_id="demo-work-digest",
        subject="Отраслевой дайджест недели",
        preview="Подборка материалов об инфраструктуре, резервном копировании и наблюдаемости.",
        body="Еженедельная рассылка с подборкой отраслевых материалов. Выпуск № 51.",
        actor_name="Дайджест «Инфраструктура»",
        occurred_at=now - timedelta(hours=4),
        group_key="digest:infra-weekly",
        priority="low",
        priority_reasons=["Массовая рассылка"],
    )
    b.add(
        event_type="email.received",
        dedupe_key="demo-work-invoice",
        remote_type="email_message",
        remote_id="demo-work-invoice-51",
        subject="Счёт № 51 за сопровождение инфраструктуры",
        preview="Счёт за декабрь. Оплата до конца следующей недели.",
        body="Во вложении счёт на сопровождение инфраструктуры за декабрь.",
        actor_name="Бухгалтерия «Вектор»",
        occurred_at=now - timedelta(hours=6),
        group_key="billing:invoice-51",
        priority="normal",
        priority_reasons=["Срок оплаты на следующей неделе"],
        extra={"metadata": {"requires_response": False}},
    )
    # Reference variables kept explicit to make the demo timeline relative to local time.
    _ = tomorrow_local


def _seed_personal(b: _Items, now: datetime) -> None:
    tz = ZoneInfo("Asia/Yekaterinburg")
    local_now = now.astimezone(tz)
    tomorrow = local_now + timedelta(days=1)
    dental = datetime.combine(tomorrow.date(), time(10, 30), tzinfo=tz)
    b.add(
        event_type="email.received",
        dedupe_key="demo-personal-clinic",
        remote_type="email_message",
        remote_id="demo-personal-clinic-1",
        subject="Напоминание о приёме у стоматолога",
        preview="Завтра в 10:30 ждём вас в клинике «Белый зуб». Приём длится 45 минут.",
        body="Напоминаем о приёме 21 декабря в 10:30. Пожалуйста, возьмите с собой полис.",
        actor_name="Клиника «Белый зуб»",
        occurred_at=now - timedelta(hours=2),
        group_key="email:demo-personal-clinic",
        priority="high",
        priority_reasons=["Срок наступает в ближайшие 24 часа"],
    )
    b.add(
        event_type="calendar.updated",
        dedupe_key="demo-personal-calendar-dental",
        remote_type="calendar_event",
        remote_id="demo-personal-cal-1",
        subject="Приём у стоматолога",
        preview="Клиника «Белый зуб», завтра в 10:30.",
        body="Плановый осмотр и профессиональная чистка.",
        actor_name="Личный календарь",
        occurred_at=now - timedelta(days=1),
        group_key="calendar:demo-personal-cal-1",
        priority="normal",
        calendar=CalendarUpsert(
            external_id="demo-personal-cal-1",
            title="Приём у стоматолога",
            description="Плановый осмотр и профессиональная чистка.",
            location="Клиника «Белый зуб»",
            start_at=dental.astimezone(UTC),
            end_at=(dental + timedelta(minutes=45)).astimezone(UTC),
            timezone="Asia/Yekaterinburg",
            status="confirmed",
        ).model_dump(mode="json"),
    )
    b.add(
        event_type="task.updated",
        dedupe_key="demo-personal-task-insurance",
        remote_type="task",
        remote_id="demo-personal-task-1",
        subject="Продлить полис ОСАГО",
        preview="Страховка действует ещё 12 дней. Пора сравнить предложения.",
        body="Проверить предложения и продлить полис до окончания срока действия.",
        actor_name="Вы",
        occurred_at=now - timedelta(hours=5),
        group_key="task:demo-personal-task-1",
        priority="normal",
        priority_reasons=["Приближается личный срок"],
        task=TaskUpsert(
            external_id="demo-personal-task-1",
            title="Продлить полис ОСАГО",
            description="Проверить предложения и продлить полис до окончания срока действия.",
            status="todo",
            due_at=now + timedelta(days=12),
            owner_name="Вы",
            priority="normal",
        ).model_dump(mode="json"),
    )
    b.add(
        event_type="task.updated",
        dedupe_key="demo-personal-task-checkup",
        remote_type="task",
        remote_id="demo-personal-task-2",
        subject="Записаться на ежегодный медосмотр",
        preview="Напоминание о ежегодной диспансеризации.",
        body="Выбрать удобную дату и записаться в поликлинике.",
        actor_name="Вы",
        occurred_at=now - timedelta(days=1, hours=2),
        group_key="task:demo-personal-task-2",
        priority="normal",
        task=TaskUpsert(
            external_id="demo-personal-task-2",
            title="Записаться на ежегодный медосмотр",
            description="Выбрать удобную дату и записаться в поликлинике.",
            status="todo",
            due_at=now + timedelta(days=5),
            owner_name="Вы",
            priority="normal",
        ).model_dump(mode="json"),
    )
    b.add(
        event_type="email.received",
        dedupe_key="demo-personal-utilities",
        remote_type="email_message",
        remote_id="demo-personal-utilities-1",
        subject="Квитанция за коммунальные услуги",
        preview="Начислено 6 420 ₽. Срок оплаты — до 25 декабря.",
        body="Квитанция за ноябрь. Оплатить до 25 декабря без комиссии.",
        actor_name="ЕРИЦ",
        occurred_at=now - timedelta(hours=8),
        group_key="billing:demo-personal-utilities",
        priority="low",
        priority_reasons=["Регулярный платёж"],
    )


def _followup_item(profile: str, sequence: int, now: datetime) -> RawEnvelope:
    if profile == "personal":
        subject = "Новое письмо из личного пространства"
        preview = "Демо-событие добавлено ручной синхронизацией. Проверьте ленту и уведомления."
    else:
        subject = "Обновление от поставщика: вопрос решён"
        preview = "Демо-событие добавлено ручной синхронизацией. Проверьте правила и уведомления."
    return _envelope(
        NormalizedItem(
            event_type="email.received",
            dedupe_key=f"demo-followup-{profile}-{sequence}",
            remote_type="email_message",
            remote_id=f"demo-followup-{profile}-{sequence}",
            subject=subject,
            preview=preview,
            body=preview,
            actor_name="Демо-источник",
            occurred_at=now,
            group_key=f"demo-followup-{profile}",
            priority="normal",
            priority_reasons=["Синтетическое событие демо-источника"],
            extra={"demo": True, "sequence": sequence},
        )
    )
