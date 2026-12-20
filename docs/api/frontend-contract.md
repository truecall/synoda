# SYNODA API — контракт для фронтенда

Base URL: `/api/v1`. Полная машиночитаемая схема: [openapi.json](./openapi.json).
Все ответы — JSON, кроме SSE и экспорта. Время — ISO 8601 UTC; отображать в IANA timezone пользователя.

## Аутентификация и CSRF

- Вход: `POST /auth/login` `{email,password}`. Устанавливает HttpOnly-cookie `synoda_session`, возвращает `{user, workspaces, settings, csrf_token, expires_at}`.
- `GET /auth/session` и `GET /me` возвращают `{user, workspaces, settings, csrf_token, ai?}`. Использовать `/me` после загрузки приложения.
- `POST /auth/logout` (нужен `X-CSRF-Token`), `POST /auth/change-password` `{old_password,new_password}`.
- Все `POST/PATCH/DELETE`, кроме `/auth/login` и входящих webhook, требуют заголовок `X-CSRF-Token` со значением из `/me`. Cookie должны отправляться same-origin (`credentials: "same-origin"`).
- Ошибка: `{"error":{"code":"...","message":"...","request_id":"...","details":{...}}}`. При 422 `details.fields = [{location,message}]`.

## Основные модели ответов

- `Workspace`: `{id,name,kind:"work|personal",description,status,allow_external_ai,created_at}`
- `User`: `{id,email,display_name,locale,timezone,status}`
- `Settings`: `{theme,quiet_hours_enabled,quiet_hours_start,quiet_hours_end,critical_bypass_quiet_hours,morning_briefing_enabled,morning_briefing_time,evening_briefing_enabled,evening_briefing_time,weather_enabled,weather_city,weather_latitude,weather_longitude,telegram_chat_id,telegram_notifications_enabled,daily_notification_limit,ai_background_analysis,retention_days,updated_at}`
- `Event`: `{id,workspace_id,event_type,subject,preview,actor_name,occurred_at,received_at,priority:"critical|high|normal|low",priority_origin,priority_reasons:string[],processing_state,group_key,origin_url,metadata,source:{id,type,name},state:{read,read_at,archived,archived_at,snoozed,snoozed_until,marked_important},created_at,updated_at,body_text?}`. `body_text` есть только в `GET /events/{id}`.
- `Task`: `{id,workspace_id,source_account_id,source_name,source_type,external_id,is_local,title,description,status:"todo|in_progress|done",due_at,owner_name,origin_url,priority,overdue,created_at,updated_at}`.
- `CalendarEvent`: `{id,workspace_id,source_account_id,external_id,title,description,location,start_at,end_at,timezone,all_day,status,recurrence_ref,origin_url,created_at,updated_at}`.
- `Integration`: `{id,workspace_id,connector_type,display_name,status:"active|paused|degraded|auth_required|disabled",config,scopes,webhook_endpoint_id,webhook_url?,last_success_at,last_attempt_at,next_retry_at,next_sync_at,last_error_code,last_error_message,failure_count,created_at,updated_at}`.
- `Observation`: `{id,workspace_id,title,description,condition:{keywords,event_types,match},sources,status:"active|paused|expired",expires_at,last_run_at,last_matched_at,match_count,cooldown_minutes,notify,created_at,updated_at}`.
- `Memory`: `{id,workspace_id,scope,type,key,content,source_refs,confidence,status:"proposed|confirmed|disputed|retired",include_in_ai,valid_from,valid_until,version,created_at,updated_at}`.
- `AIThread`: `{id,workspace_id,title,created_at,updated_at}` (+ `message_count` в списке).
- `AIMessage`: `{id,thread_id,role:"user|assistant",content,source_refs:string[],run_id,created_at}`.
- `AgentRun`: `{id,workspace_id,thread_id,state:"running|succeeded|failed",model_route,model_name,provider,error,input_tokens,output_tokens,cost,currency,started_at,completed_at,created_at}`.
- `ActionRequest`: `{id,workspace_id,run_id,tool_id,title,summary,target,canonical_args,args_hash,risk:"R2",approval_state:"awaiting_approval|executing|succeeded|failed|unknown|rejected|expired",expires_at,decided_at,created_at,updated_at}`. Для `email.send`: `canonical_args = {account_id,to:string[],subject,body}`.
- `Notification`: `{id,workspace_id,event_id,channel,kind:"event|observation|briefing",title,body,priority,status,read_at,created_at}`.

## Эндпоинты (workspace-scoped — параметр `workspace_id` в query, если не указано иное)

### Профиль и пространства
- `GET /me`
- `PATCH /settings` — плоский объект с полями User/Settings; для погоды обязательны `weather_latitude`+`weather_longitude` при включении.
- `GET /settings/models?workspace_id=...` → `{ai,primary,fallback,workspace:{allow_external_ai,allowed_for_workspace},limits,background_analysis_enabled,telegram_configured,source}`. `primary/fallback` содержат `{configured,label,model,location,is_local,protocol,provider_id,source}`; `location`/`label` равны `null`, если маршрут не настроен. `source` — `database|env|none`. `telegram_configured` теперь учитывает и Telegram-коннектор, подключённый в интерфейсе.
- `GET /workspaces` → `{items}`; `POST /workspaces` `{name,kind,description?,allow_external_ai}`; `PATCH /workspaces/{id}` `{name?,description?,allow_external_ai?}`.
- `GET /export?workspace_id=...` → JSON-файл (fetch как blob).

### Настройка ИИ-провайдеров (глобально для сервера)
- `GET /settings/ai` → `{providers:AiProvider[],templates:AiProviderTemplate[],routes:{primary_provider_id,fallback_provider_id,source:"database|env|none"},effective:AiStatus,limits:{daily_token_limit,timeout_seconds,max_tool_iterations},env:{ai_enabled,configured}}`.
- `AiProviderTemplate`: `{id,label,description,protocol:"openai_compatible|anthropic",protocol_label,base_url,default_model,models:string[],api_key_required,api_key_placeholder,is_local,docs_url}`. Шаблоны: `openai,anthropic,google,deepseek,openrouter,groq,mistral,xai,together,ollama,lmstudio,vllm,custom_openai,custom_anthropic`.
- `AiProvider`: `{id,name,template_id,template_label,protocol,protocol_label,base_url,model,location:"external|local",is_local,has_api_key,is_primary,is_fallback,input_cost_per_million:number|null,output_cost_per_million:number|null,currency,last_check_at,last_check_ok:boolean|null,last_check_error:string|null,last_check_latency_ms:number|null,created_at,updated_at}`. Секреты не возвращаются; `has_api_key` — единственный признак наличия ключа.
- `POST /settings/ai/providers` — `{template_id,name?,protocol?,base_url,model,api_key?,location?,input_cost_per_million?,output_cost_per_million?,currency?,activate?:"primary|fallback|none"}` → `{provider,ai}` (201). Первый провайдер автоматически становится primary. Для шаблонов с `api_key_required` ключ обязателен.
- `PATCH /settings/ai/providers/{id}` — любые из `{name,protocol,base_url,model,api_key?,clear_api_key?,location,input_cost_per_million,output_cost_per_million,currency}` → `{provider,ai}`. Если `api_key` не передан (или пустая строка обработана как «не менять»), сохранённый ключ остаётся. `clear_api_key:true` недоступен для шаблонов, требующих ключ (422). При изменении адреса/модели/ключа предыдущая проверка сбрасывается.
- `DELETE /settings/ai/providers/{id}` → `{ok,ai}`. Если провайдер был primary/fallback, роль освобождается; при отсутствии активных провайдеров в БД начинают действовать env-маршруты (если они настроены).
- `PUT /settings/ai/routes` — `{primary_provider_id:string|null,fallback_provider_id:string|null}` → `{routes,ai}`. Один id нельзя назначить в обе роли (422).
- `POST /settings/ai/providers/{id}/test` → `{ok:boolean,error:string|null,latency_ms:number|null,provider}`. HTTP 200 и при неуспешной проверке: смотреть `ok`/`error`. Может занять до ~30 секунд.
- Приоритет: активные провайдеры из БД перекрывают env-маршруты. Env-маршруты (`SYNODA_AI_*`) поддерживают только OpenAI-compatible и остаются резервным способом настройки; `SYNODA_AI_ENABLED=false` не отключает провайдеров из интерфейса. Реальные `ai` статусы в `/me`, `/settings`, `/dashboard.agent` рассчитываются по эффективным маршрутам; добавлены поля `source`, `protocol`, `primary_provider_id`, `fallback_provider_id`, `fallback_location`.
- SSE-события с `entity_type:"ai_settings"` (рассылаются во все workspace) должны инвалидировать `ai-settings`, `models`, `me`, `dashboard`, `threads`.

### Главная, лента, поиск
- `GET /dashboard?workspace_id=...` → `{workspace,generated_at,local_date,local_time,timezone,greeting_name,summary:{headline,text,generated_by},counts:{attention,unread,critical_unread,open_tasks,overdue_tasks,tasks_due_today,today_meetings,integrations_attention},attention:Event[],upcoming:[{kind:"calendar|task",id,title,sort_at,item,...}],feed:Event[],integrations:Integration[]+{is_stale},agent:{configured,allowed_for_workspace,location,model}}`.
- `GET /events?workspace_id=...&status=inbox|unread|read|archived|snoozed|important|all&priority=high,critical&event_type=...&source_account_id=...&date_from=...&date_to=...&q=...&cursor=...&limit=30` → `{items:Event[],next_cursor,has_more,workspace_id}`. `priority` и `event_type` — списки через запятую. `status` по умолчанию `inbox` (не архивные и не отложенные).
- `GET /events/{id}` → `{event}` c `body_text`.
- `POST /events/{id}/read` `{read?:boolean=true}`; `POST /events/{id}/snooze` `{until:ISO}`; `POST /events/{id}/archive` `{archived?:boolean=true}`; `POST /events/{id}/important` `{important?:boolean=true}` → `{event}`.
- `GET /search?workspace_id=...&q=...&limit=8` → `{query,workspace_id,used_text_fallback,groups:{events:Event[],tasks:Task[],calendar:CalendarEvent[]},counts}`.

### Задачи, календарь
- `GET /tasks?workspace_id=...&status=open|done|all&q=...&limit=200` → `{items:Task[]}`.
- `POST /tasks` `{workspace_id,title,description?,due_at?,priority?}` → `{task}` (локальная задача).
- `PATCH /tasks/{id}` `{title?,description?,status?,due_at?,priority?}` — только локальные; внешние вернут 409 `EXTERNAL_TASK_READ_ONLY`.
- `DELETE /tasks/{id}` — только локальные.
- `GET /calendar?workspace_id=...&from=ISO&to=ISO` → `{items:CalendarEvent[],from,to}`. По умолчанию from=now−7d, to=now+30d; range ≤366 дней.

### Интеграции и webhook
- `GET /integrations/connectors` → `{items: ConnectorInfo[]}`; `ConnectorInfo = {type,label,description,read_only,supports_poll,supports_webhook,requires_credentials,scopes,fields:[{name,label,type:"text|textarea|password|number|select",required?,default?,options?,placeholder?,secret?,hint?}]}`. `type` в connectors: `demo`, `webhook`, `imap`, `bitrix24`, `ics`, `mcp`, `telegram`. Секретные поля (`secret:true`) отправлять в `credentials`, остальные — в `config`; `textarea` использовать для длинных JSON-значений.
- `GET /integrations?workspace_id=...` → `{items:Integration[]}`.
- `POST /integrations` `{workspace_id,connector_type,display_name?,config,credentials}` → `{integration,webhook_secret?}`. Поля из `fields` с `secret:true` отправлять в `credentials`, остальные в `config`; числа приводить к number. Секреты возвращаются только один раз при создании webhook.
- `PATCH /integrations/{id}` `{display_name?,status?:"active|paused",config?}` → `{integration}`.
- `POST /integrations/{id}/sync` → `{accepted:true,integration}` (не для webhook, paused/auth_required).
- `POST /integrations/{id}/reauthorize` `{config?,credentials}` → `{integration}`.
- `POST /integrations/{id}/rotate-webhook-secret` → `{webhook_secret,integration}`.
- `DELETE /integrations/{id}?delete_local_data=false|true` → `{ok:true}`. При false история остаётся; при true удаляются локальные копии.
- `GET /stream?workspace_id=...` — SSE (`EventSource`). Первое сообщение — именованное `ready` `{cursor}`; все изменения приходят как обычные (безымянные) `message`-события с `data: {id,entity_type,entity_id,action,created_at}`, поэтому достаточно `es.onmessage`. На любое сообщение инвалидировать `dashboard`, `events`, `notifications`, `integrations`, `actions`, `tasks`, `calendar`, `observations`, `memories`, `threads` (или точечно). Переподключение встроено в EventSource.

### Ассистент, память, согласования
- `GET /agent/threads?workspace_id=...` → `{items: (AIThread & {message_count})[]}`.
- `POST /agent/threads` `{workspace_id,title?}` → `{thread}` (создаётся приветственное сообщение ассистента).
- `GET /agent/threads/{id}` → `{thread,messages:AIMessage[]}`.
- `POST /agent/threads/{id}/messages` `{content}` → `{message:AIMessage|null,run:AgentRun,thread,error:string|null}`. ВАЖНО: даже при `state:"failed"` HTTP 200 и `message:null`, показывать `run.error` как ошибку ассистента. Ошибки конфигурации: 503 `AI_NOT_CONFIGURED`, 403 `AI_PRIVACY_BLOCKED`, 429 `AI_DAILY_BUDGET_EXCEEDED`.
- `GET /agent/runs/{id}` → `{run}`.
- `GET /agent/memories?workspace_id=...` → `{items:Memory[]}`; `POST /agent/memories` `{workspace_id,type,key,content,confidence?,source_refs?}`; `PATCH /agent/memories/{id}` `{key?,content?,status?,include_in_ai?,confidence?,source_refs?}`; `DELETE /agent/memories/{id}`; `GET /agent/memories/{id}/history` → `{items:[{id,version,key,content,status,created_at}]}`.
- `GET /agent/actions?workspace_id=...&state=all|pending|history` → `{items:ActionRequest[],pending_count}`.
- `POST /agent/actions` `{workspace_id,tool_id:"email.send",args:{account_id,to:string[],subject,body}}` → `{action}` (создаёт черновик-заявку; для аккаунта IMAP с правом `smtp:send`).
- `POST /agent/actions/{id}/approve` → `{action}` (может вернуть 200 с `approval_state` = `succeeded|failed|unknown` или 409). `POST /agent/actions/{id}/reject` `{reason?}`. `POST /agent/actions/{id}/reconcile` `{outcome:"sent|not_sent",note?}` — только для `unknown|executing`.
- `GET /agent/usage?workspace_id=...` → `{today:{input_tokens,output_tokens,total_tokens,requests,cost,currency},month,remaining_today_tokens,daily_token_limit,by_model,recent_runs}`.

### Наблюдения, уведомления, погода, метрики
- `GET /observations?workspace_id=...&status=` → `{items:Observation[]}`.
- `POST /observations` `{workspace_id,title,description?,keywords:string[],event_types:string[],sources:string[],match:"any|all",expires_at?,cooldown_minutes?,notify?}` — нужны keywords или event_types.
- `PATCH /observations/{id}` `{title?,description?,keywords?,event_types?,sources?,match?,status?:"active|paused",expires_at?,cooldown_minutes?,notify?}`; `DELETE /observations/{id}`.
- `GET /notifications?workspace_id=...&limit=40&include_suppressed=false` → `{items:Notification[],unread_count}`; `POST /notifications/{id}/read`; `POST /notifications/read-all?workspace_id=...`.
- `GET /weather?workspace_id=...` → `{available:boolean,reason?,city?,temperature_c?,feels_like_c?,description?,weather_code?,wind_kph?,fetched_at?,cached?}`.
- `GET /metrics` (authenticated, Prometheus text) — можно не использовать в UI.
- `GET /health/live`, `GET /health/ready` — без auth.
