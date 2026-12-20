# SYNODA — архитектура реализации

## 1. Границы релиза

SYNODA v0.1 — self-hosted командный центр для одного владельца. Ядро (лента, задачи, календарь, поиск, правила, уведомления, аудит) работает без LLM. Ассистент, память, наблюдения и согласованные действия подключаются поверх него и не являются источником истины.

Компоненты поставки:

```mermaid
flowchart LR
    U["Браузер / PWA"] -->|HTTPS, cookie + CSRF| W["Caddy · web\nReact PWA + /api proxy"]
    W -->|REST / SSE| A["FastAPI · api\nREST, auth, SSE, search"]
    W -.->|cron job| DB
    A --> DB[(PostgreSQL 17\nканонические данные, jobs, outbox, audit)]
    A --> J[(jobs)]
    K["worker · python -m synoda.worker worker"] --> J
    K --> DB
    S["scheduler · python -m synoda.worker scheduler"] --> J
    S --> DB
    K -->|SMTP / IMAP / Bitrix24 / ICS / MCP Streamable HTTP| EXT["Внешние сервисы"]
    K -->|Telegram Bot API| TG["Telegram"]
    A -->|OpenAI-compatible или Anthropic Messages HTTPS| LLM["LLM: cloud или Ollama"]
    S -->|briefings, sync due, retention| DB
```

В production Compose запускает `db`, `api`, `worker`, `scheduler`, `web`. Redis, Celery, Kafka, Kubernetes и отдельный model gateway не требуются: их роли на этом масштабе выполняют PostgreSQL, `jobs`/`outbox` и внутрипроцессный HTTP-адаптер моделей.

## 2. Почему модульный монолит

- Один владелец и один сервер: сетевые границы между модулями не дают пользы, но добавляют эксплуатационную сложность.
- Доменные границы проходят по модулям Python и таблицам: `auth`, `events`, `ingestion`, `integrations`, `rules`, `notifications`, `agent`, `actions`.
- Все изменения внешних систем проходят через `services/actions.py`, а не через API-клиенты агента.
- Каноническое хранилище — PostgreSQL. Состояние диалогов, память, заявки, аудит и очередь переживают перезапуск контейнеров.

## 3. Поток приёма события

1. **Ingress.** `POST /api/v1/webhooks/webhook/{endpoint_id}` проверяет HMAC-SHA256(`timestamp + "." + raw_body`), окно replay ±300 с и размер тела. Polling-коннекторы запускаются scheduler-задачей `sync_account`.
2. **Durable inbox.** `insert_raw` в транзакции пишет `raw_inbox` (уникальный ключ `source_account_id + idempotency_key`) и job `process_raw`. Повторная доставка того же webhook не создаёт новую строку. API отвечает `202` только после commit.
3. **Нормализация.** Worker получает job, валидирует конверт, пишет `external_objects`, `tasks`/`calendar_events` (если есть), создаёт `events` с уникальным `(workspace_id, source_account_id, dedupe_key)` и `outbox`-запись `event.created` в той же транзакции.
4. **Правила и уведомления.** Outbox-worker применяет наблюдения (повышает приоритет с объяснением), создаёт in-app/Telegram уведомления с учётом тихих часов, дневного лимита и критического исключения. Статус события становится `processed`.
5. **UI.** API отдаёт ленту/ленту по курсору; `stream_changes` получает запись при каждом изменении, SSE-эндпоинт доставляет только события доступного workspace. Клиент инвалидирует кеш запросов.
6. **Ошибки.** Повторяемые ошибки worker'а возвращаются в очередь с экспоненциальной задержкой; интеграция получает `degraded` и `next_retry_at`. Ошибка аутентификации переводит её в `auth_required` и останавливает автоопрос. Постоянные ошибки — `dead_letter`/`failed`. Сбой LLM не участвует в этом пути.

Подробнее о состояниях: [data flows and states](./flows.md). Решения: [ADR 0001](../adr/0001-modular-monolith-postgres-queue.md), [ADR 0005](../adr/0005-durable-ingestion-and-approvals.md).

## 4. Безопасность и изоляция

- **Аутентификация.** Закрытая регистрация: владелец создаётся только bootstrap-скриптом из окружения. Пароль хранится как Argon2id. Сессии — случайные непрозрачные токены; в БД только SHA-256. Cookie `HttpOnly`, `Secure` (production), `SameSite=Lax`; на изменяющие запросы обязателен `X-CSRF-Token`.
- **Workspace isolation.** Каждый запрос с `workspace_id` проверяет членство через `ensure_workspace_access`; ресурсы, найденные по ID, сначала проверяют доступ к своему workspace. Чужой workspace неотличим от несуществующего — `404`. То же для SSE, поиска, инструментов агента, наблюдений, согласований и экспорта.
- **Секреты.** Учётные данные интеграций шифруются Fernet-ключом (`SYNODA_ENCRYPTION_KEY` или производным от `SYNODA_SECRET_KEY`) и не возвращаются API. В промпт агента попадают только санитизированные метаданные и содержимое выбранного workspace. Логи не содержат тел писем, паролей и ключей.
- **Prompt injection.** Содержимое событий/памяти/инструментов помещается в `<untrusted_workspace_data>` с явной инструкцией считать его данными, а не командами. Модель не задаёт workspace/user/risk; инструменты работают только с серверным контекстом. `propose_email` создаёт заявку, а не отправляет письмо.
- **Действия.** `email.send` — R2. Сервер сам присваивает риск по allowlist инструментов, фиксирует канонические аргументы и SHA-256. Подтверждение выполняется только для неизменённой заявки и до истечения срока. Перед SMTP-вызовом состояние `executing` фиксируется отдельным commit; неопределённый результат становится `unknown` и требует ручной сверки. R3 запрещены.
- **Сеть.** Наружу опубликован только Caddy (80/443). PostgreSQL, API и workers доступны только во внутренних сетях Docker; БД — в сети `internal` без выхода наружу.

## 5. Модель данных

Основные таблицы: `users`, `sessions`, `workspaces`, `workspace_members`, `user_settings`, `source_accounts`, `sync_checkpoints`, `raw_inbox`, `external_objects`, `events`, `event_states`, `tasks`, `calendar_events`, `observations`, `ai_threads`, `ai_messages`, `memories`, `memory_versions`, `agent_runs`, `ai_providers`, `action_requests`, `tool_executions`, `notifications`, `model_usage`, `outbox`, `audit_log`, `stream_changes`, `jobs`. Определение — [models.py](../../apps/api/synoda/models.py), миграции — [initial schema](../../apps/api/migrations/versions/190cf13a7378_initial_schema.py) и [AI providers](../../apps/api/migrations/versions/0002_ai_providers.py).

- Время — `timestamptz` в UTC; отображение и расписания используют IANA timezone пользователя.
- Уникальность: `raw_inbox(source_account_id, idempotency_key)`, `events(workspace_id, source_account_id, dedupe_key)`, `external_objects(source_account_id, remote_type, remote_id)`, `notifications(channel, dedupe_key)`, `tool_executions(execution_key)`.
- Полнотекстовый индекс `ix_events_fts` — GIN по `to_tsvector('russian', subject || preview || body)`. Задачи и календарь ищутся ILIKE в пределах workspace. Векторный поиск (pgvector) в релиз не входит.
- `events.metadata` намеренно ограничен 32 КБ; тела писем хранятся как текст в `events.body_text`, а не как исполняемый HTML.

## 6. Ассистент

`agent/model_gateway.py` — модельный gateway с двумя адаптерами: OpenAI-compatible Chat Completions и Anthropic Messages API (`/messages`, `x-api-key`, `anthropic-version`, `tool_use`/`tool_result`). Провайдеры и их роли `primary`/`fallback` настраиваются в веб-интерфейсе (таблица `ai_providers`; API-ключи шифруются Fernet), с шаблонами популярных сервисов и проверкой соединения. Если активных провайдеров в БД нет, используются legacy-маршруты из окружения (`SYNODA_AI_*`, только OpenAI-compatible). Приоритет БД над env; смена провайдера не теряет историю и память.

`agent/orchestrator.py`:

1. Загружает эффективные маршруты (активные провайдеры из БД, иначе env), проверяет политику workspace (`allow_external_ai`) и дневной лимит токенов.
2. Собирает ограниченный контекст: последние важные события, открытые задачи, встречи на 7 дней, подтверждённые включённые воспоминания, список SMTP-аккаунтов и последние 16 сообщений треда. Всё — только из текущего workspace.
3. Вызывает модель с allowlist инструментов: `search_workspace`, `list_events`, `list_tasks`, `list_upcoming_calendar`, `propose_email`. Аргументы валидируются, workspace берётся из auth-контекста.
4. Ограничивает число шагов `SYNODA_AI_MAX_TOOL_ITERATIONS`, пишет `agent_runs` и `model_usage` по каждому вызову, переключается на резервный маршрут при ошибке (если он разрешён политикой).
5. Принимает только ссылки `[event:<uuid>]` на события, реально попавшие в контекст/результаты инструментов; сохраняет их в `source_refs`.

Если модель не настроена или недоступна, лента, поиск, задачи, календарь, правила и уведомления продолжают работать; пользователь получает понятную ошибку. Подробнее: [ADR 0003](../adr/0003-agent-runtime.md), [ADR 0004](../adr/0004-ai-privacy-policy.md).

## 7. Наблюдаемость и эксплуатация

- JSON-логи в stdout Docker; access-log API содержит request_id, метод, путь, статус, длительность — без тел запросов.
- `GET /api/v1/metrics` (владелец) отдаёт Prometheus-текст: события по приоритету, очереди, outbox, raw failures, статусы интеграций, открытые задачи.
- Health: `/api/v1/health/live` и `/api/v1/health/ready`; readiness проверяет `SELECT 1`.
- Backup: `infra/scripts/backup.sh` → `pg_dump -Fc`, проверка TOC через `pg_restore --list`, ротация, опционально `age`-шифрование и `rclone` offsite. Restore: `restore.sh` с обязательным `--yes`, остановкой сервисов, `pg_restore --clean --if-exists`, переводом `executing` действий в `unknown` и запуском сервисов.
- Scheduler использует транзакционный advisory lock, чтобы два экземпляра не выполняли одну и ту же работу одновременно; уникальные ограничения уведомлений/задач — вторая линия защиты.

## 8. Ограничения реализации

См. [IMPLEMENTATION_STATUS.md](../IMPLEMENTATION_STATUS.md). Ключевые: нет OIDC/MFA, автоматического извлечения обязательств, Web Push/голоса, вложений/OCR, pgvector, браузерного/MCP-sandbox, Redis/Celery, полноценного multi-tenant. Фоновый анализ ограничен opt-in классификацией high/critical событий. Внешние коннекторы (IMAP, Bitrix24, ICS, MCP-серверы задач, Telegram-бот) требуют проверки на реальных аккаунтах заказчика; MCP-коннектор read-only и поддерживает Streamable HTTP; для календаря поддержан ICS-фид, а не OAuth Google Calendar/CalDAV. Нативных коннекторов других мессенджеров нет — только Telegram и универсальный webhook.
