import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  Archive,
  Inbox,
  Plug,
  Search,
  SearchX,
  Star,
  X,
} from 'lucide-react';
import { useAuth } from '../app/AuthProvider';
import { useWorkspace } from '../app/WorkspaceProvider';
import { NoWorkspaceState } from '../features/workspaces/NoWorkspaceState';
import { EventCard } from '../features/events/EventCard';
import { EventDrawer } from '../features/events/EventDrawer';
import { useEventActions } from '../features/events/useEventActions';
import {
  Button,
  EmptyState,
  ErrorState,
  PageHeader,
  Skeleton,
  Tabs,
  cn,
} from '../components/ui';
import { PriorityBadge } from '../components/Badges';
import { api, getErrorMessage } from '../lib/api';
import { safeTimeZone } from '../lib/dates';
import { useDebouncedValue } from '../lib/hooks';
import { FEED_TABS, PRIORITY_LABEL, PRIORITY_ORDER } from '../lib/labels';
import type {
  EventsPage,
  FeedStatus,
  Integration,
  Priority,
} from '../lib/types';

const VALID_STATUSES: FeedStatus[] = ['inbox', 'unread', 'important', 'snoozed', 'archived', 'all'];

function statusFromParam(value: string | null): FeedStatus {
  return VALID_STATUSES.includes(value as FeedStatus) ? (value as FeedStatus) : 'inbox';
}

function pluralEvents(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return 'событие';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'события';
  return 'событий';
}

function emptyCopy(status: FeedStatus, hasFilters: boolean): { title: string; description: string } {
  if (hasFilters) {
    return {
      title: 'Ничего не найдено',
      description: 'Попробуйте изменить запрос или снять часть фильтров — события могли не подойти под условия.',
    };
  }
  switch (status) {
    case 'unread':
      return {
        title: 'Всё прочитано',
        description: 'Непрочитанных событий нет. Новые появятся здесь, когда источники пришлют обновления.',
      };
    case 'important':
      return {
        title: 'Важное пока не отмечено',
        description: 'Отмечайте события звёздочкой — они соберутся здесь и останутся под рукой.',
      };
    case 'snoozed':
      return {
        title: 'Нет отложенных событий',
        description: 'Отложите событие на час, вечер или несколько дней — оно вернётся в нужный момент.',
      };
    case 'archived':
      return {
        title: 'Архив пуст',
        description: 'События, которые вы уберёте в архив, останутся здесь и не будут смешиваться с входящими.',
      };
    case 'all':
      return {
        title: 'Событий пока нет',
        description: 'Подключите первый источник — почту, календарь, Bitrix24 или webhook — и здесь появится поток.',
      };
    default:
      return {
        title: 'Входящие пусты',
        description: 'Хороший знак. Новые письма, задачи и обновления появятся здесь, как только их пришлют источники.',
      };
  }
}

function EventCardSkeletons() {
  return (
    <div className="inbox-list" aria-label="Загружаем события">
      {[0, 1, 2, 3].map((key) => (
        <div className="event-card event-card--skeleton" key={key}>
          <div className="event-card-skeleton__top">
            <Skeleton width={34} height={34} radius={10} />
            <Skeleton width={150} height={12} />
            <span style={{ flex: 1 }} />
            <Skeleton width={82} height={22} radius={7} />
          </div>
          <Skeleton width="72%" height={20} />
          <Skeleton width="96%" height={13} />
          <Skeleton width="84%" height={13} />
          <div className="event-card-skeleton__foot">
            <Skeleton width={92} height={22} radius={7} />
            <Skeleton width={150} height={22} radius={7} />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function InboxPage() {
  const { user } = useAuth();
  const { workspaceId, currentWorkspace } = useWorkspace();
  const tz = safeTimeZone(user?.timezone);
  const [searchParams, setSearchParams] = useSearchParams();
  const [status, setStatus] = useState<FeedStatus>(() => statusFromParam(searchParams.get('status')));
  const [priorities, setPriorities] = useState<Priority[]>([]);
  const [sourceId, setSourceId] = useState('');
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query.trim(), 300);
  const eventParam = searchParams.get('event');
  const actions = useEventActions(workspaceId);

  // A dashboard link or a typed URL can switch the tab via ?status=.
  useEffect(() => {
    const raw = searchParams.get('status');
    if (raw && VALID_STATUSES.includes(raw as FeedStatus)) {
      setStatus((current) => (current === raw ? current : (raw as FeedStatus)));
    }
  }, [searchParams]);

  useEffect(() => {
    setPriorities([]);
    setSourceId('');
    setQuery('');
  }, [workspaceId]);

  const patchParams = (patch: Record<string, string | null>) => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(patch)) {
          if (value === null || value === '') next.delete(key);
          else next.set(key, value);
        }
        return next;
      },
      { replace: true },
    );
  };

  const priorityParam = priorities.join(',');
  const eventsQuery = useInfiniteQuery({
    queryKey: ['events', workspaceId, status, priorityParam, sourceId, debouncedQuery],
    queryFn: ({ pageParam, signal }) =>
      api.get<EventsPage>(
        '/events',
        {
          workspace_id: workspaceId,
          status,
          priority: priorityParam || undefined,
          source_account_id: sourceId || undefined,
          q: debouncedQuery || undefined,
          cursor: pageParam ?? undefined,
          limit: 30,
        },
        { signal },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (lastPage) =>
      lastPage.has_more && lastPage.next_cursor ? lastPage.next_cursor : undefined,
    enabled: Boolean(workspaceId),
  });

  const integrationsQuery = useQuery({
    queryKey: ['integrations', workspaceId],
    queryFn: () => api.get<{ items: Integration[] }>('/integrations', { workspace_id: workspaceId }),
    enabled: Boolean(workspaceId),
    staleTime: 60_000,
  });

  const events = useMemo(() => {
    const seen = new Set<string>();
    const result: EventsPage['items'] = [];
    for (const page of eventsQuery.data?.pages ?? []) {
      for (const event of page.items) {
        if (seen.has(event.id)) continue;
        seen.add(event.id);
        result.push(event);
      }
    }
    return result;
  }, [eventsQuery.data]);

  const hasFilters = priorities.length > 0 || sourceId !== '' || query.trim() !== '';
  const accounts = integrationsQuery.data?.items ?? [];

  if (!workspaceId) return <NoWorkspaceState title="Входящие" />;

  const setStatusTab = (next: FeedStatus) => {
    setStatus(next);
    patchParams({ status: next === 'inbox' ? null : next });
  };

  const togglePriority = (priority: Priority) => {
    setPriorities((current) => {
      const exists = current.includes(priority);
      const next = exists ? current.filter((value) => value !== priority) : [...current, priority];
      return PRIORITY_ORDER.filter((value) => next.includes(value));
    });
  };

  const resetFilters = () => {
    setPriorities([]);
    setSourceId('');
    setQuery('');
  };

  const empty = emptyCopy(status, hasFilters);
  const showList = events.length > 0;
  const initialError = eventsQuery.isError && events.length === 0;

  return (
    <div className="page inbox-page">
      <PageHeader
        eyebrow={`${currentWorkspace?.name ?? 'Пространство'} · поток`}
        title="Входящие"
        description="Один спокойный поток из всех источников. Разбирайте в своём темпе — SYNODA уже расставила приоритеты."
      />

      <div className="inbox-tabs">
        <Tabs<FeedStatus>
          ariaLabel="Статус событий"
          value={status}
          onChange={setStatusTab}
          options={FEED_TABS.map((tab) => ({ value: tab.value as FeedStatus, label: tab.label }))}
        />
      </div>

      <div className="inbox-filters" role="search" aria-label="Фильтры входящих">
        <div className="filter-row filter-row--priorities">
          <span className="filter-label">Приоритет</span>
          <div className="filter-chips" role="group" aria-label="Фильтр по приоритету">
            {PRIORITY_ORDER.map((priority) => {
              const active = priorities.includes(priority);
              return (
                <button
                  key={priority}
                  type="button"
                  className={cn('priority-filter', active && 'is-active', `priority-filter--${priority}`)}
                  aria-pressed={active}
                  aria-label={`${PRIORITY_LABEL[priority]}: ${active ? 'включён' : 'выключен'}`}
                  onClick={() => togglePriority(priority)}
                >
                  <PriorityBadge priority={priority} compact />
                </button>
              );
            })}
          </div>
        </div>

        <div className="filter-row filter-row--selects">
          <label className="filter-select">
            <span className="filter-label">Источник</span>
            <select
              className="input input--sm filter-select__control"
              value={sourceId}
              onChange={(event) => setSourceId(event.target.value)}
              aria-label="Фильтр по источнику"
            >
              <option value="">Все источники</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.display_name}
                </option>
              ))}
            </select>
          </label>

          <label className="inbox-search">
            <span className="filter-label">Поиск по потоку</span>
            <span className="inbox-search__control">
              <Search size={16} className="inbox-search__icon" aria-hidden="true" />
              <input
                type="search"
                className="input input--sm inbox-search__input"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Тема или текст…"
                aria-label="Поиск по входящим"
                maxLength={200}
              />
              {query && (
                <button
                  type="button"
                  className="inbox-search__clear"
                  onClick={() => setQuery('')}
                  aria-label="Очистить поиск"
                  title="Очистить"
                >
                  <X size={15} aria-hidden="true" />
                </button>
              )}
            </span>
          </label>

          {hasFilters && (
            <button type="button" className="filter-reset" onClick={resetFilters}>
              Сбросить фильтры
            </button>
          )}
        </div>
      </div>

      <div className="inbox-summary" aria-live="polite">
        {!eventsQuery.isPending && !initialError && (
          <>
            <span>
              {showList
                ? `Показано ${events.length} ${pluralEvents(events.length)}`
                : 'Событий по выбранным условиям нет'}
            </span>
            {eventsQuery.hasNextPage && <span className="inbox-summary__hint">· есть ещё</span>}
          </>
        )}
      </div>

      {eventsQuery.isPending && <EventCardSkeletons />}

      {initialError && (
        <div className="card">
          <ErrorState
            title="Не удалось загрузить входящие"
            message={getErrorMessage(eventsQuery.error)}
            onRetry={() => void eventsQuery.refetch()}
          />
        </div>
      )}

      {!eventsQuery.isPending && !initialError && !showList && (
        <div className="card">
          <EmptyState
            icon={hasFilters ? SearchX : status === 'archived' ? Archive : status === 'important' ? Star : Inbox}
            title={empty.title}
            description={empty.description}
            action={
              hasFilters ? (
                <Button variant="secondary" onClick={resetFilters}>
                  Сбросить фильтры
                </Button>
              ) : status === 'inbox' || status === 'unread' || status === 'all' ? (
                <Link to="/integrations" className="btn btn--secondary btn--md">
                  <Plug size={16} aria-hidden="true" />
                  <span className="btn__label">Подключить источник</span>
                </Link>
              ) : undefined
            }
          />
        </div>
      )}

      {showList && (
        <>
          <div className={cn('inbox-list', eventsQuery.isFetching && !eventsQuery.isFetchingNextPage && 'is-refreshing')}>
            {events.map((event) => (
              <EventCard
                key={event.id}
                event={event}
                timeZone={tz}
                actions={actions}
                onOpen={() => patchParams({ event: event.id })}
              />
            ))}
          </div>

          {eventsQuery.isFetchNextPageError && (
            <div className="load-more-error">
              <ErrorState
                compact
                title="Не удалось загрузить следующую порцию"
                message={getErrorMessage(eventsQuery.error)}
                onRetry={() => void eventsQuery.fetchNextPage()}
              />
            </div>
          )}

          {eventsQuery.hasNextPage && (
            <div className="load-more">
              <Button
                variant="secondary"
                loading={eventsQuery.isFetchingNextPage}
                onClick={() => void eventsQuery.fetchNextPage()}
                disabled={eventsQuery.isFetchingNextPage}
              >
                {eventsQuery.isFetchingNextPage ? 'Загружаем…' : 'Загрузить ещё'}
              </Button>
            </div>
          )}
        </>
      )}

      <EventDrawer eventId={eventParam} onClose={() => patchParams({ event: null })} />
    </div>
  );
}
