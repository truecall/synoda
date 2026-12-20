# Подключение моделей ИИ

Ассистент SYNODA не привязан к одному вендору. Поддерживаются два протокола:

- **OpenAI-compatible Chat Completions** — `POST {base_url}/chat/completions` (OpenAI, DeepSeek, Google Gemini, OpenRouter, Groq, Mistral, xAI, Together, Ollama, LM Studio, vLLM, корпоративные gateway);
- **Anthropic Messages API** — `POST {base_url}/messages` (Anthropic Claude напрямую, без прокси).

Ассистент **необязателен**: без настроенного маршрута командный центр, поиск, задачи, календарь, правила и уведомления работают. Интерфейс покажет понятное состояние «ИИ не настроен».

## 1. Настройка в интерфейсе (рекомендуется)

Откройте **Настройки → ИИ и приватность → Провайдеры моделей → Добавить провайдера**. Доступ к серверу и правка `.env` не нужны.

1. Выберите шаблон: OpenAI, Anthropic Claude, Google Gemini, DeepSeek, OpenRouter, Groq, Mistral AI, xAI Grok, Together AI, Ollama, LM Studio, vLLM, «Другой OpenAI-compatible» или «Другой Anthropic-compatible».
2. Проверьте base URL и имя модели (подсказки моделей можно свободно перепечатать — провайдеры обновляют линейки).
3. Вставьте API-ключ. После сохранения ключ зашифрован в PostgreSQL и больше не возвращается API и не отображается в интерфейсе.
4. Нажмите **Сохранить**, затем **Проверить соединение**. SYNODA отправит минимальный тестовый запрос и покажет результат, HTTP-ошибку или таймаут без раскрытия ключа.
5. Назначьте роли **Основной** и **Резервный** (или оставьте провайдера сохранённым без роли).
6. Для внешнего провайдера включите **Разрешить внешние ИИ-модели** в политике нужного пространства. Локальные провайдеры (`location=local`) работают без этого разрешения.

Новые провайдеры из интерфейса хранятся в таблице `ai_providers` и имеют приоритет над маршрутами из переменных окружения. Если в базе нет активного (primary/fallback) провайдера, SYNODA использует старую конфигурацию из `infra/.env`. Настройки ИИ глобальны для сервера; разрешение на внешнюю отправку и дневной лимит остаются на уровне workspace/пользователя.

## 2. Шаблоны и протоколы

| Шаблон | Протокол | Базовый URL | Ключ |
|---|---|---|---|
| OpenAI | OpenAI-compatible | `https://api.openai.com/v1` | обязателен |
| Anthropic Claude | Anthropic Messages | `https://api.anthropic.com/v1` | обязателен |
| Google Gemini | OpenAI-compatible | `https://generativelanguage.googleapis.com/v1beta/openai` | обязателен |
| DeepSeek | OpenAI-compatible | `https://api.deepseek.com/v1` | обязателен |
| OpenRouter | OpenAI-compatible | `https://openrouter.ai/api/v1` | обязателен |
| Groq | OpenAI-compatible | `https://api.groq.com/openai/v1` | обязателен |
| Mistral AI | OpenAI-compatible | `https://api.mistral.ai/v1` | обязателен |
| xAI Grok | OpenAI-compatible | `https://api.x.ai/v1` | обязателен |
| Together AI | OpenAI-compatible | `https://api.together.xyz/v1` | обязателен |
| Ollama | OpenAI-compatible | `http://host.docker.internal:11434/v1` | не нужен |
| LM Studio | OpenAI-compatible | `http://host.docker.internal:1234/v1` | не нужен |
| vLLM | OpenAI-compatible | `http://host.docker.internal:8000/v1` | зависит от запуска |
| Другой OpenAI-compatible | OpenAI-compatible | задаётся вручную | если требует сервер |
| Другой Anthropic-compatible | Anthropic Messages | задаётся вручную | если требует сервер |

Имена моделей в шаблонах — редактируемые примеры. Всегда сверяйтесь с кабинетом провайдера. Для Anthropic API приложение отправляет `x-api-key` и `anthropic-version: 2023-06-01`; для OpenAI-compatible — `Authorization: Bearer <key>`.

> Для работы инструментов ассистента (поиск событий/задач, календарь, подготовка черновика письма) модель должна поддерживать tool/function calling. Если совместимый backend отклоняет инструменты, SYNODA попробует ответить по вложенному контексту без их вызова. Нативный Anthropic-адаптер преобразует `tools/tool_use/tool_result` автоматически.

## 3. Резервная конфигурация через `.env` (legacy)

Переменные окружения остаются поддержанными для автоматизации. Добавьте в `infra/.env` (права 600) и перезапустите `api`, `worker`, `scheduler`:

```dotenv
SYNODA_AI_ENABLED=true
SYNODA_AI_PROVIDER_LABEL='Основной провайдер'
SYNODA_AI_BASE_URL='https://provider.example.com/v1'
SYNODA_AI_API_KEY='...'
SYNODA_AI_MODEL='provider-model-name'
SYNODA_AI_LOCATION=external

# Необязательный резервный маршрут
SYNODA_AI_FALLBACK_LABEL='Локальный резерв'
SYNODA_AI_FALLBACK_BASE_URL='http://host.docker.internal:11434/v1'
SYNODA_AI_FALLBACK_API_KEY=
SYNODA_AI_FALLBACK_MODEL='qwen2.5:7b-instruct'
SYNODA_AI_FALLBACK_LOCATION=local

SYNODA_AI_TIMEOUT_SECONDS=60
SYNODA_AI_MAX_TOOL_ITERATIONS=4
SYNODA_AI_DAILY_TOKEN_LIMIT=200000
# Необязательные тарифы для оценки стоимости (USD за 1 млн токенов).
# SYNODA_AI_INPUT_COST_PER_MILLION=0.15
# SYNODA_AI_OUTPUT_COST_PER_MILLION=0.60
```

```bash
cd /opt/synoda
sudo docker compose --env-file infra/.env -f infra/compose.yaml up -d --force-recreate api worker scheduler
```

- Env-маршруты используют только OpenAI-compatible протокол; для Anthropic нужно задать провайдера в интерфейсе.
- `SYNODA_AI_ENABLED=false` выключает env-маршруты, но не провайдеров, добавленных в интерфейсе. Чтобы отключить ИИ полностью, снимите роли со всех провайдеров в интерфейсе (или не добавляйте их).
- `SYNODA_AI_BASE_URL` указывайте **с `/v1`**, если этого требует провайдер; приложение добавит `/chat/completions`.
- `SYNODA_AI_LOCATION=external` требует согласия для каждого workspace. По умолчанию рабочее пространство не отправляет данные наружу.
- Приложение не проверяет сетевую принадлежность URL: `location=local` — это заявление администратора. Не ставьте `local` для облачного URL.

Если включены и env-, и интерфейсные маршруты, действуют интерфейсные. Для env-маршрутов тарифы едины для primary/fallback; у провайдеров из интерфейса тарифы и валюта задаются индивидуально (за 1 млн токенов, если оставить пустыми — стоимость не считается). Это оценка, а не бухгалтерия; сверяйтесь с провайдером.

## 4. Приватность и лимиты

1. Для workspace без `allow_external_ai` доступны только маршруты с `location=local`.
2. Порядок выбора: `primary`, затем `fallback`; каждый проверяется на политику workspace.
3. Ошибки сети/429/5xx/таймаута основного маршрута приводят к попытке резервного. Если оба недоступны, пользователь увидит ошибку в чате; история и введённое сообщение сохраняются.
4. `SYNODA_AI_DAILY_TOKEN_LIMIT` — суммарный дневной лимит токенов на workspace по локальному дню пользователя. При исчерпании ассистент вернёт `429 AI_DAILY_BUDGET_EXCEEDED`, остальные функции продолжат работу. Лимит и таймауты задаются в env; интерфейс показывает их в настройках.
5. Фоновый анализ включается отдельно: переключатель `ai_background_analysis` плюс разрешённый маршрут для workspace. Анализируются только события `high`/`critical`.

Что уходит провайдеру: системный промпт и ограниченный контекст выбранного workspace (последние важные события, открытые задачи, встречи на 7 дней, подтверждённые воспоминания с `include_in_ai=true`, список SMTP-аккаунтов без секретов, последние 16 сообщений треда), сообщения пользователя и результаты вызова разрешённых инструментов. Не отправляются пароли, токены, `credentials_encrypted`, данные других пространств и полные тела событий (только превью). При настроенном внешнем маршруте именно выбранный провайдер получает сформированный контекст запроса.

## 5. Проверка

В интерфейсе: **Настройки → ИИ и приватность** → карточка провайдера → **Проверить соединение**; ниже — статус эффективных маршрутов и расход. Затем задайте вопрос в **Ассистенте**.

Проверка эффективной конфигурации без секретов (API):

```bash
curl -fsS --cookie "$COOKIE" "https://synoda.example.com/api/v1/settings/ai"
curl -fsS --cookie "$COOKIE" "https://synoda.example.com/api/v1/settings/models?workspace_id=$WORKSPACE_ID"
```

Если тест в интерфейсе возвращает `MODEL_AUTH_FAILED` — проверьте ключ и выбранный шаблон; `MODEL_NOT_FOUND` — base URL и имя модели; `MODEL_TIMEOUT` — доступность endpoint из контейнеров `api`/`worker`. Для локальной Ollama внутри Docker используйте `http://host.docker.internal:<порт>/v1`; `api` и `worker` уже имеют `extra_hosts: host.docker.internal:host-gateway`, но сама Ollama должна слушать не только `127.0.0.1`. На слабом VPS локальная модель может не поместиться по RAM/CPU — используйте облачный API или отдельный inference-сервер.

## 6. Ограничения

- Потоковый SSE-ответ ассистента, изображения/аудио и embeddings/pgvector не поддерживаются; ответ приходит целиком.
- Нет автоматического извлечения обязательств, корреляции между источниками и авто-применения предложенных правил/памяти.
- Провайдеры, добавленные через интерфейс, не проверяются на «правильность» тарифов и лимитов аккаунта; это настройки подключения, а не биллинг.
- Реальные внешние Anthropic/OpenAI-совместимые endpoint’ы в CI не вызываются: адаптеры и сценарии проверяются моками (`respx`) и интеграционными тестами. На своём сервере запустите кнопку «Проверить соединение» для каждого провайдера.
- Модель может ошибаться; SYNODA валидирует ссылки на события и не позволяет ей исполнять внешние действия без подтверждения пользователя.
