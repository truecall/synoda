# MCP-сервер · задачи (read-only)

Коннектор `mcp` читает задачи из внешнего **MCP-сервера** (Model Context Protocol). Он не создаёт, не изменяет и не удаляет задачи: используются только `tools/list` и `tools/call` выбранного инструмента чтения. Подключение доступно без доступа к серверу: **Интеграции → Добавить → MCP-сервер · задачи**.

## Что поддерживается

- MCP **Streamable HTTP**: JSON-RPC 2.0 поверх POST, ответы `application/json` или `text/event-stream` (SSE), заголовок сессии `Mcp-Session-Id`.
- Рукопожатие `initialize` → `notifications/initialized` → `tools/list` → `tools/call`.
- Авторизация произвольным заголовком: по умолчанию `Authorization: Bearer <api_token>` (можно задать `auth_header` и `token_prefix`).
- Автовыбор инструмента списка задач или явное имя инструмента.
- Разбор `structuredContent` или JSON-текста из `content`; путь `result_path` и переопределение полей `field_map`.

**Не поддерживаются:** stdio-транспорт (локальные MCP-процессы), legacy HTTP+SSE, prompts/resources/sampling, запись во внешний трекер. Для stdio-MCP поднимите рядом `mcp-proxy`/gateway, публикующий Streamable HTTP endpoint, и подключите его URL.

## Параметры подключения

| Поле | Назначение |
|---|---|
| `server_url` | URL Streamable HTTP endpoint MCP-сервера, например `https://mcp.example.com/mcp` |
| `tool_name` | Инструмент списка задач. `auto` — выбрать по имени/описанию среди read-only инструментов; лучше указать точное имя, если сервер называет инструменты нестандартно |
| `tool_arguments` | JSON-объект аргументов `tools/call`. По умолчанию `{}`. Если ваш трекер требует `workspace_id`, `project_id`, `limit` — задайте здесь, например `{"project_id": 42, "limit": 100}` |
| `result_path` | Необязательный путь к массиву задач через точку от `structuredContent`/JSON-текста, например `data.tasks`. Если пусто — SYNODA ищет массив задач автоматически |
| `field_map` | Необязательный JSON для сопоставления полей: ключи `id,title,description,status,due,owner,url,updated,priority`, значения — путь к полю в объекте задачи |
| `max_items` | Максимум задач за синхронизацию, по умолчанию 200 (1–1000) |
| `auth_header`, `token_prefix` | Заголовок и префикс токена; по умолчанию `Authorization` и `Bearer ` (пробел в конце важен) |
| `api_token` | Секрет; хранится зашифрованным, в API/логи не возвращается |

### Автовыбор инструмента

При `tool_name=auto` SYNODA исключает инструменты с `create/add/new/update/delete/remove/complete/close/write/insert/patch` и выбирает read-инструмент с признаками `task/todo/issue` + `list/get/search/query/fetch`. Если подходящего нет, синхронизация завершится понятной ошибкой `MCP_TOOL_REQUIRED` со списком доступных инструментов — укажите точное имя в `tool_name`.

### Как SYNODA понимает ответ

Поддерживаются ответы MCP вида `result.structuredContent = {"tasks": [...]}` или `result.content = [{"type":"text","text":"{\"tasks\":[...]}"}]`. Массив ищется рекурсивно по ключам `tasks/items/results/records/list/data/edges/nodes/todos/issues`.

По умолчанию поля задачи определяются по распространённым именам:

- `id`: `id`, `task_id`, `uuid`, `key`, `number`;
- `title`: `title`, `name`, `summary`, `subject`;
- `status`: `status`, `state`; значения `done/completed/closed/resolved/finished` → выполнена, `in_progress/doing/active` → в работе, остальные → к выполнению; логические `completed/done/isCompleted` тоже учитываются;
- `due`: `due_date`, `dueDate`, `due`, `deadline`, `due_at`, `end_date`;
- `owner`: `assignee`, `owner`, `responsible` (строка или объект с `name/displayName/title/email`);
- `url`: `url`, `web_url`, `link`, `permalink`; принимаются только http(s);
- `updated`: `updated_at`, `modified_at`, `changed_at`;
- `priority`: `priority`, `importance`, `urgency` (`high/urgent` или число ≥ 2 → высокий, 0 → низкий).

Если схема вашего трекера отличается, задайте `field_map`, например:

```json
{"title": "name", "due": "deadline", "owner": "assignee.name", "url": "web_url"}
```

`result_path` и `field_map` работают с вложенными путями через точку. Даты принимаются в ISO 8601, unix timestamp (сек/мс) и нескольких распространённых форматах; дата без времени трактуется как полдень UTC, чтобы календарный день не сдвигался в большинстве часовых поясов.

## Как это работает в SYNODA

1. При добавлении интеграции SYNODA проверяет синтаксис полей; секреты сохраняются через Fernet-шифрование.
2. Worker выполняет синхронизацию по расписанию (интервал `SYNODA_SYNC_INTERVAL_SECONDS`) или по кнопке «Синхронизировать».
3. Для каждой задачи создаётся `RawEnvelope` с отпечатком содержимого. При неизменной задаче повторная синхронизация не создаёт новый event; при изменении появляется `task.updated`, а локальная карточка задачи обновляется (upsert по `external_id`). Задачи из MCP доступны только для чтения.
4. Если срок задачи просрочен или истекает в ближайшие 24 часа, событие получает приоритет `high` с объяснением причины. Высокий приоритет из источника (`priority≥2`/`high`) также учитывается.
5. При удалении задачи из ответа MCP локальная копия автоматически не удаляется (защита от случайного исчезновения при неполном ответе инструмента).

## Пример ручного теста

```text
URL:          https://mcp.example.com/mcp
tool_name:    auto   (или, например, tasks_list)
tool_arguments: {"limit": 50}
api_token:    <токен>, если MCP требует авторизацию>
```

После сохранения нажмите **Синхронизировать**. Если интеграция перешла в `degraded`, в карточке будет код ошибки:

- `MCP_AUTH_REQUIRED` — 401/403: проверьте токен и заголовок;
- `MCP_NOT_FOUND` — 404: проверьте URL;
- `MCP_TOOL_REQUIRED` / `MCP_TOOL_NOT_FOUND` — имя инструмента; текст ошибки содержит доступные имена;
- `MCP_NO_TASK_LIST` — укажите `result_path`/`field_map`;
- `MCP_TIMEOUT`/`MCP_NETWORK_ERROR` — сервер недоступен из контейнера `worker`.

## Ограничения

- MCP-сервер должен быть доступен из Docker-сети `worker` по HTTPS (или по внутреннему HTTP). Приватные адреса из облака недоступны.
- Коннектор рассчитан на инструмент, возвращающий список задач. Произвольные синхронизации произвольных сущностей через MCP не реализованы.
- Живые сторонние MCP-серверы в CI не вызываются; протокол проверен моками Streamable HTTP (`tests/integration/test_mcp_telegram_connectors.py`).
- Сообщения мессенджеров через MCP в этой версии не читаются: MCP-коннектор предназначен для задач. Для других мессенджеров используйте Telegram-коннектор или webhook-шлюз.
