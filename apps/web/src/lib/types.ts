export type Priority = 'critical' | 'high' | 'normal' | 'low';
export type ThemePreference = 'system' | 'light' | 'dark';
export type WorkspaceKind = 'work' | 'personal';
export type FeedStatus = 'inbox' | 'unread' | 'read' | 'archived' | 'snoozed' | 'important' | 'all';
export type TasksStatus = 'open' | 'done' | 'all';

export interface User {
  id: string;
  email: string;
  display_name: string;
  locale: string;
  timezone: string;
  status: string;
}

export interface Workspace {
  id: string;
  name: string;
  kind: WorkspaceKind;
  description: string | null;
  status: string;
  allow_external_ai: boolean;
  created_at: string;
}

export interface Settings {
  theme: ThemePreference;
  quiet_hours_enabled: boolean;
  quiet_hours_start: string;
  quiet_hours_end: string;
  critical_bypass_quiet_hours: boolean;
  morning_briefing_enabled: boolean;
  morning_briefing_time: string;
  evening_briefing_enabled: boolean;
  evening_briefing_time: string;
  weather_enabled: boolean;
  weather_city: string;
  weather_latitude: number | null;
  weather_longitude: number | null;
  telegram_chat_id: string | null;
  telegram_notifications_enabled: boolean;
  daily_notification_limit: number;
  ai_background_analysis: boolean;
  retention_days: number;
  updated_at: string;
}

export type AiRouteSource = 'database' | 'env' | 'none';
export type AiProviderProtocol = 'openai_compatible' | 'anthropic';
export type AiProviderRole = 'primary' | 'fallback' | 'none';

export interface AiStatus {
  configured: boolean;
  enabled?: boolean;
  location: string | null;
  provider_label?: string | null;
  model: string | null;
  source?: AiRouteSource;
  protocol?: string | null;
  primary_provider_id?: string | null;
  fallback_configured?: boolean;
  fallback_model?: string | null;
  fallback_location?: string | null;
  fallback_provider_id?: string | null;
}

export interface AiProviderTemplate {
  id: string;
  label: string;
  description: string;
  protocol: AiProviderProtocol;
  protocol_label: string;
  base_url: string;
  default_model: string;
  models: string[];
  api_key_required: boolean;
  api_key_placeholder: string;
  is_local: boolean;
  docs_url: string;
}

export interface AiProvider {
  id: string;
  name: string;
  template_id: string;
  template_label: string;
  protocol: AiProviderProtocol | string;
  protocol_label: string;
  base_url: string;
  model: string;
  location: 'external' | 'local' | string;
  is_local: boolean;
  has_api_key: boolean;
  is_primary: boolean;
  is_fallback: boolean;
  input_cost_per_million: number | null;
  output_cost_per_million: number | null;
  currency: string;
  last_check_at: string | null;
  last_check_ok: boolean | null;
  last_check_error: string | null;
  last_check_latency_ms: number | null;
  created_at: string;
  updated_at: string;
}

export interface AiRoutesState {
  primary_provider_id: string | null;
  fallback_provider_id: string | null;
  source: AiRouteSource;
}

export interface AiRoutesPayload {
  primary_provider_id: string | null;
  fallback_provider_id: string | null;
}

export interface AiSettingsLimits {
  daily_token_limit: number;
  timeout_seconds: number;
  max_tool_iterations: number;
}

export interface AiSettingsResponse {
  providers: AiProvider[];
  templates: AiProviderTemplate[];
  routes: AiRoutesState;
  effective: AiStatus;
  limits: AiSettingsLimits;
  env: {
    ai_enabled: boolean;
    configured: boolean;
  };
}

export interface AiProviderMutationResponse {
  provider: AiProvider;
  ai: AiStatus;
}

export interface AiRoutesMutationResponse {
  routes: AiRoutesPayload;
  ai: AiStatus;
}

export interface AiProviderTestResponse {
  ok: boolean;
  error: string | null;
  latency_ms: number | null;
  provider: AiProvider;
}

export interface AiProviderCreatePayload {
  template_id: string;
  name?: string;
  protocol?: AiProviderProtocol;
  base_url: string;
  model: string;
  api_key?: string;
  location?: 'external' | 'local';
  input_cost_per_million?: number | null;
  output_cost_per_million?: number | null;
  currency?: string;
  activate?: AiProviderRole;
}

export interface AiProviderUpdatePayload {
  name?: string;
  protocol?: AiProviderProtocol;
  base_url?: string;
  model?: string;
  api_key?: string;
  clear_api_key?: boolean;
  location?: 'external' | 'local';
  input_cost_per_million?: number | null;
  output_cost_per_million?: number | null;
  currency?: string;
}

export interface MeResponse {
  user: User;
  workspaces: Workspace[];
  settings: Settings;
  csrf_token: string;
  ai?: AiStatus;
}

export interface LoginResponse {
  user: User;
  workspaces: Workspace[];
  settings: Settings;
  csrf_token: string;
  expires_at: string;
}

export interface SettingsUpdateResponse {
  user: User;
  settings: Settings;
  ai: AiStatus;
}

export interface AiRouteInfo {
  configured: boolean;
  label: string | null;
  model: string | null;
  location: string | null;
  is_local: boolean;
  protocol?: string | null;
  provider_id?: string | null;
  source?: AiRouteSource | null;
}

export interface ModelsAiStatus extends AiStatus {
  enabled: boolean;
  provider_label: string | null;
  fallback_configured: boolean;
  fallback_model: string | null;
  fallback_location: string | null;
}

export interface ModelsStatus {
  ai: ModelsAiStatus;
  primary: AiRouteInfo;
  fallback: AiRouteInfo;
  workspace: {
    id: string;
    allow_external_ai: boolean;
    allowed_for_workspace: boolean;
  };
  limits: {
    timeout_seconds: number;
    max_tool_iterations: number;
    daily_token_limit: number;
  };
  background_analysis_enabled: boolean;
  telegram_configured: boolean;
  source?: AiRouteSource;
}

export interface EventSourceInfo {
  id: string;
  type: string;
  name: string;
}

export interface EventState {
  read: boolean;
  read_at: string | null;
  archived: boolean;
  archived_at: string | null;
  snoozed: boolean;
  snoozed_until: string | null;
  marked_important: boolean;
}

export interface EventItem {
  id: string;
  workspace_id: string;
  event_type: string;
  subject: string;
  preview: string;
  actor_name: string | null;
  occurred_at: string;
  received_at: string;
  priority: Priority;
  priority_origin: string;
  priority_reasons: string[];
  processing_state: string;
  group_key: string | null;
  origin_url: string | null;
  metadata: Record<string, unknown>;
  source: EventSourceInfo;
  state: EventState;
  created_at: string;
  updated_at: string;
}

export interface EventDetail extends EventItem {
  body_text?: string | null;
}

export interface EventsPage {
  items: EventItem[];
  next_cursor: string | null;
  has_more: boolean;
  workspace_id: string;
}

export interface Task {
  id: string;
  workspace_id: string;
  source_account_id: string | null;
  source_name: string;
  source_type: string;
  external_id: string | null;
  is_local: boolean;
  title: string;
  description: string;
  status: 'todo' | 'in_progress' | 'done';
  due_at: string | null;
  owner_name: string | null;
  origin_url: string | null;
  priority: Priority;
  overdue: boolean;
  created_at: string;
  updated_at: string;
}

export interface CalendarEvent {
  id: string;
  workspace_id: string;
  source_account_id: string;
  external_id: string;
  title: string;
  description: string;
  location: string | null;
  start_at: string;
  end_at: string;
  timezone: string;
  all_day: boolean;
  status: string;
  recurrence_ref: string | null;
  origin_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface CalendarResponse {
  items: CalendarEvent[];
  from: string;
  to: string;
}

export type IntegrationStatus = 'active' | 'paused' | 'degraded' | 'auth_required' | 'disabled';

export interface Integration {
  id: string;
  workspace_id: string;
  connector_type: string;
  display_name: string;
  status: IntegrationStatus;
  config: Record<string, unknown>;
  scopes: string[];
  webhook_endpoint_id: string | null;
  webhook_url?: string;
  last_success_at: string | null;
  last_attempt_at: string | null;
  next_retry_at: string | null;
  next_sync_at: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
  failure_count: number;
  created_at: string;
  updated_at: string;
}

export interface DashboardIntegration extends Integration {
  is_stale: boolean;
}

export interface ConnectorField {
  name: string;
  label: string;
  type: 'text' | 'password' | 'number' | 'select' | 'textarea' | string;
  required?: boolean;
  default?: string | number | boolean | null;
  options?: Array<string | number>;
  placeholder?: string;
  secret?: boolean;
  hint?: string;
}

export interface ConnectorInfo {
  type: string;
  label: string;
  description: string;
  read_only: boolean;
  supports_poll: boolean;
  supports_webhook: boolean;
  requires_credentials: boolean;
  scopes: string[];
  fields: ConnectorField[];
}

export interface ObservationCondition {
  keywords?: string[];
  event_types?: string[];
  match?: 'any' | 'all';
}

export interface Observation {
  id: string;
  workspace_id: string;
  title: string;
  description: string;
  condition: ObservationCondition;
  sources: string[];
  status: 'active' | 'paused' | 'expired';
  expires_at: string | null;
  last_run_at: string | null;
  last_matched_at: string | null;
  match_count: number;
  cooldown_minutes: number;
  notify: boolean;
  created_at: string;
  updated_at: string;
}

export type MemoryType = 'preference' | 'fact' | 'procedure' | 'episodic' | 'prospective';
export type MemoryStatus = 'proposed' | 'confirmed' | 'disputed' | 'retired';

export interface Memory {
  id: string;
  workspace_id: string | null;
  scope: string;
  type: MemoryType;
  key: string;
  content: string;
  source_refs: string[];
  confidence: number;
  status: MemoryStatus;
  include_in_ai: boolean;
  valid_from: string | null;
  valid_until: string | null;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface MemoryVersionItem {
  id: string;
  version: number;
  key: string;
  content: string;
  status: MemoryStatus;
  created_at: string;
}

export interface AIThread {
  id: string;
  workspace_id: string;
  title: string;
  created_at: string;
  updated_at: string;
}

export interface AIThreadWithCount extends AIThread {
  message_count: number;
}

export interface AIMessage {
  id: string;
  thread_id: string;
  role: 'user' | 'assistant';
  content: string;
  source_refs: string[];
  run_id: string | null;
  created_at: string;
}

export interface ThreadDetail {
  thread: AIThread;
  messages: AIMessage[];
}

export interface AgentRun {
  id: string;
  workspace_id: string;
  thread_id: string | null;
  trigger_type?: string;
  state: 'running' | 'succeeded' | 'failed';
  model_route: string | null;
  model_name: string | null;
  provider: string | null;
  error: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cost: number | null;
  currency: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
}

export interface SendMessageResponse {
  message: AIMessage | null;
  run: AgentRun;
  thread: AIThread;
  error: string | null;
}

export type ActionState =
  | 'awaiting_approval'
  | 'executing'
  | 'succeeded'
  | 'failed'
  | 'unknown'
  | 'rejected'
  | 'expired';

export interface ActionRequest {
  id: string;
  workspace_id: string;
  run_id: string | null;
  tool_id: string;
  title: string;
  summary: string;
  target: string;
  canonical_args: Record<string, unknown>;
  args_hash: string;
  risk: string;
  approval_state: ActionState;
  expires_at: string;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ActionsResponse {
  items: ActionRequest[];
  pending_count: number;
}

export interface EmailSendArgs {
  account_id: string;
  to: string[];
  subject: string;
  body: string;
}

export interface UsageAggregate {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  requests: number;
  cost: number | null;
  currency: string | null;
}

export interface UsageByModel {
  provider: string;
  model: string;
  input_tokens: number;
  output_tokens: number;
  requests: number;
  cost: number | null;
}

export interface UsageResponse {
  today: UsageAggregate;
  month: UsageAggregate;
  daily_token_limit: number;
  remaining_today_tokens: number;
  by_model: UsageByModel[];
  recent_runs: AgentRun[];
}

export interface NotificationItem {
  id: string;
  workspace_id: string;
  event_id: string | null;
  channel: string;
  kind: 'event' | 'observation' | 'briefing' | string;
  title: string;
  body: string;
  priority: Priority;
  status: string;
  read_at: string | null;
  created_at: string;
  scheduled_for?: string | null;
  sent_at?: string | null;
}

export interface NotificationsResponse {
  items: NotificationItem[];
  unread_count: number;
}

export interface WeatherResponse {
  available: boolean;
  reason?: string;
  city?: string;
  temperature_c?: number;
  feels_like_c?: number;
  description?: string;
  weather_code?: number;
  wind_kph?: number;
  fetched_at?: string;
  cached?: boolean;
}

export interface DashboardCounts {
  attention: number;
  unread: number;
  critical_unread: number;
  open_tasks: number;
  overdue_tasks: number;
  tasks_due_today: number;
  today_meetings: number;
  integrations_attention: number;
}

export interface DashboardUpcoming {
  kind: 'calendar' | 'task';
  id: string;
  title: string;
  sort_at: string;
  end_at?: string | null;
  location?: string | null;
  all_day?: boolean;
  priority?: Priority;
  overdue?: boolean;
  is_local?: boolean;
  source_name?: string;
  item: CalendarEvent | Task;
}

export interface DashboardResponse {
  workspace: Workspace;
  generated_at: string;
  local_date: string;
  local_time: string;
  timezone: string;
  greeting_name: string;
  summary: { headline: string; text: string; generated_by: string };
  counts: DashboardCounts;
  attention: EventItem[];
  upcoming: DashboardUpcoming[];
  feed: EventItem[];
  integrations: DashboardIntegration[];
  agent: {
    configured: boolean;
    allowed_for_workspace: boolean;
    location: string;
    model: string | null;
  };
}

export interface SearchResponse {
  query: string;
  workspace_id: string;
  used_text_fallback: boolean;
  groups: {
    events: EventItem[];
    tasks: Task[];
    calendar: CalendarEvent[];
  };
  counts: {
    events: number;
    tasks: number;
    calendar: number;
  };
}
