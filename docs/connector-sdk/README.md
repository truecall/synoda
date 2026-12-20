# Connector SDK

Коннекторы — read-only адаптеры источников. Они не имеют права писать во внешние системы; единственная запись (SMTP-письмо) проходит через `services/actions.py` и подтверждение пользователя.

## Встроенные коннекторы

| type | Назначение | Проверка на живом сервисе |
|---|---|---|
| `demo` | Синтетические письма/задачи/календарь для знакомства | работает; данные добавляются bootstrap и ручным sync |
| `webhook` | Подписанные входящие события от мониторинга/автоматизаций | покрыт интеграционными тестами |
| `imap` | Чтение писем одного ящика (SSL/STARTTLS, пароль приложения), опционально SMTP для действий | парсер и валидация покрыты unit-тестами; живой IMAP не проверялся |
| `bitrix24` | Задачи, сроки, комментарии через входящий REST-webhook | преобразование и обработка ошибок покрыты кодом; живой портал не проверялся |
| `ics` | Календарь по закрытой ICS-ссылке, повторяющиеся события | разбор и повторы покрыты unit-тестами; живой фид не проверялся |
| `mcp` | Задачи из внешнего MCP-сервера (Streamable HTTP, `tools/list` + `tools/call`, read-only) | интеграционные тесты с моком MCP; живой сервер не проверялся, см. [mcp.md](../connectors/mcp.md) |
| `telegram` | Входящие сообщения через Telegram Bot API (`getUpdates`) и исходящие уведомления тем же ботом | интеграционные тесты с моком Bot API; живой бот не проверялся, см. [telegram.md](../connectors/telegram.md) |

> Перед production-подключением IMAP/Bitrix24/ICS/MCP/Telegram проведите PoC на тестовом аккаунте заказчика. У разных порталов/тарифов Bitrix24 набор методов и прав может отличаться. Для Gmail нужен пароль приложения и разрешённый IMAP; OAuth не реализован. Google Calendar OAuth и CalDAV в v0.1 не входят — используйте экспортируемую ICS-ссылку. MCP поддерживает только Streamable HTTP (stdio — через `mcp-proxy`) и только чтение задач; Telegram работает через polling-бота и не читает личные переписки других людей. Нативных коннекторов других мессенджеров пока нет.

## Контракт

Файлы: `apps/api/synoda/connectors/base.py`, `types.py`, `registry.py`.

```python
class Connector(ABC):
    info: ConnectorInfo

    def validate_connection(self, config: dict, credentials: dict) -> ConnectionResult:
        """Проверить формат без сети; вернуть очищенные config/credentials/scopes."""

    async def verify_connection(self, config: dict, credentials: dict) -> None:
        """Проверить доступность и права; ошибки — IntegrationError."""

    async def sync(self, ctx: SyncContext) -> SyncResult:
        """Вернуть ограниченную пачку RawEnvelope и следующий курсор."""
```

`SyncContext`: `account_id`, `workspace_id`, `connector_type`, `display_name`, `config`, расшифрованные `credentials`, `cursor`, `now`. Секреты передаются только сюда и не должны попадать в `SyncResult`, `extra`, сообщения ошибок или логи.

`SyncResult.items: list[RawEnvelope]`, где `RawEnvelope = {idempotency_key: str, normalized: NormalizedItem}`.

### NormalizedItem

```json
{
  "event_type": "task.updated",
  "dedupe_key": "bitrix:task:101:2026-12-20T09:00:00+00:00",
  "remote_type": "task",
  "remote_id": "101",
  "remote_version": "2026-12-20T09:00:00+00:00",
  "subject": "Задача: …",
  "preview": "…",
  "body": "…",
  "actor_name": "…",
  "occurred_at": "2026-12-20T09:00:00Z",
  "origin_url": "https://…",
  "group_key": "task:bitrix:101",
  "priority": "normal",
  "priority_reasons": ["…"],
  "extra": {"source": "bitrix24"},
  "task": null,
  "calendar": null
}
```

- `event_type` — `a.b` из `[a-z0-9_]+`, например `email.received`, `task.updated`, `task.comment`, `calendar.updated`, `oncall.alert`, `oncall.recovered`, `agent.suggestion`, `system.warning`.
- `dedupe_key` — семантический ключ изменения: тип объекта + внешний ID + версия/время изменения. Одинаковый текст разных писем не должен давать одинаковый ключ.
- `idempotency_key` отличает повторную доставку той же пачки; для polling обычно совпадает с `(account, stream, uid)` или `dedupe_key`. Уникален в рамках `source_account_id`.
- `task` — необязательный `TaskUpsert`: `{external_id,title,description,status:"todo|in_progress|done",due_at,owner_name,origin_url,priority}`.
- `calendar` — необязательный `CalendarUpsert`: `{external_id,title,description,location,start_at,end_at,timezone,all_day,status,recurrence_ref,origin_url}`.

`NormalizedItem` ограничивает длины, очищает NUL/CRLF, проверяет `origin_url` только как `http/https`; HTML не исполняется. Для IMAP HTML конвертируется в текст с игнорированием script/style и без загрузки внешних ресурсов. Вложения в v0.1 не сохраняются.

### Ошибки

Используйте `IntegrationError(code, message, retryable, auth_required, retry_after)`:

- `auth_required=True` — неверный пароль, недостаточно прав, истёк токен → интеграция `auth_required`, автоопрос прекращается;
- `retryable=True` — сеть, 429, 5xx → `degraded`, экспоненциальный backoff с `Retry-After`/jitter;
- иначе — `degraded`, автоматический retry не планируется до ручного sync/правки.

Сообщения ошибок не должны содержать токены, URL с секретом, тело письма или ответ сервера целиком.

## Как добавить коннектор

1. Создайте `apps/api/synoda/connectors/myconnector.py` с классом-наследником `Connector` и `ConnectorInfo` (поля UI-формы: `text`, `password`, `number`, `select`; `secret: true` — поле попадёт в credentials и не вернётся API).
2. Реализуйте `validate_connection` без сети. Проверьте схему URL, порт, диапазоны; неизвестные ключи лучше отклонять. Не логируйте значения.
3. Реализуйте `verify_connection` и `sync`. Ограничивайте выборку (`limit`, окно дат). Возвращайте следующий курсор только при успехе. Курсор должен быть JSON-сериализуемым; для IMAP учитывайте `UIDVALIDITY`.
4. Добавьте класс в `_CONNECTORS` в `registry.py`.
5. Напишите unit-тесты парсинга/валидации на синтетических данных без реальных секретов; при возможности — интеграционный тест с моком HTTP (`respx`) для 429/401/5xx.
6. Проверьте, что `sync_account()` корректно классифицирует ошибки и не пишет секреты в `last_error`/audit. Для новых записей во внешние системы **не** расширяйте коннектор: добавьте отдельный инструмент в `services/actions.py` с риском R2, схемой аргументов и явным согласованием.
7. Обновите `docs/IMPLEMENTATION_STATUS.md`, `CHANGELOG.md`, при необходимости — UI-форму подключения (она уже строится по `ConnectorInfo.fields` динамически).

## Вебхуки

Endpoint: `POST /api/v1/webhooks/webhook/{endpoint_id}`.

Заголовки:

```text
X-Synoda-Timestamp: <unix seconds>
X-Synoda-Signature: sha256=<hex hmac_sha256(secret, timestamp + "." + raw_body)>
X-Synoda-Delivery: <optional stable delivery id>
Content-Type: application/json
```

Секрет и URL создаются при добавлении webhook-интеграции и показываются один раз. Подпись действует ±300 секунд; повторы с тем же `X-Synoda-Delivery` (или `id`/`event_id` в теле) идемпотентны. Без `X-Synoda-Delivery` ключом становится SHA-256 тела. При паузе интеграции — `409 WEBHOOK_PAUSED`, после отключения endpoint недоступен (`404`).

Пример проверки на Python — `tests/helpers.py::sign_webhook`. В production передавайте `X-Synoda-Delivery` из вашей системы мониторинга, чтобы различать разные события с одинаковым телом.
