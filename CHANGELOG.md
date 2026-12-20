# Changelog

Формат основан на Keep a Changelog; версии — SemVer.

## [Unreleased]

### Added

- `infra/bootstrap.sh` — запуск одной командой на пустом Debian 13: установка базовых пакетов, клонирование/обновление репозитория в `/opt/synoda` и передача в `infra/deploy.sh`.
- `deploy.sh` автоматически создаёт swap 2 ГБ на серверах с RAM ≤ 6 ГБ, если активного swap ещё нет (`SYNODA_CREATE_SWAP=auto|false`, `SYNODA_SWAP_SIZE_MB`).
- Настройка ИИ-провайдеров из веб-интерфейса: CRUD, primary/fallback, проверка соединения, индивидуальные цены, 14 шаблонов (OpenAI, Anthropic Claude, Google Gemini, DeepSeek, OpenRouter, Groq, Mistral AI, xAI, Together AI, Ollama, LM Studio, vLLM и custom). Ключи шифруются в таблице `ai_providers` (миграция `0002_ai_providers`); env-маршруты сохранены как fallback.
- Нативный адаптер Anthropic Messages API (`/messages`) с преобразованием системных сообщений, `tools`, `tool_use` и `tool_result`; модельный gateway выбирает протокол по провайдеру.
- MCP-коннектор `mcp`: чтение задач по Streamable HTTP (JSON-RPC 2.0, SSE-ответы, `Mcp-Session-Id`, `tools/list`/`tools/call`), авторизация Bearer/собственным заголовком, автовыбор инструмента, `result_path`, `field_map`, дедупликация и upsert задач.
- Telegram-коннектор `telegram`: подключение бота через интерфейс, `getUpdates` (message/edited_message/channel_post), фильтр `allowed_chat_ids`, курсор без дублей, входящие события `chat.message`; тот же токен используется для исходящих уведомлений.

### Fixed

- `deploy.sh`: при первой установке сгенерированный `infra/.env` теперь загружается до проверки `POSTGRES_PASSWORD`; ранее скрипт ошибочно сообщал, что переменная не задана, и завершался.

## [0.1.0] — 2026-12-20

### Added

- Self-hosted командный центр SYNODA: пространства «Работа»/«Личное», главная, входящие, задачи, календарь, полнотекстовый поиск, SSE, PWA-интерфейс на русском.
- Аутентификация владельца: Argon2id, серверные сессии, CSRF, блокировка после неудачных входов, смена пароля, аудит.
- Durable ingestion: raw inbox, PostgreSQL jobs, outbox, dedupe, retry/backoff, dead-letter, single-leader scheduler.
- Коннекторы: demo, подписанный webhook (HMAC-SHA256), IMAP read-only, Bitrix24 read-only задачи/комментарии, ICS-календарь с повторами.
- Правила приоритета, наблюдения, cooldown уведомлений, тихие часы, дневной лимит, критическое исключение, утренние/вечерние сводки, Telegram-уведомления (исходящие).
- Агент: OpenAI-compatible primary/fallback, контекст workspace, read-only инструменты, подготовка email-заявки, цитаты, usage/стоимость/дневной лимит, понятные ошибки без влияния на хаб.
- Opt-in фоновый анализ high/critical событий: структурированный JSON, один retry при ошибке схемы, ограниченное повышение приоритета, сохранение объяснения; critical не понижается, предложения не исполняются автоматически.
- Память с версионированием и исключением из AI-контекста.
- Центр согласований R2 `email.send`: immutable args, срок, явное подтверждение, unknown/reconciliation, защита от повторов; SMTP-исполнитель.
- Экспорт workspace в JSON, метрики Prometheus, health probes, retention для raw/audit/jobs/outbox.
- Docker Compose, Caddy (TLS, CSP), non-root API, read-only rootfs, resource limits, deploy-скрипт Debian 13, systemd backup timer, backup/restore с `age`/`rclone` (опционально).
- GitHub Actions CI: backend тесты/lint, frontend typecheck/build, сборка образов; ADR и эксплуатационная документация.

### Known limitations

См. [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md). Ключевое: нет OIDC/MFA, автоматического извлечения обязательств, вложений, pgvector, MCP/браузера, Web Push/голоса, Google OAuth/CalDAV; живые IMAP/Bitrix24/ICS/SMTP требуют проверки на аккаунтах заказчика.
