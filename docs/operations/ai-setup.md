# Подключение модели (OpenAI-compatible)

Ассистент SYNODA не привязан к вендору. Используется HTTP API, совместимый с OpenAI Chat Completions: `POST {SYNODA_AI_BASE_URL}/chat/completions`.

Ассистент **необязателен**: без настроенного маршрута командный центр, поиск, задачи, календарь, правила и уведомления работают. Интерфейс покажет понятное состояние «ИИ не настроен».

## 1. Переменные окружения

Добавьте в `infra/.env` (права 600) и перезапустите `api` (и `worker`/`scheduler`, если меняли общие переменные):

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

- `SYNODA_AI_ENABLED=false` — полный выключатель: маршруты не используются, даже если URL/ключ заполнены.
- `SYNODA_AI_BASE_URL` указывайте **с `/v1`**, если этого требует провайдер; приложение добавит `/chat/completions`.
- `SYNODA_AI_LOCATION=external` требует дополнительного согласия для каждого workspace: **Настройки → ИИ и приватность → Разрешить внешнюю модель**. По умолчанию рабочее пространство не отправляет данные наружу.
- `SYNODA_AI_LOCATION=local` (или fallback с `local`) разрешён без workspace-согласия, так как модель считается локальной. Приложение не проверяет сетевую принадлежность URL — это ответственность администратора.
- `SYNODA_AI_DAILY_TOKEN_LIMIT` — суммарный дневной лимит токенов на workspace по локальному дню пользователя. При исчерпании ассистент вернёт `429 AI_DAILY_BUDGET_EXCEEDED`, остальные функции продолжат работу.
- Стоимость в `usage` считается только если заданы оба тарифа; фактическое выставление счетов проверяйте у провайдера. Валюту приложение фиксирует как USD для этих настроек.

## 2. Примеры

### OpenAI или совместимый облачный API

```dotenv
SYNODA_AI_ENABLED=true
SYNODA_AI_PROVIDER_LABEL='OpenAI'
SYNODA_AI_BASE_URL='https://api.openai.com/v1'
SYNODA_AI_API_KEY='sk-...'
SYNODA_AI_MODEL='your-model-name'
SYNODA_AI_LOCATION=external
```

Нужна модель, поддерживающая tool/function calling; иначе ассистент сможет отвечать по вложенному контексту, но не сможет вызывать инструменты (включая подготовку письма). Точное имя модели и тарифы смотрите в кабинете провайдера.

### DeepSeek (OpenAI-compatible endpoint)

```dotenv
SYNODA_AI_PROVIDER_LABEL='DeepSeek'
SYNODA_AI_BASE_URL='https://api.deepseek.com/v1'
SYNODA_AI_API_KEY='sk-...'
SYNODA_AI_MODEL='deepseek-chat'
SYNODA_AI_LOCATION=external
```

Если у аккаунта другой base URL или имя модели, используйте значения из документации DeepSeek. SYNODA не проверяет оплату и условия конкретного аккаунта.

### Ollama / локальная модель в Docker сети

Запустите Ollama на хосте и разрешите подключение из Docker (или разместите Ollama в той же Compose-сети):

```dotenv
SYNODA_AI_ENABLED=true
SYNODA_AI_PROVIDER_LABEL='Ollama local'
SYNODA_AI_BASE_URL='http://host.docker.internal:11434/v1'
SYNODA_AI_API_KEY=
SYNODA_AI_MODEL='qwen2.5:7b-instruct'
SYNODA_AI_LOCATION=local
```

`api` и `worker` в `infra/compose.yaml` имеют `extra_hosts: host.docker.internal:host-gateway`, поэтому адрес работает на Linux Docker Engine. Убедитесь, что Ollama слушает не только `127.0.0.1` (по умолчанию `OLLAMA_HOST=0.0.0.0:11434`) и что порт 11434 недоступен из интернета. На слабом VPS локальная модель может не поместиться по RAM/CPU — начните с облачного API или внешнего inference-хоста.

### vLLM / LM Studio / корпоративный gateway

Подойдёт любой endpoint с `POST /v1/chat/completions`. Если gateway требует дополнительные заголовки или собственный путь, добавьте проксирующий слой перед SYNODA; приложение отправляет только `Authorization: Bearer <key>` и `Content-Type: application/json`.

## 3. Резервный маршрут и приватность

Порядок выбора на каждый вызов:

1. `primary`, если он настроен и разрешён политикой workspace (local или `allow_external_ai=true`).
2. `fallback`, если он настроен и разрешён политикой.
3. Если ни один не разрешён, но маршруты настроены → `403 AI_PRIVACY_BLOCKED`; если не настроены → `503 AI_NOT_CONFIGURED`.

Ошибки сети/429/5xx/таймаута основного маршрута приводят к попытке резервного (если он разрешён). Если оба недоступны, пользователь увидит ошибку в чате; история и введённое сообщение сохраняются, данные хаба не затрагиваются. **Конфиденциальное событие не переключается на внешний fallback, если workspace не разрешает внешнюю отправку или primary помечен как local.**

Проверить эффективную конфигурацию без секретов:

```bash
# после входа cookie/CSRF можно получить из браузера; проще открыть Настройки → ИИ
curl -fsS --cookie "$COOKIE" "https://synoda.example.com/api/v1/settings/models?workspace_id=$WORKSPACE_ID"
```

## 4. Что отправляется модели

- системный промпт и ограниченный контекст выбранного workspace: последние важные события (до 18), открытые задачи (до 15), встречи на 7 дней (до 10), подтверждённые воспоминания с `include_in_ai=true` (до 20), список SMTP-аккаунтов без секретов, последние 16 сообщений треда;
- сообщения пользователя и результаты вызова разрешённых инструментов.

Не отправляются: пароли, токены, `credentials_encrypted`, события и память других пространств, содержимое архивных/отложенных событий, полные тела всех событий (только превью до 400 символов в контексте; инструменты возвращают превью до 400 символов). Полный текст события в контекст не попадает, если модель не запросит список событий — он также возвращает только превью.

## 5. Проверка

```bash
# API и модель настроены?
sudo docker compose --env-file infra/.env -f infra/compose.yaml exec -T api python - <<'PY'
from synoda.core.config import get_settings
from synoda.agent.model_gateway import ModelGateway
s = get_settings()
print({"enabled": s.ai_enabled, "configured": s.ai_any_configured, "primary": s.ai_primary_configured, "fallback": s.ai_fallback_configured})
print([(r.name, r.model, r.location, r.base_url) for r in ModelGateway().all_routes()])
PY
```

В интерфейсе: **Настройки → ИИ и приватность** — статус маршрутов и расход; **Ассистент** — задайте вопрос по данным workspace. В тестовом окружении без реального провайдера используется мок (`respx`) в `apps/api/tests/integration/test_agent_actions.py`.

## 6. Ограничения

- Фоновый анализ включается отдельно: `ai_background_analysis=true` в настройках пользователя плюс разрешённый маршрут для workspace. Анализируются только события `high`/`critical`; результат сохраняется в `metadata.ai_analysis` (объяснение, уверенность, предложения, кандидаты в память). Модель может повысить неоднозначное событие `low`/`normal` до `high` при уверенности ≥0.75; `critical` не понижается. Предложения и кандидаты в память не исполняются и не записываются автоматически. Автоматическое извлечение обязательств, корреляция между источниками и авто-правила отсутствуют.
- Нет embeddings/pgvector; поиск инструментов — полнотекстовый.
- Нет поддержки изображений/аудио и потокового SSE-ответа ассистента; ответ приходит целиком после завершения вызова.
- Модель может ошибаться; SYNODA валидирует ссылки на события и не позволяет ей исполнять внешние действия без подтверждения пользователя.
