import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock3,
  ExternalLink,
  Globe2,
  MapPin,
  Plug,
} from 'lucide-react';
import { useAuth } from '../app/AuthProvider';
import { useWorkspace } from '../app/WorkspaceProvider';
import { NoWorkspaceState } from '../features/workspaces/NoWorkspaceState';
import { Button, EmptyState, ErrorState, PageHeader, Skeleton, cn } from '../components/ui';
import { Modal } from '../components/Modal';
import { api, getErrorMessage } from '../lib/api';
import {
  formatFullDateTime,
  formatInterval,
  formatLongDate,
  formatTime,
  getZonedParts,
  localDayKey,
  pad2,
  safeTimeZone,
  startOfZonedWeek,
  type WeekInfo,
} from '../lib/dates';
import {
  buildWeekBuckets,
  currentTimeMinutes,
  eventDayKeys,
  eventTone,
} from '../lib/calendar';
import { safeExternalUrl } from '../lib/integrations';
import type { CalendarEvent, CalendarResponse, Integration } from '../lib/types';

const HOUR_HEIGHT = 48;

function formatEventWhen(event: CalendarEvent, timeZone: string): string {
  const startMs = new Date(event.start_at).getTime();
  const endMs = new Date(event.end_at).getTime();
  if (Number.isNaN(startMs)) return '';
  if (event.all_day) {
    const keys = eventDayKeys(event, timeZone);
    const endMoment = Number.isNaN(endMs) ? startMs : Math.max(startMs, endMs - 1);
    const startLabel = formatLongDate(startMs, timeZone, true);
    if (keys.length > 1 && localDayKey(startMs, timeZone) !== localDayKey(endMoment, timeZone)) {
      return `Весь день · ${startLabel} — ${formatLongDate(endMoment, timeZone, true)}`;
    }
    return `Весь день · ${startLabel}`;
  }
  if (localDayKey(startMs, timeZone) === localDayKey(endMs, timeZone)) {
    return `${formatLongDate(startMs, timeZone, true)} · ${formatInterval(event.start_at, event.end_at, timeZone)}`;
  }
  return `${formatFullDateTime(startMs, timeZone)} — ${formatFullDateTime(endMs, timeZone)}`;
}

function WeekGrid({
  events,
  week,
  timeZone,
  now,
  onSelect,
}: {
  events: CalendarEvent[];
  week: WeekInfo;
  timeZone: string;
  now: Date;
  onSelect: (event: CalendarEvent) => void;
}) {
  const dayKeys = week.days.map((day) => day.key);
  const buckets = useMemo(() => buildWeekBuckets(events, dayKeys, timeZone), [events, timeZone, week]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const nowMinutes = currentTimeMinutes(now, timeZone);

  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const hasToday = week.days.some((day) => day.isToday);
    const startHour = hasToday
      ? Math.max(6, Math.min(19, getZonedParts(new Date(), timeZone).hour - 1))
      : 8;
    scroller.scrollTop = startHour * HOUR_HEIGHT;
  }, [week, timeZone]);

  return (
    <div className="cal-week" aria-label="Недельная сетка календаря">
      <div className="cal-week__header">
        <div className="cal-gutter cal-gutter--head" aria-hidden="true" />
        {week.days.map((day) => (
          <div
            className={cn('cal-day-head', day.isToday && 'is-today')}
            key={day.key}
            aria-current={day.isToday ? 'date' : undefined}
          >
            <span className="cal-day-head__weekday">{day.weekdayShort}</span>
            <span className="cal-day-head__num">{day.dayNum}</span>
            <span className="cal-day-head__month">{day.monthShort}</span>
          </div>
        ))}
      </div>

      <div className="cal-allday">
        <div className="cal-gutter cal-allday__label">Весь день</div>
        {week.days.map((day) => {
          const allDay = buckets.allDay.get(day.key) ?? [];
          return (
            <div className="cal-allday__cell" key={day.key}>
              {allDay.map((event) => (
                <button
                  key={event.id}
                  type="button"
                  className={cn('cal-chip', `cal-tone-${eventTone(event)}`)}
                  onClick={() => onSelect(event)}
                  title={event.title}
                  aria-label={`${event.title} — весь день`}
                >
                  {event.title}
                </button>
              ))}
            </div>
          );
        })}
      </div>

      <div className="cal-scroll" ref={scrollRef}>
        <div className="cal-grid" style={{ height: 24 * HOUR_HEIGHT }}>
          <div className="cal-gutter cal-times" aria-hidden="true">
            {Array.from({ length: 24 }, (_, hour) => (
              <span className="cal-time-label" key={hour} style={{ top: hour * HOUR_HEIGHT }}>
                {pad2(hour)}:00
              </span>
            ))}
          </div>
          <div className="cal-columns">
            {week.days.map((day) => {
              const timed = buckets.timed.get(day.key) ?? [];
              return (
                <div className={cn('cal-col', day.isToday && 'is-today')} key={day.key}>
                  {day.isToday && nowMinutes >= 0 && nowMinutes < 1440 && (
                    <span
                      className="cal-now"
                      style={{ top: (nowMinutes / 60) * HOUR_HEIGHT }}
                      aria-hidden="true"
                    >
                      <span className="cal-now__dot" />
                    </span>
                  )}
                  {timed.map((entry) => {
                    const top = (entry.startMin / 60) * HOUR_HEIGHT + 2;
                    const height = Math.max(24, ((entry.endMin - entry.startMin) / 60) * HOUR_HEIGHT - 4);
                    const widthPct = 100 / entry.cols;
                    const leftPct = entry.col * widthPct;
                    const timeLabel = formatTime(entry.event.start_at, timeZone);
                    const compact = height < 60;
                    return (
                      <button
                        key={entry.event.id}
                        type="button"
                        className={cn(
                          'cal-event',
                          compact && 'cal-event--compact',
                          `cal-tone-${eventTone(entry.event)}`,
                        )}
                        style={{
                          top,
                          height,
                          left: `calc(${leftPct}% + 2px)`,
                          width: `calc(${widthPct}% - 4px)`,
                        }}
                        onClick={() => onSelect(entry.event)}
                        title={`${timeLabel} · ${entry.event.title}`}
                        aria-label={`${timeLabel}, ${entry.event.title}`}
                      >
                        <span className="cal-event__time">{timeLabel}</span>
                        <span className="cal-event__title">{entry.event.title}</span>
                        {height >= 62 && entry.event.location && (
                          <span className="cal-event__location">{entry.event.location}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function AgendaView({
  events,
  week,
  timeZone,
  onSelect,
}: {
  events: CalendarEvent[];
  week: WeekInfo;
  timeZone: string;
  onSelect: (event: CalendarEvent) => void;
}) {
  return (
    <div className="cal-agenda" aria-label="Список событий недели">
      {week.days.map((day) => {
        const dayEvents = events
          .filter((event) => localDayKey(event.start_at, timeZone) === day.key)
          .sort((a, b) => new Date(a.start_at).getTime() - new Date(b.start_at).getTime());
        return (
          <section className={cn('cal-agenda-day', day.isToday && 'is-today')} key={day.key}>
            <div className="cal-agenda-day__head">
              <span className="cal-agenda-day__date">
                {day.weekdayLong[0]?.toUpperCase() + day.weekdayLong.slice(1)}, {day.dayNum} {day.monthShort}
              </span>
              {day.isToday && <span className="cal-agenda-day__today">Сегодня</span>}
            </div>
            {dayEvents.length === 0 ? (
              <div className="cal-agenda-day__empty">Нет встреч</div>
            ) : (
              <div className="cal-agenda-list">
                {dayEvents.map((event) => (
                  <button
                    type="button"
                    className={cn('cal-agenda-item', `cal-tone-${eventTone(event)}`)}
                    key={event.id}
                    onClick={() => onSelect(event)}
                  >
                    <span className="cal-agenda-item__time">
                      {event.all_day ? 'Весь день' : formatInterval(event.start_at, event.end_at, timeZone)}
                    </span>
                    <span className="cal-agenda-item__copy">
                      <span className="cal-agenda-item__title">{event.title}</span>
                      {event.location && (
                        <span className="cal-agenda-item__meta">
                          <MapPin size={12} aria-hidden="true" />
                          {event.location}
                        </span>
                      )}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

function CalendarSkeleton() {
  return (
    <div className="cal-card card" aria-label="Загружаем календарь">
      <div className="cal-toolbar">
        <Skeleton width={178} height={24} />
        <Skeleton width={220} height={38} radius={11} />
      </div>
      <div className="cal-skeleton-grid">
        {Array.from({ length: 7 }, (_, index) => (
          <div key={index} className="cal-skeleton-col">
            <Skeleton width={54} height={48} />
            {index % 2 === 0 && <Skeleton width="88%" height={62} radius={10} />}
          </div>
        ))}
      </div>
    </div>
  );
}

export default function CalendarPage() {
  const { user } = useAuth();
  const { workspaceId, currentWorkspace } = useWorkspace();
  const tz = safeTimeZone(user?.timezone);
  const [weekOffset, setWeekOffset] = useState(0);
  const [selectedEvent, setSelectedEvent] = useState<CalendarEvent | null>(null);
  const [now, setNow] = useState(() => new Date());
  const week = useMemo(() => startOfZonedWeek(new Date(), tz, weekOffset), [tz, weekOffset]);
  const from = week.start.toISOString();
  const to = week.end.toISOString();

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    setWeekOffset(0);
    setSelectedEvent(null);
  }, [workspaceId]);

  const calendarQuery = useQuery({
    queryKey: ['calendar', workspaceId, from, to],
    queryFn: () =>
      api.get<CalendarResponse>('/calendar', { workspace_id: workspaceId, from, to }),
    enabled: Boolean(workspaceId),
  });

  const integrationsQuery = useQuery({
    queryKey: ['integrations', workspaceId],
    queryFn: () => api.get<{ items: Integration[] }>('/integrations', { workspace_id: workspaceId }),
    enabled: Boolean(workspaceId),
    staleTime: 60_000,
  });

  const accountsById = useMemo(() => {
    const map = new Map<string, Integration>();
    for (const account of integrationsQuery.data?.items ?? []) map.set(account.id, account);
    return map;
  }, [integrationsQuery.data]);

  if (!workspaceId) return <NoWorkspaceState title="Календарь" />;

  const events = calendarQuery.data?.items ?? [];
  const selectedSource = selectedEvent
    ? (accountsById.get(selectedEvent.source_account_id)?.display_name ?? 'Календарь')
    : '';
  const selectedExternalUrl = safeExternalUrl(selectedEvent?.origin_url ?? null);
  const selectedStatusLabel =
    selectedEvent?.status === 'tentative'
      ? 'Под вопросом'
      : selectedEvent?.status === 'cancelled'
        ? 'Отменено'
        : null;

  return (
    <div className="page calendar-page">
      <PageHeader
        eyebrow={`${currentWorkspace?.name ?? 'Пространство'} · ритм недели`}
        title="Календарь"
        description="Неделя с понедельника по воскресенье. Встречи и события — в вашем часовом поясе."
      />

      <section className="cal-card card" aria-labelledby="cal-range">
        <div className="cal-toolbar">
          <div className="cal-toolbar__nav">
            <button
              type="button"
              className="icon-btn"
              onClick={() => setWeekOffset((value) => value - 1)}
              aria-label="Предыдущая неделя"
              title="Предыдущая неделя"
            >
              <ChevronLeft size={19} aria-hidden="true" />
            </button>
            <Button variant="secondary" size="sm" onClick={() => setWeekOffset(0)}>
              Сегодня
            </Button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setWeekOffset((value) => value + 1)}
              aria-label="Следующая неделя"
              title="Следующая неделя"
            >
              <ChevronRight size={19} aria-hidden="true" />
            </button>
          </div>
          <div className="cal-toolbar__range-wrap">
            <h2 id="cal-range" className="cal-toolbar__range">
              {week.label}
            </h2>
            <span className="cal-toolbar__tz" title="Часовой пояс из профиля">
              <Globe2 size={13} aria-hidden="true" />
              {tz}
            </span>
          </div>
          <div className="cal-toolbar__spacer" />
          <span className="cal-toolbar__hint">
            <Clock3 size={14} aria-hidden="true" />
            {weekOffset === 0 ? 'Текущая неделя' : weekOffset > 0 ? 'Будущая неделя' : 'Прошедшая неделя'}
          </span>
        </div>

        {calendarQuery.isPending && <CalendarSkeleton />}

        {calendarQuery.isError && (
          <div className="cal-state">
            <ErrorState
              title="Не удалось загрузить календарь"
              message={getErrorMessage(calendarQuery.error)}
              onRetry={() => void calendarQuery.refetch()}
            />
          </div>
        )}

        {!calendarQuery.isPending && !calendarQuery.isError && events.length === 0 && (
          <div className="cal-state cal-state--empty">
            <EmptyState
              icon={CalendarDays}
              title="Эта неделя свободна"
              description="В выбранном пространстве нет встреч на эти даты. Переключите неделю или подключите календарь — события появятся здесь автоматически."
              action={
                <div className="button-row button-row--center">
                  <Button
                    variant="secondary"
                    onClick={() => setWeekOffset((value) => value - 1)}
                    leftIcon={<ChevronLeft size={16} aria-hidden="true" />}
                  >
                    Предыдущая неделя
                  </Button>
                  {weekOffset !== 0 && (
                    <Button variant="ghost" onClick={() => setWeekOffset(0)}>
                      К текущей неделе
                    </Button>
                  )}
                  <Link to="/integrations" className="btn btn--secondary btn--md">
                    <Plug size={16} aria-hidden="true" />
                    <span className="btn__label">Подключить календарь</span>
                  </Link>
                </div>
              }
            />
          </div>
        )}

        {!calendarQuery.isPending && !calendarQuery.isError && events.length > 0 && (
          <>
            <div className="cal-week-wrap">
              <WeekGrid
                events={events}
                week={week}
                timeZone={tz}
                now={now}
                onSelect={setSelectedEvent}
              />
            </div>
            <AgendaView events={events} week={week} timeZone={tz} onSelect={setSelectedEvent} />
          </>
        )}
      </section>

      <Modal
        open={Boolean(selectedEvent)}
        onClose={() => setSelectedEvent(null)}
        title={selectedEvent?.title ?? 'Событие'}
        description={selectedEvent ? formatEventWhen(selectedEvent, tz) : undefined}
        size="md"
        footer={
          <Button variant="secondary" onClick={() => setSelectedEvent(null)}>
            Закрыть
          </Button>
        }
      >
        {selectedEvent && (
          <div className="cal-modal">
            <div className="cal-modal__chips">
              <span className="cal-modal__source">
                <CalendarDays size={14} aria-hidden="true" />
                {selectedSource}
              </span>
              {selectedStatusLabel && <span className="badge badge--amber">{selectedStatusLabel}</span>}
              {selectedEvent.all_day && <span className="badge badge--neutral">Весь день</span>}
            </div>
            <dl className="meta-grid">
              <div className="meta-grid__row">
                <dt>Когда</dt>
                <dd>{formatEventWhen(selectedEvent, tz)}</dd>
              </div>
              {selectedEvent.location && (
                <div className="meta-grid__row">
                  <dt>Где</dt>
                  <dd className="cal-modal__location">
                    <MapPin size={14} aria-hidden="true" />
                    {selectedEvent.location}
                  </dd>
                </div>
              )}
              <div className="meta-grid__row">
                <dt>Источник</dt>
                <dd>{selectedSource}</dd>
              </div>
              {selectedEvent.timezone && (
                <div className="meta-grid__row">
                  <dt>Часовой пояс события</dt>
                  <dd>{selectedEvent.timezone}</dd>
                </div>
              )}
            </dl>
            {selectedEvent.description && (
              <div className="cal-modal__description">
                <div className="event-detail__label">Описание</div>
                <p>{selectedEvent.description}</p>
              </div>
            )}
            {selectedExternalUrl && (
              <a
                className="btn btn--secondary btn--md cal-modal__external"
                href={selectedExternalUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span className="btn__label">Открыть в источнике</span>
                <ExternalLink size={15} aria-hidden="true" />
              </a>
            )}
            {!selectedEvent.description && (
              <p className="cal-modal__no-description">Описание не добавлено.</p>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
}
