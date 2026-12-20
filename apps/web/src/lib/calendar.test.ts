import { describe, expect, it } from 'vitest';
import { eventDayKeys, layoutTimedEntries, type TimedEntry } from './calendar';
import type { CalendarEvent } from './types';

function makeEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'event-1',
    workspace_id: 'workspace',
    source_account_id: 'source',
    external_id: 'external-1',
    title: 'Встреча',
    description: '',
    location: null,
    start_at: '2026-12-20T09:00:00.000Z',
    end_at: '2026-12-20T10:00:00.000Z',
    timezone: 'UTC',
    all_day: false,
    status: 'confirmed',
    recurrence_ref: null,
    origin_url: null,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function entry(id: string, startMin: number, endMin: number): TimedEntry {
  return {
    event: makeEvent({ id, title: id }),
    startMin,
    endMin,
  };
}

describe('layoutTimedEntries', () => {
  it('places overlapping events into columns and lets a later event reuse a freed column', () => {
    const placed = layoutTimedEntries([
      entry('A', 540, 600),
      entry('B', 570, 630),
      entry('C', 600, 660),
    ]);
    expect(placed.map((item) => [item.event.id, item.col, item.cols])).toEqual([
      ['A', 0, 2],
      ['B', 1, 2],
      ['C', 0, 2],
    ]);
  });

  it('gives a non-overlapping event a full-width single column', () => {
    const placed = layoutTimedEntries([entry('A', 540, 600), entry('B', 660, 720)]);
    expect(placed.map((item) => [item.event.id, item.col, item.cols])).toEqual([
      ['A', 0, 1],
      ['B', 0, 1],
    ]);
  });
});

describe('eventDayKeys', () => {
  it('treats the end of a calendar event as exclusive', () => {
    const endAtMidnight = makeEvent({
      start_at: '2026-12-19T00:00:00.000Z',
      end_at: '2026-12-20T00:00:00.000Z',
      all_day: true,
    });
    expect(eventDayKeys(endAtMidnight, 'UTC')).toEqual(['2026-12-19']);
  });

  it('lists every covered local day for a multi-day event', () => {
    const multiDay = makeEvent({
      start_at: '2026-12-20T00:00:00.000Z',
      end_at: '2026-12-22T00:00:00.000Z',
      all_day: true,
    });
    expect(eventDayKeys(multiDay, 'UTC')).toEqual(['2026-12-20', '2026-12-21']);
  });
});
