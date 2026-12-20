import { describe, expect, it } from 'vitest';
import {
  formatWeekRangeLabel,
  getSnoozeOptions,
  isoToLocalInput,
  localInputToIso,
  startOfZonedWeek,
} from './dates';

describe('timezone-aware input conversion', () => {
  it('converts a local datetime in Yekaterinburg to UTC', () => {
    expect(localInputToIso('2026-12-20T15:00', 'Asia/Yekaterinburg')).toBe(
      '2026-12-20T10:00:00.000Z',
    );
  });

  it('round-trips an ISO instant back into the local input value', () => {
    expect(isoToLocalInput('2026-12-20T10:00:00.000Z', 'Asia/Yekaterinburg')).toBe('2026-12-20T15:00');
    expect(isoToLocalInput(null, 'UTC')).toBe('');
    expect(localInputToIso('not a date', 'UTC')).toBeNull();
  });
});

describe('Monday-based week in the user timezone', () => {
  const now = new Date('2026-12-20T10:00:00.000Z'); // Sunday afternoon in Yekaterinburg
  const week = startOfZonedWeek(now, 'Asia/Yekaterinburg', 0);

  it('starts on Monday local midnight and ends the following Monday local midnight', () => {
    expect(week.days).toHaveLength(7);
    expect(week.days[0]?.weekdayShort).toBe('пн');
    expect(week.days[6]?.weekdayShort).toBe('вс');
    expect(week.start.toISOString()).toBe('2026-12-13T19:00:00.000Z');
    expect(week.end.toISOString()).toBe('2026-12-20T19:00:00.000Z');
    expect(week.days[0]?.key).toBe('2026-12-14');
    expect(week.days[6]?.key).toBe('2026-12-20');
    expect(week.days[6]?.isToday).toBe(true);
    expect(week.days.slice(0, 6).every((day) => !day.isToday)).toBe(true);
  });

  it('produces a readable Russian range label and supports week offsets', () => {
    expect(week.label).toBe('14–20 декабря 2026');
    expect(formatWeekRangeLabel(week.days)).toBe('14–20 декабря 2026');
    const next = startOfZonedWeek(now, 'Asia/Yekaterinburg', 1);
    expect(next.days[0]?.key).toBe('2026-12-21');
    expect(next.days[6]?.key).toBe('2026-12-27');
    expect(next.days.some((day) => day.isToday)).toBe(false);
    expect(next.label).toBe('21–27 декабря 2026');
  });
});

describe('snooze presets', () => {
  it('computes future ISO timestamps and disables an evening that already passed', () => {
    const now = new Date('2026-12-20T15:20:00.000Z'); // 20:20 in Yekaterinburg
    const options = getSnoozeOptions(now, 'Asia/Yekaterinburg');
    const byId = Object.fromEntries(options.map((option) => [option.id, option]));
    expect(byId.hour?.until).toBe('2026-12-20T16:20:00.000Z');
    expect(byId.evening?.disabled).toBe(true);
    expect(byId.morning?.disabled).toBe(false);
    expect(byId.morning?.until).toBe('2026-12-21T04:00:00.000Z'); // 09:00 local next day
    expect(byId['three-days']?.until).toBe('2026-12-23T15:20:00.000Z');
  });
});
