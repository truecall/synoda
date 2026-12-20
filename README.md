# SYNODA

**Персональный командный центр и управляемый ИИ-ассистент. Self-hosted. Один владелец. Ваши данные — на вашем сервере.**

[![CI](https://github.com/truecall/synoda/actions/workflows/ci.yml/badge.svg)](https://github.com/truecall/synoda/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-1f6f5c.svg)](LICENSE)

SYNODA собирает письма, задачи, встречи и события мониторинга в одну спокойную ленту, объясняет приоритеты, напоминает о важном и даёт ассистента, который умеет искать по вашим данным, помнить предпочтения и готовить действия — но никогда не отправляет письмо без вашего явного подтверждения.

Ядро работает **без LLM**: отключённый или недоступный провайдер модели не мешает ленте, поиску, задачам, календарю и правилам. Модель можно сменить, не теряя историю, память и настройки.

> Реализация выполнена по [техническому заданию](docs/IMPLEMENTATION_STATUS.md) как рабочий срез v0.1. Полное соответствие ТЗ и известные ограничения честно перечислены в [IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md).

## Возможности

- **Главная-панорама:** приветствие, часы и дата в вашем часовом поясе, сводка правил, «Требует внимания» с объяснением причин, ближайшие встречи и дедлайны, лента.
- **Входящие:** фильтры по статусу, приоритету, источнику и тексту; курсорная пагинация; прочитано, отложить, архивировать, отметить важным; безопасный просмотр полного текста и переход к первоисточнику.
- **Календарь и задачи:** неделя/повестка, внешние задачи только для чтения и локальные задачи SYNODA; просрочки и сроки.
- **Интеграции:** demo-источник, подписанные webhook-события, почта IMAP (пароль приложения), задачи и комментарии Bitrix24, календарь ICS с повторами, **MCP-серверы задач** (Streamable HTTP) и **Telegram-бот** (входящие сообщения и уведомления). Статусы `active / paused / degraded / auth_required / disabled`, ручной sync, backoff, повторная авторизация, ротация webhook-секрета, удаление с выбором «оставить историю / удалить локальные копии».
- **Правила и уведомления:** приоритеты critical/high/normal/low с причинами; наблюдения по словам/типам/источникам с cooldown; тихие часы; дневной лимит; критическое исключение; утренняя/вечерняя сводка; центр уведомлений; Telegram-канал через подключённого бота (исходящие, без текста письма).
- **Ассистент:** настройка провайдеров прямо в веб-интерфейсе по шаблонам (OpenAI, Anthropic Claude, Google Gemini, DeepSeek, OpenRouter, Groq, Mistral, xAI, Together, Ollama, LM Studio, vLLM, custom), OpenAI-compatible и Anthropic Messages API, primary/fallback, проверка соединения, ключи шифруются в БД, контекст только выбранного workspace, read-only инструменты, ссылки на события, usage/стоимость/дневной лимит, понятные ошибки.
- **Фоновый анализ (opt-in):** для high/critical событий при включённом `ai_background_analysis` модель предлагает объяснение/уверенность и может повысить неоднозначное событие до high; critical не понижается, предложения и кандидаты в память не исполняются автоматически.
- **Память:** «что ассистент знает», ручное подтверждение/исправление/удаление, версии, исключение из AI-контекста, привязка к workspace.
- **Центр согласований:** R2-действие `email.send` через SMTP; неизменяемые аргументы и SHA-256; подтверждение конкретного черновика; отказ; истечение срока; состояние `unknown` и ручная сверка при неопределённом результате. Повторное подтверждение не отправляет письмо второй раз.
- **Платформа:** закрытый вход владельца, Argon2id, серверные сессии, CSRF, CSP, изоляция workspace, аудит, экспорт JSON, SSE, Prometheus-метрики, health probes, retention, резервное копирование и восстановление.
- **PWA:** React + TypeScript, русский интерфейс, светлая/тёмная тема, мобильная навигация, установка на устройство.

## Скриншоты

Скриншоты синтетического демо-пространства (светлая и тёмная тема, desktop и 360 px mobile) лежат в [`docs/screenshots/`](docs/screenshots/). Реальные данные заказчика в репозиторий не добавляются.

![Главная — светлая тема](docs/screenshots/02-dashboard-light.png)

Ещё скриншоты: [тёмная главная](docs/screenshots/03-dashboard-dark.png) · [входящие](docs/screenshots/05-inbox.png) · [карточка события](docs/screenshots/04-event-drawer.png) · [календарь](docs/screenshots/07-calendar.png) · [задачи](docs/screenshots/08-tasks.png) · [ассистент](docs/screenshots/09-assistant.png) · [интеграции](docs/screenshots/10-integrations.png) · [настройки ИИ](docs/screenshots/12-settings-ai.png) · [мобильная главная](docs/screenshots/13-mobile-dashboard.png) · [мобильная навигация](docs/screenshots/14-mobile-navigation.png)

## Быстрое развёртывание (Debian 13 + Docker)

Нужны: чистый сервер Debian 13, домен с A/AAAA-записью на сервер, открытые 80/443, root/sudo. На пустом сервере достаточно двух команд:

```bash
sudo apt-get update && sudo apt-get install -y curl
sudo bash -c "$(curl -fsSL https://raw.githubusercontent.com/truecall/synoda/main/infra/bootstrap.sh)"
```

`bootstrap.sh` установит git и базовые утилиты, склонирует репозиторий в `/opt/synoda` (при повторном запуске — обновит его) и передаст управление `infra/deploy.sh`. Скрипт развёртывания установит Docker Engine + Compose plugin из официального репозитория Docker для Debian, создаст swap 2 ГБ при RAM ≤ 6 ГБ (если swap ещё не активен), сгенерирует секреты и `infra/.env` (0600), запросит домен/владельца/пароль, соберёт контейнеры, применит миграции, создаст два демо-пространства, поднимет Caddy с автоматическим HTTPS и установит systemd-таймер ежедневного backup.

Вручную (если не хочется запускать bootstrap-скрипт):

```bash
sudo apt-get update && sudo apt-get install -y git
sudo git clone https://github.com/truecall/synoda.git /opt/synoda
cd /opt/synoda
sudo ./infra/deploy.sh
```

После запуска откройте `https://<ваш-домен>`, войдите под `SYNODA_BOOTSTRAP_EMAIL` и паролем из `infra/.env` (можно сменить в Настройках).

Пошагово, включая неинтерактивный режим, обновление, откат, backup/restore и troubleshooting: **[docs/operations/deploy.md](docs/operations/deploy.md)**.

### Что запускается

| Сервис | Назначение |
|---|---|
| `web` | Caddy 2.10: React PWA, TLS, CSP, reverse proxy `/api/*` с SSE |
| `api` | FastAPI: REST, auth, SSE, поиск; миграции и bootstrap при старте |
| `worker` | Durable jobs: нормализация, sync, outbox, уведомления |
| `scheduler` | Единственный лидер по advisory lock: sync, сводки, истечение заявок, retention |
| `db` | PostgreSQL 17.12, только внутренняя сеть, volume `pgdata` |

Образы: `python:3.13.18-slim`, `node:24.24-alpine`, `caddy:2.10.2-alpine`, `postgres:17.12-alpine`. API работает non-root, root filesystem read-only, capabilities не добавляются.

## Настройка ИИ (необязательно)

По умолчанию ИИ выключен. Откройте **Настройки → ИИ и приватность → Добавить провайдера**, выберите шаблон сервиса (OpenAI, Anthropic Claude, Google Gemini, DeepSeek, OpenRouter, Groq, Mistral, xAI, Together, Ollama, LM Studio, vLLM или custom), вставьте ключ и нажмите **Проверить соединение**. Доступ к серверу и правка `.env` не нужны. Legacy-настройка через `SYNODA_AI_*` в `infra/.env` тоже поддерживается (только OpenAI-compatible). Подробно: **[docs/operations/ai-setup.md](docs/operations/ai-setup.md)**.

Важно: внешний маршрут требует явного согласия для каждого workspace — **Настройки → ИИ и приватность → Разрешить внешние ИИ-модели**. Локальный маршрут (`location=local`) разрешён без этого флага. Ключи из интерфейса шифруются в PostgreSQL, ключи из env остаются в окружении; ни те, ни другие не возвращаются API и не попадают в промпт. Провайдеры из интерфейса имеют приоритет над env-маршрутами.

Новые коннекторы: [MCP-серверы задач](docs/connectors/mcp.md) и [Telegram-бот](docs/connectors/telegram.md).

## Архитектура

```text
Браузер ──HTTPS──► Caddy (web) ──/api──► FastAPI (api) ──► PostgreSQL (db)
                                  │             ▲
                                  └── статика   │ jobs/outbox
                                                │
                              worker (ingest, sync, rules, notifications)
                              scheduler (единственный лидер: sync/briefings/retention)
```

- Durable ingestion: webhook/poll → `raw_inbox` + job → нормализация → `events` + `outbox` → правила/уведомления → SSE.
- Очередь и outbox в PostgreSQL, без Redis/Celery (осознанное решение для масштаба одного владельца, см. ADR).
- Ассистент — ограниченный оркестратор с allowlist инструментов и модельным gateway (OpenAI-compatible + Anthropic Messages); не является источником истины и не имеет права на внешние записи без approval.

Подробнее: [docs/architecture/overview.md](docs/architecture/overview.md), [потоки и состояния](docs/architecture/flows.md), [ADR](docs/adr/).

## Локальная разработка

Нужны Python 3.12+ и [uv](https://docs.astral.sh/uv/), Node.js 24+, Docker (для PostgreSQL). В примерах — bash; на Windows используйте WSL/Git Bash.

```bash
# 1) PostgreSQL для разработки и тестов (порты 55440)
docker compose -f infra/compose.dev.yaml up -d

# 2) Backend
cd apps/api
uv sync --extra dev
export SYNODA_DATABASE_URL='postgresql+asyncpg://synoda:synoda@127.0.0.1:55440/synoda'
export SYNODA_ENVIRONMENT=development
export SYNODA_COOKIE_SECURE=false
export SYNODA_SECRET_KEY='dev-only-secret-change-me-0123456789abcdef'
export SYNODA_BOOTSTRAP_EMAIL='owner@example.com'
export SYNODA_BOOTSTRAP_PASSWORD='Correct-Horse-Battery-42'
export SYNODA_BOOTSTRAP_NAME='Алексей'
export SYNODA_PUBLIC_BASE_URL='http://127.0.0.1:8780'
uv run alembic upgrade head
uv run python -m synoda.bootstrap          # владелец + демо-пространства
uv run uvicorn synoda.main:app --host 127.0.0.1 --port 8780 --reload
# в отдельных терминалах (с теми же env):
# uv run python -m synoda.worker worker
# uv run python -m synoda.worker scheduler

# 3) Frontend (новый терминал)
cd apps/web
npm ci
npm run dev                                 # http://localhost:5173, proxy /api → 127.0.0.1:8780
```

Демо-логин: `owner@example.com` / `Correct-Horse-Battery-42` (создаётся вашим bootstrap; в production используйте другие значения). Локальный вход по HTTP работает только при `SYNODA_COOKIE_SECURE=false`.

### Тесты и качество

```bash
cd apps/api
uv run ruff check synoda tests
uv run ruff format --check synoda tests
SYNODA_TEST_DATABASE_URL='postgresql+asyncpg://synoda:synoda@127.0.0.1:55440/synoda_test' uv run pytest
uv run pytest --cov=synoda --cov-report=term-missing   # опционально

cd ../web
npm run lint && npm run typecheck && npm test && npm run build
```

CI (`.github/workflows/ci.yml`) запускает backend-тесты с PostgreSQL, проверяет обратимость миграций, frontend typecheck/tests/build и собирает оба Docker-образа. Сквозные UI-тесты Playwright в CI v0.1 не входят (см. статус реализации).

## Документация

| Документ | О чём |
|---|---|
| [IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md) | что реализовано/частично/не сделано, матрица приёмочных тестов, остаточные риски |
| [docs/architecture/overview.md](docs/architecture/overview.md) | архитектура, границы доверия, данные, агент, эксплуатация |
| [docs/architecture/flows.md](docs/architecture/flows.md) | состояния ingestion, retry, уведомлений, approvals, retention |
| [docs/adr/](docs/adr/) | решения: монолит+PostgreSQL, auth, runtime агента, политика AI, durable approvals |
| [docs/api/](docs/api/) | OpenAPI, UI-контракт API |
| [docs/operations/deploy.md](docs/operations/deploy.md) | Debian 13, обновление, откат, backup/restore, troubleshooting |
| [docs/operations/ai-setup.md](docs/operations/ai-setup.md) | подключение моделей в интерфейсе и через env, шаблоны провайдеров, приватность, лимиты |
| [docs/connectors/mcp.md](docs/connectors/mcp.md) · [docs/connectors/telegram.md](docs/connectors/telegram.md) | MCP-серверы задач и Telegram-бот: настройка, поля, ограничения |
| [docs/connector-sdk/README.md](docs/connector-sdk/README.md) | контракт коннектора, формат webhook, как добавить источник |
| [SECURITY.md](SECURITY.md) | модель безопасности, что сделать владельцу, ограничения |
| [CHANGELOG.md](CHANGELOG.md) | изменения версии 0.1.0 |

## Известные ограничения (кратко)

- Нет OIDC/MFA/TOTP, многопользовательских ролей и SaaS-функций.
- Нет автоматического извлечения обязательств, автоматического применения предложений памяти/правил, pgvector/embeddings; фоновый анализ ограничен opt-in классификацией high/critical событий.
- Вложения не сохраняются и не индексируются; нет knowledge base, MCP browser sandbox, голоса, Web Push, native-клиентов. MCP-коннектор читает только задачи через Streamable HTTP; stdio-MCP требует mcp-proxy.
- Календарь — ICS-подписка; Google Calendar OAuth и CalDAV не реализованы. Почта — IMAP с паролем приложения; Gmail OAuth/PubSub push не реализованы.
- Единственное внешнее write-действие — `email.send` (R2). Нет записи внешних задач/встреч/сообщений.
- IMAP/Bitrix24/ICS/SMTP/MCP/Telegram-коннекторы покрыты тестами и моками, но не проверялись на живых аккаунтах заказчика; проведите PoC перед production. Нативных коннекторов других мессенджеров (Slack, WhatsApp, Discord и т.п.) пока нет — только Telegram-бот и универсальный webhook.
- Автоматический тест восстановления backup и нагрузочные цели (100 тыс. событий / 20 событий/с) не выполнялись.

Полный перечень и остаточные риски: [docs/IMPLEMENTATION_STATUS.md](docs/IMPLEMENTATION_STATUS.md).

## Безопасность

Не коммитьте `infra/.env`, дампы и реальные переписки. Для сообщения об уязвимости используйте приватный канал GitHub Security владельца репозитория. См. [SECURITY.md](SECURITY.md).

## Лицензия

[MIT](LICENSE) © 2026 truecall
