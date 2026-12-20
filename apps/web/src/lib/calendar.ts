import { addCivilDays, civilKey, civilOfParts, getZonedParts, localDayKey, zonedMidnight } from './dates';
import type { CalendarEvent } from './types';

export interface TimedEntry {
  event: CalendarEvent;
  startMin: number;
  endMin: number;
}

export interface PositionedTimedEvent extends TimedEntry {
  col: number;
  cols: number;
}

/** Day keys (YYYY-MM-DD in user timezone) on which an event should be shown. */
export function eventDayKeys(event: CalendarEvent, timeZone: string): string[] {
  const startMs = new Date(event.start_at).getTime();
  const endMs = new Date(event.end_at).getTime();
  if (Number.isNaN(startMs)) return [];
  // Calendar end times are exclusive: an event ending at midnight belongs to the previous day.
  const layoutEnd = Number.isNaN(endMs) ? startMs : Math.max(startMs, endMs - 1);
  const startCivil = civilOfParts(getZonedParts(startMs, timeZone));
  const endCivil = civilOfParts(getZonedParts(layoutEnd, timeZone));
  const keys: string[] = [];
  let cursor = startCivil;
  for (let i = 0; i < 31; i += 1) {
    keys.push(civilKey(cursor));
    if (civilKey(cursor) === civilKey(endCivil)) break;
    cursor = addCivilDays(cursor, 1);
  }
  return keys;
}

export function isAllDayEvent(event: CalendarEvent): boolean {
  return Boolean(event.all_day);
}

/** Timed events starting on a given local day. Multi-day timed events live in the all-day row. */
export function timedEntriesForDay(
  events: CalendarEvent[],
  dayKey: string,
  timeZone: string,
): TimedEntry[] {
  const entries: TimedEntry[] = [];
  for (const event of events) {
    if (event.all_day) continue;
    const startMs = new Date(event.start_at).getTime();
    const endMs = new Date(event.end_at).getTime();
    if (Number.isNaN(startMs)) continue;
    const keys = eventDayKeys(event, timeZone);
    if (!keys.includes(dayKey)) continue;
    // Multi-day timed events are rendered once in the all-day row, not in every day grid.
    if (keys.length !== 1) continue;
    const startParts = getZonedParts(startMs, timeZone);
    const startKey = civilKey(civilOfParts(startParts));
    if (startKey !== dayKey) continue;
    const startMin = startParts.hour * 60 + startParts.minute;
    const endParts = getZonedParts(Number.isNaN(endMs) ? startMs + 30 * 60_000 : endMs - 1, timeZone);
    const endKey = civilKey(civilOfParts(endParts));
    let endMin: number;
    if (endKey !== dayKey) {
      endMin = 1440;
    } else {
      endMin = endParts.hour * 60 + endParts.minute + (endParts.second > 0 ? 1 : 0);
    }
    if (endMin <= startMin) endMin = Math.min(1440, startMin + 15);
    entries.push({ event, startMin, endMin });
  }
  entries.sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  return entries;
}

/** Assigns columns to overlapping timed entries. */
export function layoutTimedEntries(entries: TimedEntry[]): PositionedTimedEvent[] {
  const sorted = [...entries].sort((a, b) => a.startMin - b.startMin || a.endMin - b.endMin);
  const result: PositionedTimedEvent[] = [];
  let index = 0;

  while (index < sorted.length) {
    const cluster: TimedEntry[] = [];
    let clusterEnd = -1;
    let next = index;
    while (next < sorted.length) {
      const candidate = sorted[next];
      if (!candidate) break;
      if (cluster.length > 0 && candidate.startMin >= clusterEnd) break;
      cluster.push(candidate);
      clusterEnd = Math.max(clusterEnd, candidate.endMin);
      next += 1;
    }

    const colEnds: number[] = [];
    const placed: Array<{ entry: TimedEntry; col: number }> = [];
    for (const entry of cluster) {
      let col = colEnds.findIndex((end) => end <= entry.startMin);
      if (col === -1) {
        col = colEnds.length;
        colEnds.push(entry.endMin);
      } else {
        colEnds[col] = entry.endMin;
      }
      placed.push({ entry, col });
    }
    const cols = Math.max(1, colEnds.length);
    for (const { entry, col } of placed) {
      result.push({ ...entry, col, cols });
    }
    index = next;
  }

  return result;
}

export interface DayBuckets {
  allDay: Map<string, CalendarEvent[]>;
  timed: Map<string, PositionedTimedEvent[]>;
  sorted: CalendarEvent[];
}

export function buildWeekBuckets(
  events: CalendarEvent[],
  dayKeys: string[],
  timeZone: string,
): DayBuckets {
  const allDay = new Map<string, CalendarEvent[]>();
  const timed = new Map<string, PositionedTimedEvent[]>();
  for (const key of dayKeys) {
    allDay.set(key, []);
    timed.set(key, []);
  }
  const sorted = [...events].sort(
    (a, b) => new Date(a.start_at).getTime() - new Date(b.start_at).getTime(),
  );
  for (const event of sorted) {
    const keys = eventDayKeys(event, timeZone).filter((key) => dayKeys.includes(key));
    if (keys.length === 0) continue;
    const multiDayTimed = !event.all_day && keys.length > 1;
    if (event.all_day || multiDayTimed) {
      for (const key of keys) allDay.get(key)?.push(event);
    }
  }
  for (const key of dayKeys) {
    timed.set(key, layoutTimedEntries(timedEntriesForDay(events, key, timeZone)));
  }
  return { allDay, timed, sorted };
}

export function currentTimeMinutes(now: Date, timeZone: string): number {
  const p = getZonedParts(now, timeZone);
  return p.hour * 60 + p.minute + p.second / 60;
}

export function dayKeyToMidnight(key: string, timeZone: string): Date {
  const [y, m, d] = key.split('-').map(Number);
  return zonedMidnight({ year: y ?? 1970, month: m ?? 1, day: d ?? 1 }, timeZone);
}

export function eventTone(event: CalendarEvent): number {
  let hash = 0;
  const source = `${event.source_account_id}:${event.id}`;
  for (let i = 0; i < source.length; i += 1) {
    hash = (hash * 31 + source.charCodeAt(i)) >>> 0;
  }
  return hash % 5;
}

export function dateKeyOfLocal(value: string | Date, timeZone: string): string {
  return localDayKey(value, timeZone);
}
