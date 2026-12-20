import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  Clock3,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Globe2,
  Inbox,
  ListTodo,
  Mail,
  Plug,
  ShieldCheck,
  Sparkles,
  Sun,
  type LucideIcon,
} from 'lucide-react';
import { useAuth } from '../app/AuthProvider';
import { useWorkspace } from '../app/WorkspaceProvider';
import { NoWorkspaceState } from '../features/workspaces/NoWorkspaceState';
import { EventDrawer } from '../features/events/EventDrawer';
import {
  Button,
  EmptyState,
  ErrorState,
  Skeleton,
  cn,
} from '../components/ui';
import { IntegrationStatusBadge, PriorityBadge } from '../components/Badges';
import { SourceIcon } from '../components/SourceIcon';
import { api, getErrorMessage } from '../lib/api';
import {
  clockParts,
  formatAgendaTime,
  formatLongDate,
  formatRelative,
  formatShortDate,
  getGreetingKind,
  greetingText,
  safeTimeZone,
} from '../lib/dates';
import { eventTypeLabel } from '../lib/labels';
import type {
  DashboardResponse,
  DashboardUpcoming,
  EventItem,
  WeatherResponse,
} from '../lib/types';

function pickWeatherIcon(data: WeatherResponse): LucideIcon {
  const description = (data.description ?? '').toLowerCase();
  const code = data.weather_code ?? 0;
  if (description.includes('гроз') || code >= 95) return CloudLightning;
  if (description.includes('снег') || [71, 73, 75, 77, 85, 86].includes(code)) return CloudSnow;
  if (description.includes('дожд') || [51, 53, 55, 61, 63, 65, 80, 81, 82].includes(code)) return CloudRain;
  if (description.includes('туман') || [45, 48].includes(code)) return CloudFog;
  if ((data.temperature_c ?? 0) >= 24 && [0, 1].includes(code)) return Sun;
  return CloudSun;
}

function formatTemperature(value: number | undefined): string {
  if (value === undefined || value === null || Number.isNaN(value)) return '—';
  const rounded = Math.round(value);
  return `${rounded > 0 ? '+' : ''}${rounded}°`;
}

function DashboardSkeleton() {
  return (
    <div className="page dashboard-page" aria-label="Загружаем главную">
      <div className="dash-head">
        <div className="dash-head__main">
          <Skeleton width={190} height={12} />
          <Skeleton width="72%" height={44} style={{ marginTop: 20 }} />
          <Skeleton width="48%" height={44} style={{ marginTop: 8 }} />
        </div>
        <div className="dash-head__aside">
          <div className="card dash-skeleton-clock">
            <Skeleton width={140} height={46} />
            <Skeleton width={110} height={12} />
          </div>
        </div>
      </div>
      <div className="dash-layout">
        <div className="dash-main">
          <div className="card dash-skeleton-hero">
            <Skeleton width="30%" height={12} />
            <Skeleton width="68%" height={30} style={{ marginTop: 24 }} />
            <Skeleton width="100%" height={14} style={{ marginTop: 18 }} />
            <Skeleton width="92%" height={14} style={{ marginTop: 8 }} />
            <Skeleton width={190} height={40} radius={12} style={{ marginTop: 28 }} />
          </div>
          <div>
            <Skeleton width={220} height={22} />
            <div className="attention-grid" style={{ marginTop: 16 }}>
              {[0, 1, 2, 3].map((key) => (
                <div className="card dash-skeleton-card" key={key}>
                  <Skeleton width="40%" height={12} />
                  <Skeleton width="86%" height={18} style={{ marginTop: 18 }} />
                  <Skeleton width="100%" height={12} style={{ marginTop: 14 }} />
                  <Skeleton width="74%" height={12} style={{ marginTop: 7 }} />
                </div>
              ))}
            </div>
          </div>
          <div className="card dash-skeleton-feed">
            {[0, 1, 2, 3].map((key) => (
              <div className="dash-skeleton-feed__row" key={key}>
                <Skeleton width={38} height={38} radius={11} />
                <div className="dash-skeleton-feed__copy">
                  <Skeleton width="28%" height={11} />
                  <Skeleton width="68%" height={15} />
                  <Skeleton width="92%" height={11} />
                </div>
              </div>
            ))}
          </div>
        </div>
        <aside className="dash-rail">
          {[0, 1, 2].map((key) => (
            <div className="card dash-skeleton-rail" key={key}>
              <Skeleton width="44%" height={16} />
              <Skeleton width="100%" height={12} style={{ marginTop: 20 }} />
              <Skeleton width="86%" height={12} style={{ marginTop: 10 }} />
              <Skeleton width="70%" height={12} style={{ marginTop: 10 }} />
            </div>
          ))}
        </aside>
      </div>
    </div>
  );
}

function AttentionCard({
  event,
  timeZone,
  onOpen,
}: {
  event: EventItem;
  timeZone: string;
  onOpen: () => void;
}) {
  return (
    <button type="button" className="attention-card" onClick={onOpen}>
      <span className="attention-card__top">
        <span className="attention-card__source">
          <SourceIcon type={event.source.type} size="sm" />
          <span>{event.source.name}</span>
        </span>
        <PriorityBadge priority={event.priority} />
      </span>
      <span className="attention-card__subject">{event.subject}</span>
      {event.preview && <span className="attention-card__preview">{event.preview}</span>}
      <span className="attention-card__foot">
        <span className="attention-card__reasons">
          {event.priority_reasons.slice(0, 2).map((reason) => (
            <span className="reason-chip reason-chip--tight" key={reason} title={reason}>
              <Sparkles size={11} aria-hidden="true" />
              <span>{reason}</span>
            </span>
          ))}
          {event.priority_reasons.length === 0 && (
            <span className="reason-chip reason-chip--tight">
              <Sparkles size={11} aria-hidden="true" />
              <span>{eventTypeLabel(event.event_type)}</span>
            </span>
          )}
        </span>
        <span className="attention-card__time" title={event.occurred_at}>
          {formatRelative(event.occurred_at, timeZone)}
        </span>
      </span>
    </button>
  );
}

function FeedRow({
  event,
  timeZone,
  onOpen,
}: {
  event: EventItem;
  timeZone: string;
  onOpen: () => void;
}) {
  return (
    <button type="button" className={cn('feed-row', !event.state.read && 'feed-row--unread')} onClick={onOpen}>
      <SourceIcon type={event.source.type} size="md" />
      <span className="feed-row__copy">
        <span className="feed-row__meta">
          <span>{event.source.name}</span>
          {event.actor_name && (
            <>
              <span aria-hidden="true">·</span>
              <span>{event.actor_name}</span>
            </>
          )}
          <span aria-hidden="true">·</span>
          <span>{formatRelative(event.occurred_at, timeZone)}</span>
        </span>
        <span className="feed-row__subject">{event.subject}</span>
        {event.preview && <span className="feed-row__preview">{event.preview}</span>}
      </span>
      <span className="feed-row__side">
        <PriorityBadge priority={event.priority} compact />
        <span className="feed-row__state">
          {event.state.read ? (
            <>
              <Mail size={14} aria-hidden="true" />
              <span>Прочитано</span>
            </>
          ) : (
            <>
              <span className="unread-dot" aria-hidden="true" />
              <span>Новое</span>
            </>
          )}
        </span>
      </span>
    </button>
  );
}

function UpcomingRow({
  item,
  timeZone,
  onOpen,
}: {
  item: DashboardUpcoming;
  timeZone: string;
  onOpen: () => void;
}) {
  const overdue = Boolean(item.overdue);
  const isCalendar = item.kind === 'calendar';
  const timeLabel =
    isCalendar && item.all_day
      ? `Весь день · ${formatShortDate(item.sort_at, timeZone)}`
      : formatAgendaTime(item.sort_at, timeZone);
  return (
    <button type="button" className={cn('agenda-item', overdue && 'agenda-item--overdue')} onClick={onOpen}>
      <span className="agenda-item__icon" aria-hidden="true">
        {isCalendar ? <CalendarDays size={16} /> : <ListTodo size={16} />}
      </span>
      <span className="agenda-item__copy">
        <span className="agenda-item__when">
          {timeLabel}
          {overdue && (
            <span className="agenda-item__overdue">
              <AlertTriangle size={11} aria-hidden="true" />
              Просрочено
            </span>
          )}
        </span>
        <span className="agenda-item__title">{item.title}</span>
        <span className="agenda-item__meta">
          {item.source_name ?? (isCalendar ? 'Календарь' : 'SYNODA')}
          {item.location ? ` · ${item.location}` : ''}
        </span>
      </span>
    </button>
  );
}

export default function DashboardPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { workspaceId, currentWorkspace } = useWorkspace();
  const tz = safeTimeZone(user?.timezone);
  const [now, setNow] = useState(() => new Date());
  const [openEventId, setOpenEventId] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const dashboardQuery = useQuery({
    queryKey: ['dashboard', workspaceId],
    queryFn: () => api.get<DashboardResponse>('/dashboard', { workspace_id: workspaceId }),
    enabled: Boolean(workspaceId),
  });

  const weatherQuery = useQuery({
    queryKey: ['weather', workspaceId],
    queryFn: () => api.get<WeatherResponse>('/weather', { workspace_id: workspaceId }),
    enabled: Boolean(workspaceId),
    staleTime: 5 * 60_000,
    retry: false,
  });

  const clock = useMemo(() => clockParts(now, tz), [now, tz]);
  const greetingKind = getGreetingKind(now, tz);

  if (!workspaceId) return <NoWorkspaceState title="Главная" />;

  if (dashboardQuery.isPending) return <DashboardSkeleton />;

  if (dashboardQuery.isError) {
    return (
      <div className="page dashboard-page">
        <div className="dash-head">
          <div className="dash-head__main">
            <div className="eyebrow">Главная</div>
            <h1 className="dash-greeting">
              {greetingText(greetingKind)}, <em>{user?.display_name || 'друг'}</em>.
            </h1>
          </div>
        </div>
        <div className="card">
          <ErrorState
            title="Не удалось собрать картину дня"
            message={getErrorMessage(dashboardQuery.error)}
            onRetry={() => void dashboardQuery.refetch()}
          />
        </div>
      </div>
    );
  }

  const data = dashboardQuery.data;
  const weather = weatherQuery.data;
  const weatherAvailable = Boolean(weather?.available);
  const WeatherIcon = weatherAvailable && weather ? pickWeatherIcon(weather) : CloudSun;
  const agent = data.agent;
  const agentReady = agent.configured && agent.allowed_for_workspace;
  const agentLabel = !agent.configured
    ? 'Модель не настроена'
    : !agent.allowed_for_workspace
      ? 'Внешняя модель закрыта'
      : 'Готов помочь';
  const greetingName = data.greeting_name || user?.display_name || 'друг';
  const workspaceKindLabel = data.workspace.kind === 'work' ? 'Работа' : 'Личное';

  return (
    <div className="page dashboard-page">
      <div className="dash-head">
        <div className="dash-head__main">
          <div className="eyebrow dash-head__eyebrow">
            <span>{workspaceKindLabel}</span>
            <span className="eyebrow-dot" aria-hidden="true" />
            <span>{formatLongDate(now, tz, false)}</span>
          </div>
          <h1 className="dash-greeting">
            {greetingText(greetingKind)}, <em>{greetingName}</em>.
          </h1>
          <p className="dash-head__workspace">
            Пространство <strong>{data.workspace.name}</strong>
            {currentWorkspace && currentWorkspace.id !== data.workspace.id ? ` · ${currentWorkspace.name}` : ''}
          </p>
        </div>
        <div className="dash-head__aside">
          {weatherAvailable && weather && (
            <div className="weather-chip" title={weather.description ?? 'Погода'}>
              <span className="weather-chip__icon" aria-hidden="true">
                <WeatherIcon size={25} strokeWidth={1.7} />
              </span>
              <span className="weather-chip__copy">
                <span className="weather-chip__temp">
                  {formatTemperature(weather.temperature_c)}
                  <span className="weather-chip__desc">{weather.description ?? ''}</span>
                </span>
                <span className="weather-chip__meta">
                  {weather.city ?? ''}
                  {weather.feels_like_c !== undefined ? ` · ощущается ${formatTemperature(weather.feels_like_c)}` : ''}
                </span>
              </span>
            </div>
          )}
          <div className="dash-clock" aria-label={`Местное время ${clock.hm}`}>
            <div className="dash-clock__time" aria-hidden="true">
              {clock.hm}
              <span className="dash-clock__seconds">:{clock.seconds}</span>
            </div>
            <div className="dash-clock__zone">
              <Globe2 size={13} aria-hidden="true" />
              <span>{tz}</span>
            </div>
          </div>
        </div>
      </div>

      <div className="dash-layout">
        <div className="dash-main">
          <section className="summary-card" aria-labelledby="summary-headline">
            <span className="summary-card__orbit summary-card__orbit--one" aria-hidden="true" />
            <span className="summary-card__orbit summary-card__orbit--two" aria-hidden="true" />
            <div className="summary-card__top">
              <span className="summary-card__kicker">
                <Sparkles size={15} aria-hidden="true" />
                Сводка SYNODA
              </span>
              <span className="summary-card__mode" title="Сводка построена детерминированными правилами">
                по правилам
              </span>
            </div>
            <h2 id="summary-headline" className="summary-card__headline">
              {data.summary.headline}
            </h2>
            <p className="summary-card__text">{data.summary.text}</p>
            <div className="summary-card__foot">
              <Button
                variant="primary"
                className="summary-card__cta"
                onClick={() => navigate('/assistant')}
                leftIcon={<Sparkles size={17} aria-hidden="true" />}
                rightIcon={<ArrowRight size={17} aria-hidden="true" />}
              >
                Спросить ассистента
              </Button>
              <span className="summary-card__hint">
                {agentReady
                  ? `${agent.model ?? 'Модель'} · ${agent.location === 'local' ? 'локально' : 'внешний маршрут'}`
                  : 'Ассистент ждёт настройки ИИ-маршрута'}
              </span>
            </div>
          </section>

          <section className="dash-section" aria-labelledby="attention-title">
            <div className="section-head">
              <div>
                <div className="eyebrow">Не проходите мимо</div>
                <h2 id="attention-title" className="section-title">
                  Требует внимания
                  {data.counts.attention > 0 && <span className="section-count">{data.counts.attention}</span>}
                </h2>
              </div>
              <Link to="/inbox" className="text-link">
                <span>Все входящие</span>
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            </div>
            {data.attention.length === 0 ? (
              <div className="calm-card card">
                <span className="calm-card__icon" aria-hidden="true">
                  <CheckCircle2 size={22} />
                </span>
                <div>
                  <h3 className="calm-card__title">Срочных событий нет</h3>
                  <p className="calm-card__text">
                    Ничего не требует немедленного решения. Хороший момент, чтобы заглянуть в «Ближайшее» или
                    спросить ассистента о планах на день.
                  </p>
                </div>
              </div>
            ) : (
              <div className="attention-grid">
                {data.attention.map((event) => (
                  <AttentionCard
                    key={event.id}
                    event={event}
                    timeZone={tz}
                    onOpen={() => setOpenEventId(event.id)}
                  />
                ))}
              </div>
            )}
          </section>

          <section className="dash-section" aria-labelledby="feed-title">
            <div className="section-head">
              <div>
                <div className="eyebrow">Свежий срез</div>
                <h2 id="feed-title" className="section-title">
                  Лента
                  {data.feed.length > 0 && <span className="section-count section-count--muted">{data.feed.length}</span>}
                </h2>
              </div>
              <Link to="/inbox" className="text-link">
                <span>Открыть входящие</span>
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            </div>
            {data.feed.length === 0 ? (
              <div className="card">
                <EmptyState
                  icon={Inbox}
                  title="Пока нет событий"
                  description="Подключите почту, календарь, Bitrix24 или webhook — SYNODA соберёт входящий поток в одном месте."
                  action={
                    <Link to="/integrations" className="btn btn--primary btn--md">
                      <Plug size={17} aria-hidden="true" />
                      <span className="btn__label">Подключить источник</span>
                    </Link>
                  }
                />
              </div>
            ) : (
              <div className="feed-list">
                {data.feed.map((event) => (
                  <FeedRow
                    key={event.id}
                    event={event}
                    timeZone={tz}
                    onOpen={() => setOpenEventId(event.id)}
                  />
                ))}
              </div>
            )}
          </section>
        </div>

        <aside className="dash-rail" aria-label="Контекст дня">
          <section className="rail-card" aria-labelledby="upcoming-title">
            <div className="rail-card__head">
              <div>
                <div className="eyebrow">Что дальше</div>
                <h2 id="upcoming-title" className="rail-card__title">
                  Ближайшее
                </h2>
              </div>
              <CalendarDays size={18} className="rail-card__icon" aria-hidden="true" />
            </div>
            {data.upcoming.length === 0 ? (
              <EmptyState
                compact
                icon={Clock3}
                title="Впереди свободно"
                description="Нет ближайших встреч и задач со сроком."
              />
            ) : (
              <div className="agenda-list">
                {data.upcoming.map((item) => (
                  <UpcomingRow
                    key={`${item.kind}-${item.id}`}
                    item={item}
                    timeZone={tz}
                    onOpen={() => navigate(item.kind === 'calendar' ? '/calendar' : '/tasks')}
                  />
                ))}
              </div>
            )}
          </section>

          <section className={cn('rail-card', 'rail-agent', agentReady && 'rail-agent--ready')}>
            <div className="rail-card__head">
              <div>
                <div className="eyebrow">Второй пилот</div>
                <h2 className="rail-card__title">Ассистент</h2>
              </div>
              <span className={cn('status-dot', agentReady ? 'status-dot--green' : 'status-dot--amber')} aria-hidden="true" />
            </div>
            <div className="rail-agent__status">
              <span className={cn('badge', agentReady ? 'badge--green' : 'badge--amber')}>{agentLabel}</span>
              {agentReady && agent.model && <span className="rail-agent__model">{agent.model}</span>}
            </div>
            <p className="rail-agent__text">
              {!agent.configured
                ? 'ИИ-маршрут ещё не настроен. Пока ассистент не может отвечать, но история и память уже доступны.'
                : !agent.allowed_for_workspace
                  ? 'Для этого пространства внешняя модель отключена. Локальные маршруты и настройки — в разделе «ИИ и приватность».'
                  : 'Спросите о событиях, задачах или подготовьте черновик письма. Отправка — только с вашего подтверждения.'}
            </p>
            {agentReady ? (
              <Link to="/assistant" className="rail-link">
                <Sparkles size={15} aria-hidden="true" />
                <span>Открыть диалог</span>
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            ) : (
              <Link to="/settings#ai" className="rail-link">
                <ShieldCheck size={15} aria-hidden="true" />
                <span>Настроить ИИ-маршрут</span>
                <ArrowRight size={15} aria-hidden="true" />
              </Link>
            )}
          </section>

          <section className="rail-card" aria-labelledby="sources-title">
            <div className="rail-card__head">
              <div>
                <div className="eyebrow">Контур данных</div>
                <h2 id="sources-title" className="rail-card__title">
                  Источники
                </h2>
              </div>
              <Plug size={18} className="rail-card__icon" aria-hidden="true" />
            </div>
            {data.integrations.length === 0 ? (
              <EmptyState
                compact
                icon={Plug}
                title="Источники не подключены"
                description="Начните с демо-источника или подключите почту и календарь."
                action={
                  <Link to="/integrations" className="btn btn--secondary btn--sm">
                    <span className="btn__label">Подключить</span>
                  </Link>
                }
              />
            ) : (
              <>
                <div className="source-health-list">
                  {data.integrations.slice(0, 5).map((integration) => (
                    <div className="source-health" key={integration.id}>
                      <SourceIcon type={integration.connector_type} size="sm" />
                      <span className="source-health__copy">
                        <span className="source-health__name">{integration.display_name}</span>
                        {integration.is_stale ? (
                          <span className="source-health__stale">
                            <AlertTriangle size={11} aria-hidden="true" />
                            Данные устарели
                          </span>
                        ) : (
                          <span className="source-health__meta">
                            {integration.last_success_at
                              ? `Обновлено ${formatRelative(integration.last_success_at, tz)}`
                              : 'Ещё не синхронизировалось'}
                          </span>
                        )}
                      </span>
                      <IntegrationStatusBadge status={integration.status} />
                    </div>
                  ))}
                  {data.integrations.length > 5 && (
                    <div className="source-health__more">и ещё {data.integrations.length - 5}</div>
                  )}
                </div>
                <Link to="/integrations" className="rail-link">
                  <span>Все интеграции</span>
                  <ArrowRight size={15} aria-hidden="true" />
                </Link>
              </>
            )}
          </section>
        </aside>
      </div>

      <EventDrawer eventId={openEventId} onClose={() => setOpenEventId(null)} />
    </div>
  );
}
