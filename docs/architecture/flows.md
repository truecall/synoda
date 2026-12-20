# Состояния, транзакции и восстановление

## Приём

```
HTTP webhook / poll connector
  └─ insert_raw(): INSERT raw_inbox ON CONFLICT DO NOTHING RETURNING id
       └─ если вставлено: INSERT jobs(kind='process_raw')          [одна транзакция, commit]
process_raw:
  raw_inbox.processing_state: pending → processed | failed
  external_objects UPSERT по (source_account_id, remote_type, remote_id)
  tasks/calendar UPSERT при наличии
  events INSERT ... ON CONFLICT не дублируется (проверка + уникальный индекс)
  outbox(topic='event.created')                                  [одна транзакция, commit]
event.created:
  apply_event_rules() → наблюдения, повышение приоритета с причиной
  notifications: in_app/telegram + dedupe unique(channel, dedupe_key)
  events.processing_state: normalized → processed
  stream_changes INSERT                                          [одна транзакция, commit]
```

- **ACK только после commit.** При падении процесса до commit webhook не получит 202 и повторит доставку; после commit повторная доставка вернёт `{duplicate:true}`.
- **Raw inbox** очищается по `SYNODA_RAW_RETENTION_DAYS` (по умолчанию 7) только для `processed|failed`. Канонические события и Outbox не удаляются этой задачей.
- **Курсор** `sync_checkpoints` обновляется в той же транзакции, что и вставка raw-строк; если worker упадёт до commit, курсор не сдвинется.
- **Retries.** `jobs`: `queued → running → succeeded | queued (backoff) | dead_letter | failed`. Зависшие `running` старше 15 минут возвращаются в очередь. `outbox`: до 5 попыток, затем `failed`; ошибка не блокирует остальные записи.
- **Интеграции.**

| Условие | Статус | next_sync_at / next_retry_at |
|---|---|---|
| успешный sync | `active` | next_sync_at = now + interval |
| 401/403, истёкшие credentials/scope | `auth_required` | оба `NULL`; нужна повторная авторизация |
| 429/5xx/сеть | `degraded` | экспоненциальный backoff с jitter; `Retry-After` учитывается |
| постоянная ошибка конфигурации | `degraded` | `next_sync_at = NULL`, нужна правка/переподключение |
| пауза | `paused` | опрос остановлен |
| отключение | `disabled` | секреты удалены; история сохраняется или удаляется по выбору |

## Наблюдения и уведомления

- Совпадение: `keywords` (any/all, регистронезависимо) и/или `event_types`, опционально `sources` (тип коннектора). Пустое наблюдение не матчит ничего.
- При совпадении приоритет повышается максимум до `high`; `critical` не понижается. В `priority_reasons` добавляется причина со ссылкой на наблюдение, в `metadata.matched_observations` — ID.
- Уведомление о наблюдении дедуплицируется по бакету `cooldown_minutes` (для `cooldown_minutes=0` — по событию). Это защищает от лавины однотипных сигналов.
- Тихие часы вычисляются в IANA timezone пользователя; поддерживаются ночные и дневные интервалы. `critical` проходит, если включён `critical_bypass_quiet_hours`.
- Дневной лимит считается по локальному дню пользователя и касается только не-критических in-app event-уведомлений. Подавленные записи сохраняются со статусом `suppressed` для диагностики, но не показываются в центре уведомлений по умолчанию.
- Сводки: утренняя/вечерняя, по одной на локальный день и workspace; при пропуске формируется одна актуальная сводка после восстановления (catch-up), без пачки старых. В тексте указываются неполные/устаревшие интеграции.

## Действия и согласования

```
awaiting_approval ──approve──► executing ──успех──► succeeded
        │                         ├──явная ошибка SMTP──► failed
        │                         └──таймаут/обрыв после DATA──► unknown
        ├──reject──► rejected     unknown/executing ──reconcile──► succeeded | failed
        └──expires──► expired
```

- `approval_state` меняется на `executing` и коммитится **до** SMTP-вызова; `tool_executions` создаётся с уникальным `execution_key = action:<id>:v1`.
- Повторный `approve` для любого состояния, кроме `awaiting_approval`, возвращает `409 ACTION_NOT_PENDING`. Слепого повтора нет.
- `EmailSendError(uncertain=True)` (обрыв/таймаут после начала отправки, частичный отказ получателей) → `unknown`. Явные ошибки аутентификации/подключения/отказа до DATA → `failed`.
- Зависшие `executing` старше 10 минут scheduler переводит в `unknown` с записью в аудит.
- `unknown` закрывается только пользователем: «отправлено» → `succeeded`, «не отправлено» → `failed`. После `failed` новая попытка возможна только через новую заявку с новым подтверждением.
- `args_hash` пересчитывается при approval; изменение `canonical_args` после создания заявки даёт `409 ACTION_INTEGRITY_ERROR`.
- После restore скрипт переводит `executing` в `unknown`, а `running` jobs — в `queued`; awaiting-заявки требуют нового явного approve.

## Retention (реализовано)

| Данные | Политика по умолчанию | Кто чистит |
|---|---|---|
| `raw_inbox` processed/failed | 7 дней (`SYNODA_RAW_RETENTION_DAYS`) | scheduler, раз в тик |
| `audit_log` | 90 дней (`SYNODA_AUDIT_RETENTION_DAYS`) | scheduler |
| Завершённые `jobs` | 14 дней | scheduler |
| Завершённый `outbox` | 7 дней | scheduler |
| События, задачи, календарь, память | бессрочно до ручного удаления/экспорта | пользователь |

Поле `user_settings.retention_days` зарезервировано для будущей политики очистки событий; в v0.1 автоматическая очистка событий по нему не выполняется. Вложения не хранятся.
