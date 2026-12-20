import type { ActionState, IntegrationStatus, MemoryStatus, MemoryType, Priority } from './types';

export const PRIORITY_ORDER: Priority[] = ['critical', 'high', 'normal', 'low'];

export const PRIORITY_LABEL: Record<Priority, string> = {
  critical: 'Критично',
  high: 'Важно',
  normal: 'Обычно',
  low: 'Спокойно',
};

export const PRIORITY_HINT: Record<Priority, string> = {
  critical: 'Требует немедленного внимания',
  high: 'Стоит посмотреть в ближайшее время',
  normal: 'Обычный приоритет',
  low: 'Можно отложить',
};

export const FEED_TABS: Array<{ value: string; label: string }> = [
  { value: 'inbox', label: 'Входящие' },
  { value: 'unread', label: 'Непрочитанные' },
  { value: 'important', label: 'Важное' },
  { value: 'snoozed', label: 'Отложенные' },
  { value: 'archived', label: 'Архив' },
  { value: 'all', label: 'Все' },
];

export const EVENT_TYPE_LABEL: Record<string, string> = {
  'email.received': 'Письмо',
  'task.updated': 'Задача обновлена',
  'task.comment': 'Комментарий к задаче',
  'oncall.alert': 'Инцидент',
  'calendar.updated': 'Календарь',
  'webhook.event': 'Webhook',
};

export const EVENT_TYPE_OPTIONS = [
  'email.received',
  'task.updated',
  'task.comment',
  'oncall.alert',
  'calendar.updated',
  'webhook.event',
] as const;

export const CONNECTOR_LABEL: Record<string, string> = {
  demo: 'Демо-источник',
  webhook: 'Универсальный webhook',
  imap: 'Почта IMAP',
  bitrix24: 'Bitrix24',
  ics: 'Календарь ICS',
  mcp: 'MCP-сервер',
  telegram: 'Telegram · бот',
};

export const CONNECTOR_OPTIONS = ['demo', 'webhook', 'imap', 'bitrix24', 'ics', 'mcp', 'telegram'];

export const INTEGRATION_STATUS_LABEL: Record<IntegrationStatus, string> = {
  active: 'Активна',
  paused: 'На паузе',
  degraded: 'Работает с ошибками',
  auth_required: 'Нужен доступ',
  disabled: 'Отключена',
};

export const INTEGRATION_STATUS_HELP: Record<IntegrationStatus, string> = {
  active: 'Источник подключён и передаёт данные.',
  paused: 'Синхронизация остановлена. Данные и настройки сохранены.',
  degraded: 'Последние попытки завершились ошибкой. Можно повторить синхронизацию или обновить доступ.',
  auth_required: 'Источник отклонил сохранённые учётные данные. Обновите доступ, чтобы продолжить.',
  disabled: 'Интеграция отключена и не используется.',
};

export const ACTION_STATE_LABEL: Record<ActionState, string> = {
  awaiting_approval: 'Ожидает подтверждения',
  executing: 'Выполняется',
  succeeded: 'Выполнено',
  failed: 'Ошибка',
  unknown: 'Статус неизвестен',
  rejected: 'Отклонено',
  expired: 'Срок истёк',
};

export const OBSERVATION_STATUS_LABEL: Record<string, string> = {
  active: 'Активно',
  paused: 'На паузе',
  expired: 'Завершено',
};

export const MEMORY_TYPE_LABEL: Record<MemoryType, string> = {
  preference: 'Предпочтение',
  fact: 'Факт',
  procedure: 'Инструкция',
  episodic: 'Эпизод',
  prospective: 'Обещание',
};

export const MEMORY_TYPE_HELP: Record<MemoryType, string> = {
  preference: 'Как вы предпочитаете работать и общаться',
  fact: 'Устойчивые сведения о проектах, людях и договорённостях',
  procedure: 'Повторяемый порядок действий или правило',
  episodic: 'Краткая история событий, решений и результатов',
  prospective: 'Обещания, дедлайны и ожидания ответа',
};

export const MEMORY_TYPES: MemoryType[] = ['preference', 'fact', 'procedure', 'episodic', 'prospective'];

export const MEMORY_STATUS_LABEL: Record<MemoryStatus, string> = {
  proposed: 'Предложено',
  confirmed: 'Подтверждено',
  disputed: 'Спорно',
  retired: 'В архиве',
};

export const MEMORY_STATUSES: MemoryStatus[] = ['proposed', 'confirmed', 'disputed', 'retired'];

export const TASK_PRIORITY_LABEL: Record<Priority, string> = PRIORITY_LABEL;

export function priorityLabel(priority: string): string {
  return PRIORITY_LABEL[priority as Priority] ?? priority;
}

export function eventTypeLabel(type: string): string {
  return EVENT_TYPE_LABEL[type] ?? type;
}

export function connectorLabel(type: string): string {
  return CONNECTOR_LABEL[type] ?? type;
}
