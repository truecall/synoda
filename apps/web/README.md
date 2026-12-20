# SYNODA — веб-клиент

Русскоязычный React PWA-клиент SYNODA: спокойный «редакционный» командный центр с почтовым потоком, календарём, задачами, агентом, согласованиями, наблюдениями, памятью и интеграциями. Работает с реальным API по same-origin `/api/v1`; backend не требуется изменять.

## Стек

- Vite 8, React 19, TypeScript 5.9 (strict), React Router 7, TanStack Query 5
- `lucide-react` для иконок
- Локально упакованные вариативные шрифты Manrope и Unbounded (`@fontsource-variable/*`), без внешних CDN
- Собственная дизайн-система на CSS-переменных: тёплая бумажная светлая тема и глубокий лесной тёмный вариант, системная тема, `prefers-reduced-motion`
- Vitest для юнит-тестов утилит

## Команды

Требуется Node 24+ и npm 11+.

```bash
npm install          # зависимости зафиксированы в package-lock.json
npm run dev          # Vite dev server; /api проксируется на http://127.0.0.1:8780
npm run typecheck    # tsc --noEmit (strict)
npm run lint         # tsc --noEmit (отдельный ESLint не подключён)
npm test             # Vitest: утилиты дат, приоритетов, задач, календаря и цитат
npm run build        # typecheck + production-сборка в dist/
npm run preview      # локальный просмотр production-сборки
```

Для локального превью запустите backend SYNODA на `127.0.0.1:8780` и `npm run dev`. В production Caddy отдаёт статику и проксирует `/api` на backend того же origin.

## Структура

```text
apps/web/
├─ public/
│  ├─ manifest.webmanifest      # PWA-манифест
│  ├─ sw.js                     # service worker: только app shell и статика, никогда /api/*
│  └─ icons/                    # 192/512, maskable 512, apple-touch 180
├─ src/
│  ├─ app/                      # Auth/Theme/Workspace providers, AppShell, Topbar, SidebarNav,
│  │                            # WorkspaceSwitcher, SSE-хук, pageMeta, queryClient
│  ├─ components/               # UI-кит: Button, Badge, Field, Modal, Drawer, ConfirmDialog,
│  │                            # ToastProvider, EmptyState, ErrorBoundary, Logo, ThemeQuickToggle…
│  ├─ features/
│  │  ├─ events/                # EventCard, EventDrawer, SnoozeMenu, useEventActions
│  │  ├─ tasks/                 # TaskModal, TaskRow
│  │  ├─ approvals/             # ApprovalCard, ComposeEmailModal
│  │  ├─ observations/          # ObservationCreateModal
│  │  ├─ memory/                # MemoryFormModal, MemoryHistory
│  │  ├─ integrations/          # ConnectIntegrationModal, ReauthorizeModal, WebhookSecretModal, ConnectorFields
│  │  ├─ settings/              # секции настроек, AI provider manager/form, aiConfig и settingsUtils
│  │  ├─ notifications/         # NotificationsBell
│  │  ├─ search/                # GlobalSearch (Ctrl/Cmd+K)
│  │  └─ workspaces/            # WorkspaceCreateModal, NoWorkspaceState
│  ├─ lib/                      # api-клиент, типы контракта, даты/таймзоны, группировка задач,
│  │                            # раскладка календаря, цитаты, метки, хуки; *.test.ts
│  ├─ pages/                    # Login, Dashboard, Inbox, Calendar, Tasks, Assistant, Approvals,
│  │                            # Observations, Memory, Integrations, Settings, NotFound
│  ├─ styles/                   # tokens, base, components, layout, pages, login, settings, responsive
│  ├─ App.tsx                   # защищённые маршруты, lazy-загрузка страниц, splash/ошибка bootstrapping
│  └─ main.tsx                  # провайдеры, шрифты, регистрация SW только в production
├─ index.html
├─ package.json / package-lock.json
├─ tsconfig.json
└─ vite.config.ts
```

## Ключевые решения

- **Сессия и CSRF.** Cookie-сессия (`credentials: 'same-origin'`). CSRF-токен хранится только в памяти и в кэше React Query; заголовок `X-CSRF-Token` автоматически добавляется ко всем небезопасным запросам, кроме `/auth/login`. После `POST /auth/change-password` токен из ответа сразу сохраняется, затем перезапрашивается `/me`.
- **Ошибки API.** Единый конверт `{error:{code,message,request_id,details}}` разбирается в `ApiError`; `details.fields` показываются в сообщениях форм. При 401 (кроме login и первичного `/me`) кэш запросов очищается, сессия сбрасывается и защищённый маршрут возвращает на `/login`.
- **Рабочие пространства.** Выбранный id хранится в `localStorage` (`synoda.workspace`), по умолчанию выбирается пространство `work`, иначе первое доступное. Все workspace-scoped запросы используют id из `WorkspaceProvider`; при переключении активные запросы инвалидируются и перезапрашиваются. Если пространств нет, страницы показывают понятное состояние с созданием пространства.
- **Тема.** Применяется через `data-theme` на `<html>`. Предпочтение до входа хранится в `localStorage` (`synoda.theme`), после входа источником истины становится `settings.theme` из `/me`. Переключение из шапки/настроек сразу применяет тему и сохраняет её через `PATCH /settings`.
- **SSE.** `useWorkspaceStream(workspaceId, queryClient)` открывает `EventSource('/api/v1/stream?workspace_id=…')` с cookie, игнорирует `ready`/`keepalive` и по любому изменению (default `message`, а также именованные события, включая `ai_settings.*`) с дебаунсом инвалидирует `dashboard`, `events`, `event`, `notifications`, `integrations`, `actions`, `tasks`, `calendar`, `observations`, `memories`, `memory-history`, `threads`, `thread`, `usage`, `search`, `weather`, `ai-settings`, `models`. Соединение закрывается при смене пространства/размонтировании.
- **PWA.** `manifest.webmanifest` + `sw.js`; SW кэширует только app shell, навигационный fallback и статические same-origin ассеты. Запросы `/api/*` (включая SSE) никогда не перехватываются и не кэшируются. Регистрация — только в production (`import.meta.env.PROD`).
- **Безопасный рендер.** Тексты событий, письма, память, сообщения ассистента и описания выводятся как текст (с сохранением переносов), без `dangerouslySetInnerHTML`. Цитаты `[event:<uuid>]` превращаются в кнопки «Источник» только если uuid есть в `source_refs`; остальные источники показываются отдельными кнопками под сообщением.
- **Доступность.** Семантические кнопки/ссылки/формы, подписи и `aria-label` у иконочных кнопок, `aria-pressed`/`aria-selected`/`aria-current`, видимый focus-visible, закрытие Modal/Drawer по Escape и клику по подложке, focus trap и возврат фокуса, блокировка прокрутки body, `aria-live` для тостов и загрузки, адаптация до 360px без горизонтальной прокрутки страницы.

## Что реализовано по экранам

- **`/login`** — сплит-лейаут с брендовой панелью, показ/скрытие пароля, состояния загрузки/ошибки, редирект уже аутентифицированного пользователя.
- **`/`** — приветствие по времени пользователя, живые часы и длинная русская дата, погода только при `available`, hero-сводка, «Требует внимания», лента, правая колонка «Ближайшее» / агент / здоровье источников.
- **`/inbox`** — вкладки статусов, фильтры приоритетов, источника и серверный поиск, cursor-пагинация с дедупликацией, карточки событий с быстрыми действиями, deep-link `?event=<id>`, полноэкранный drawer на мобильных.
- **`/calendar`** — неделя пн–вс в часовом поясе пользователя, часовая сетка, колонки пересекающихся событий, all-day ряд, линия текущего времени, модалка события, agenda-фолбэк на узких экранах.
- **`/tasks`** — открытые/выполненные/все, группы «Просрочено / Сегодня / Скоро / Позже / Без срока», внешние задачи «Только чтение», локальные с checkbox, создание/редактирование/удаление, `datetime-local` ↔ ISO в таймзоне пользователя.
- **`/assistant`** — двухпанельный чат, `?thread=<id>`, создание диалога, suggested prompts, цитаты-источники → EventDrawer, автоувеличение composer, Enter/Shift+Enter, «SYNODA думает…», inline-ошибка failed-run, баннеры 503/403/429 со ссылкой на настройки, статус модели.
- **`/approvals`** — вкладки «Ожидают»/«История», R2-карточки с каноническими аргументами письма, явное подтверждение отправки, отклонение с причиной, реконсиляция `unknown`/`executing`, форма «Подготовить письмо» только для подходящих IMAP-аккаунтов.
- **`/observations`** — фильтр по статусу, карточки с условиями/источниками/счётчиками/сроками, создание с валидацией «ключевые слова или типы событий», пауза/возобновление/удаление.
- **`/memory`** — «Что агент знает», фильтры по типу и статусу, уверенность, версия, `include_in_ai`, подтверждение/архивирование, создание/редактирование/удаление, история предыдущих версий.
- **`/integrations`** — карточки со статусами и ошибками, sync/pause/resume/reauthorize/rotate/delete (с чекбоксом удаления локальных копий), мастер подключения с динамическими полями (включая `textarea` и `hint` для MCP JSON-полей), разбиение на `config`/`credentials`, one-time секрет webhook. Новые коннекторы `mcp` (Streamable HTTP; stdio через mcp-proxy) и `telegram` (токен @BotFather) приходят из `/integrations/connectors` и отображаются тем же мастером. После изменений интеграций инвалидируются также `models` и `me`, поэтому статус Telegram в настройках обновляется сразу.
- **`/settings`** — секции «Профиль», «Оформление», «Уведомления», «Погода», «ИИ и приватность», «Данные»; профиль/таймзона, тема, тихие часы/сводки/лимит/Telegram, координаты погоды, менеджер ИИ-провайдеров (глобальные шаблоны, добавление/редактирование/удаление, проверка подключения, роли основной/резервный, сброс маршрутов, источник `сохранённые провайдеры`/`переменные окружения`, цены за токены), политика внешнего ИИ и фоновая аналитика выбранного пространства, usage-карточки и `by_model`, экспорт JSON, `retention_days`, смена пароля с обработкой ротации CSRF.
- **Глобально** — Ctrl/Cmd+K поиск с дебаунсом 250 мс и группировкой, bell-поповер уведомлений с переходом к событию, тосты, ErrorBoundary, 404, скелетоны/ошибки/пустые состояния, мобильный drawer и фиксированная нижняя навигация.

## Осознанно не реализовано / ограничения

- Регистрация, восстановление пароля, создание встреч и голосовой ввод не входят в задачу и UI.
- Переименование/удаление диалогов ассистента не делались (в контракте нет соответствующих эндпоинтов); история диалогов доступна для чтения.
- Web Push и установка через нативный prompt не реализованы; PWA ограничена манифестом, иконками и service worker.
- Редактирование наблюдений и изменение типа записи памяти не предусмотрены (тип памяти задаётся при создании; для изменения доступны ключ, содержание, уверенность, статус, `include_in_ai`).
- Профиль/тема/погода и остальные настройки сохраняются через `PATCH /settings`; часовые пояса предлагаются списком с текущим значением, добавленным даже если его нет в списке.
- В production-сборке Vite выводит один крупный vendor-чанк (React, Router, Query, иконки); предупреждение о размере отключено намеренно (`chunkSizeWarningLimit`), страницы при этом лениво разбиты по маршрутам.
- Ручная проверка выполнялась на моковом API, повторяющем контракт; реальный backend и реальная отправка писем в рамках этой задачи не поднимались. Ошибки сети/401/валидации обрабатываются по контракту.
- Настройки ИИ-провайдеров и маршрутов глобальны (общие для всех пространств). Переменные окружения `SYNODA_AI_*` по-прежнему поддерживаются как источник маршрутов, если среди сохранённых провайдеров не назначены роли; интерфейс показывает источник и не удаляет env-конфигурацию.
- Прямых коннекторов Slack/WhatsApp/Discord нет: для них используется универсальный webhook, MCP или интеграционный слой провайдера. В интерфейсе обещаны только фактически доступные Telegram-бот, MCP и существующие коннекторы.
