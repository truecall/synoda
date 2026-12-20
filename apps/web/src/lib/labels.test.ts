import { describe, expect, it } from 'vitest';
import {
  ACTION_STATE_LABEL,
  CONNECTOR_LABEL,
  EVENT_TYPE_LABEL,
  MEMORY_TYPE_LABEL,
  PRIORITY_LABEL,
  connectorLabel,
  eventTypeLabel,
  priorityLabel,
} from './labels';

describe('priority labels', () => {
  it('has a Russian label for every priority', () => {
    expect(PRIORITY_LABEL).toEqual({
      critical: 'Критично',
      high: 'Важно',
      normal: 'Обычно',
      low: 'Спокойно',
    });
  });

  it('falls back to the raw value for unknown priorities', () => {
    expect(priorityLabel('critical')).toBe('Критично');
    expect(priorityLabel('unexpected')).toBe('unexpected');
  });
});

describe('domain labels', () => {
  it('translates connector types and event types', () => {
    expect(CONNECTOR_LABEL.imap).toBe('Почта IMAP');
    expect(connectorLabel('unknown_connector')).toBe('unknown_connector');
    expect(EVENT_TYPE_LABEL['email.received']).toBe('Письмо');
    expect(eventTypeLabel('task.comment')).toBe('Комментарий к задаче');
    expect(eventTypeLabel('custom.event')).toBe('custom.event');
  });

  it('labels every approval state and memory type', () => {
    expect(ACTION_STATE_LABEL.awaiting_approval).toBe('Ожидает подтверждения');
    expect(ACTION_STATE_LABEL.unknown).toBe('Статус неизвестен');
    expect(ACTION_STATE_LABEL.expired).toBe('Срок истёк');
    expect(MEMORY_TYPE_LABEL.preference).toBe('Предпочтение');
    expect(MEMORY_TYPE_LABEL.prospective).toBe('Обещание');
  });
});
