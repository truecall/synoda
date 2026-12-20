export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  weekday: number;
}

export interface CivilDate {
  year: number;
  month: number;
  day: number;
}

export interface WeekDay {
  key: string;
  weekdayShort: string;
  weekdayLong: string;
  dayNum: number;
  monthShort: string;
  isToday: boolean;
  civil: CivilDate;
  date: Date;
}

export interface WeekInfo {
  days: WeekDay[];
  start: Date;
  end: Date;
  startCivil: CivilDate;
  label: string;
}

const WEEKDAY_SHORT = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const WEEKDAY_LONG = [
  'воскресенье',
  'понедельник',
  'вторник',
  'среда',
  'четверг',
  'пятница',
  'суббота',
];

const DAY_MS = 86_400_000;

export function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

export function getBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export function safeTimeZone(timeZone: string | null | undefined): string {
  const candidate = (timeZone || '').trim();
  if (!candidate) return 'UTC';
  try {
    new Intl.DateTimeFormat('ru-RU', { timeZone: candidate }).format(new Date());
    return candidate;
  } catch {
    return 'UTC';
  }
}

export function toDate(value: string | number | Date): Date {
  if (value instanceof Date) return value;
  return new Date(value);
}

/** Calendar parts of an instant in an IANA timezone. */
export function getZonedParts(value: string | number | Date, timeZone: string): ZonedParts {
  const date = toDate(value);
  const tz = safeTimeZone(timeZone);
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
  } catch {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'UTC',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
  }
  const map: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== 'literal') map[part.type] = Number(part.value);
  }
  const year = map.year ?? 1970;
  const month = map.month ?? 1;
  const day = map.day ?? 1;
  const hour = (map.hour ?? 0) % 24;
  const minute = map.minute ?? 0;
  const second = map.second ?? 0;
  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
  };
}

export function civilOfParts(parts: ZonedParts): CivilDate {
  return { year: parts.year, month: parts.month, day: parts.day };
}

export function civilKey(civil: CivilDate): string {
  return `${civil.year}-${pad2(civil.month)}-${pad2(civil.day)}`;
}

export function localDayKey(value: string | number | Date, timeZone: string): string {
  return civilKey(civilOfParts(getZonedParts(value, timeZone)));
}

export function addCivilDays(civil: CivilDate, days: number): CivilDate {
  const date = new Date(Date.UTC(civil.year, civil.month - 1, civil.day + days));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

/** Converts a wall-clock time in a timezone to a UTC Date (handles DST via two passes). */
export function zonedDateTimeToUtc(
  civil: CivilDate,
  hour: number,
  minute: number,
  timeZone: string,
  second = 0,
): Date {
  const tz = safeTimeZone(timeZone);
  const target = Date.UTC(civil.year, civil.month - 1, civil.day, hour, minute, second);
  let ts = target;
  for (let i = 0; i < 3; i += 1) {
    const p = getZonedParts(new Date(ts), tz);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const diff = target - asUtc;
    if (diff === 0) break;
    ts += diff;
  }
  return new Date(ts);
}

export function zonedMidnight(civil: CivilDate, timeZone: string): Date {
  return zonedDateTimeToUtc(civil, 0, 0, timeZone);
}

/** Converts `<input type="datetime-local">` wall time in `timeZone` to ISO UTC. */
export function localInputToIso(value: string, timeZone: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  return zonedDateTimeToUtc({ year, month, day }, hour, minute, timeZone).toISOString();
}

/** Formats an instant for `<input type="datetime-local">` in `timeZone`. */
export function isoToLocalInput(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const p = getZonedParts(date, timeZone);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}T${pad2(p.hour)}:${pad2(p.minute)}`;
}

function formatWithIntl(
  value: string | number | Date,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
  locale = 'ru-RU',
): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return '';
  try {
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: safeTimeZone(timeZone) }).format(date);
  } catch {
    return '';
  }
}

function tidyRussianDate(value: string): string {
  return value.replace(/\s*г\.$/, '').replace(/,/g, ',').trim();
}

export function formatTime(value: string | number | Date, timeZone: string): string {
  return formatWithIntl(value, timeZone, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

export function formatShortDate(value: string | number | Date, timeZone: string): string {
  return tidyRussianDate(
    formatWithIntl(value, timeZone, { day: 'numeric', month: 'short' }),
  ).replace(/\.$/, '');
}

export function formatShortDateTime(value: string | number | Date, timeZone: string, withYear = false): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return '';
  const dayMonth = formatWithIntl(date, timeZone, {
    day: 'numeric',
    month: 'short',
    ...(withYear ? { year: 'numeric' } : {}),
  })
    .replace(/\./g, '')
    .replace(/\s*г$/, '');
  return `${dayMonth}, ${formatTime(date, timeZone)}`;
}

export function formatLongDate(value: string | number | Date, timeZone: string, withYear = false): string {
  const text = tidyRussianDate(
    formatWithIntl(value, timeZone, {
      weekday: 'long',
      day: 'numeric',
      month: 'long',
      ...(withYear ? { year: 'numeric' } : {}),
    }),
  );
  return text ? text[0]!.toUpperCase() + text.slice(1) : '';
}

export function formatFullDateTime(value: string | number | Date, timeZone: string): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return '';
  const day = formatWithIntl(date, timeZone, { day: 'numeric', month: 'long', year: 'numeric' }).replace(/\s*г\.$/, '');
  return `${day}, ${formatTime(date, timeZone)}`;
}

export function formatDayLabel(civil: CivilDate, withYear = true): string {
  return `${civil.day} ${formatMonthLong(civil)}${withYear ? ` ${civil.year}` : ''}`;
}

export function formatMonthShort(civil: CivilDate): string {
  return new Intl.DateTimeFormat('ru-RU', { month: 'short', timeZone: 'UTC' })
    .format(new Date(Date.UTC(civil.year, civil.month - 1, civil.day)))
    .replace(/\.$/, '');
}

export function formatMonthLong(civil: CivilDate): string {
  // Adding the day makes Intl use the genitive case: «20 декабря» instead of «декабрь».
  const parts = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).formatToParts(new Date(Date.UTC(civil.year, civil.month - 1, civil.day)));
  return parts.find((part) => part.type === 'month')?.value ?? '';
}

export function formatRelative(value: string | number | Date, timeZone: string, now: Date = new Date()): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return '';
  const diff = now.getTime() - date.getTime();
  if (diff >= 0 && diff < 60_000) return 'только что';
  if (diff > 0 && diff < 3_600_000) return `${Math.floor(diff / 60_000)} мин назад`;

  const nowCivil = civilOfParts(getZonedParts(now, timeZone));
  const thenCivil = civilOfParts(getZonedParts(date, timeZone));
  const nowDay = Date.UTC(nowCivil.year, nowCivil.month - 1, nowCivil.day);
  const thenDay = Date.UTC(thenCivil.year, thenCivil.month - 1, thenCivil.day);
  const dayDelta = Math.round((nowDay - thenDay) / DAY_MS);
  const time = formatTime(date, timeZone);
  if (dayDelta === 0) return `сегодня, ${time}`;
  if (dayDelta === 1) return `вчера, ${time}`;
  if (dayDelta === -1) return `завтра, ${time}`;
  return formatShortDateTime(date, timeZone, nowCivil.year !== thenCivil.year);
}

export function formatAgendaTime(value: string | number | Date, timeZone: string, now: Date = new Date()): string {
  const date = toDate(value);
  if (Number.isNaN(date.getTime())) return '';
  const nowCivil = civilOfParts(getZonedParts(now, timeZone));
  const thenCivil = civilOfParts(getZonedParts(date, timeZone));
  const dayDelta = Math.round(
    (Date.UTC(thenCivil.year, thenCivil.month - 1, thenCivil.day) -
      Date.UTC(nowCivil.year, nowCivil.month - 1, nowCivil.day)) /
      DAY_MS,
  );
  const time = formatTime(date, timeZone);
  if (dayDelta === 0) return `Сегодня, ${time}`;
  if (dayDelta === 1) return `Завтра, ${time}`;
  return formatShortDateTime(date, timeZone, nowCivil.year !== thenCivil.year);
}

export function isSameZonedDay(a: string | number | Date, b: string | number | Date, timeZone: string): boolean {
  return localDayKey(a, timeZone) === localDayKey(b, timeZone);
}

export function startOfZonedWeek(now: Date, timeZone: string, weekOffset = 0): WeekInfo {
  const todayCivil = civilOfParts(getZonedParts(now, timeZone));
  const dow = new Date(Date.UTC(todayCivil.year, todayCivil.month - 1, todayCivil.day)).getUTCDay();
  const sinceMonday = (dow + 6) % 7;
  const startCivil = addCivilDays(todayCivil, -sinceMonday + weekOffset * 7);
  const days: WeekDay[] = [];
  for (let i = 0; i < 7; i += 1) {
    const civil = addCivilDays(startCivil, i);
    const utcDate = new Date(Date.UTC(civil.year, civil.month - 1, civil.day));
    const weekday = utcDate.getUTCDay();
    days.push({
      key: civilKey(civil),
      weekdayShort: WEEKDAY_SHORT[weekday] ?? '',
      weekdayLong: WEEKDAY_LONG[weekday] ?? '',
      dayNum: civil.day,
      monthShort: formatMonthShort(civil),
      isToday: civilKey(civil) === civilKey(todayCivil) && weekOffset === 0,
      civil,
      date: zonedMidnight(civil, timeZone),
    });
  }
  const endCivil = addCivilDays(startCivil, 7);
  const start = zonedMidnight(startCivil, timeZone);
  const end = zonedMidnight(endCivil, timeZone);
  return { days, start, end, startCivil, label: formatWeekRangeLabel(days) };
}

export function formatWeekRangeLabel(days: WeekDay[]): string {
  const first = days[0];
  const last = days[days.length - 1];
  if (!first || !last) return '';
  const a = first.civil;
  const b = last.civil;
  const monthA = formatMonthLong(a);
  const monthB = formatMonthLong(b);
  if (a.year === b.year && a.month === b.month) {
    return `${a.day}–${b.day} ${monthA} ${b.year}`;
  }
  if (a.year === b.year) {
    return `${a.day} ${monthA} – ${b.day} ${monthB} ${b.year}`;
  }
  return `${a.day} ${monthA} ${a.year} – ${b.day} ${monthB} ${b.year}`;
}

export type GreetingKind = 'morning' | 'day' | 'evening' | 'night';

export function getGreetingKind(now: Date, timeZone: string): GreetingKind {
  const hour = getZonedParts(now, timeZone).hour;
  if (hour >= 5 && hour < 12) return 'morning';
  if (hour >= 12 && hour < 18) return 'day';
  if (hour >= 18 && hour < 23) return 'evening';
  return 'night';
}

export function greetingText(kind: GreetingKind): string {
  switch (kind) {
    case 'morning':
      return 'Доброе утро';
    case 'day':
      return 'Добрый день';
    case 'evening':
      return 'Добрый вечер';
    default:
      return 'Доброй ночи';
  }
}

export interface SnoozeOption {
  id: string;
  label: string;
  hint: string;
  until: string;
  disabled: boolean;
}

export function getSnoozeOptions(now: Date, timeZone: string): SnoozeOption[] {
  const today = civilOfParts(getZonedParts(now, timeZone));
  const tomorrow = addCivilDays(today, 1);
  const evening = zonedDateTimeToUtc(today, 19, 0, timeZone);
  const morning = zonedDateTimeToUtc(tomorrow, 9, 0, timeZone);
  const inThreeDays = new Date(now.getTime() + 3 * DAY_MS);
  return [
    {
      id: 'hour',
      label: 'Через 1 час',
      hint: formatAgendaTime(new Date(now.getTime() + 3_600_000), timeZone, now),
      until: new Date(now.getTime() + 3_600_000).toISOString(),
      disabled: false,
    },
    {
      id: 'evening',
      label: 'Сегодня вечером',
      hint: '19:00',
      until: evening.toISOString(),
      disabled: evening.getTime() <= now.getTime(),
    },
    {
      id: 'morning',
      label: 'Завтра утром',
      hint: '09:00',
      until: morning.toISOString(),
      disabled: false,
    },
    {
      id: 'three-days',
      label: 'Через 3 дня',
      hint: formatAgendaTime(inThreeDays, timeZone, now),
      until: inThreeDays.toISOString(),
      disabled: false,
    },
  ];
}

export function formatDuration(startIso: string, endIso: string, _timeZone: string): string {
  const start = new Date(startIso).getTime();
  const end = new Date(endIso).getTime();
  if (Number.isNaN(start) || Number.isNaN(end)) return '';
  const minutes = Math.max(0, Math.round((end - start) / 60_000));
  if (minutes < 60) return `${minutes} мин`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours >= 24) return `${Math.floor(hours / 24)} дн`;
  return rest ? `${hours} ч ${rest} мин` : `${hours} ч`;
}

export function formatInterval(startIso: string, endIso: string, timeZone: string): string {
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (Number.isNaN(start.getTime())) return '';
  const startTime = formatTime(start, timeZone);
  const endTime = Number.isNaN(end.getTime()) ? '' : formatTime(end, timeZone);
  return endTime ? `${startTime}–${endTime}` : startTime;
}

/** 15:42 → 15:42:07 type helpers for compact clock rendering. */
export function clockParts(now: Date, timeZone: string): { hm: string; seconds: string; dateKey: string } {
  const p = getZonedParts(now, timeZone);
  return {
    hm: `${pad2(p.hour)}:${pad2(p.minute)}`,
    seconds: pad2(p.second),
    dateKey: `${p.year}-${pad2(p.month)}-${pad2(p.day)}`,
  };
}
