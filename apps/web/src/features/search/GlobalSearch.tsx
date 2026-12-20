import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowUpRight,
  CalendarDays,
  Inbox,
  ListTodo,
  Search,
  SearchX,
  X,
} from 'lucide-react';
import { Modal } from '../../components/Modal';
import { EmptyState, ErrorState, Skeleton, Spinner, cn } from '../../components/ui';
import { PriorityBadge } from '../../components/Badges';
import { SourceIcon } from '../../components/SourceIcon';
import { useAuth } from '../../app/AuthProvider';
import { useWorkspace } from '../../app/WorkspaceProvider';
import { api, getErrorMessage } from '../../lib/api';
import { formatAgendaTime, formatShortDateTime, safeTimeZone } from '../../lib/dates';
import { useDebouncedValue } from '../../lib/hooks';
import type { SearchResponse } from '../../lib/types';

const SUGGESTIONS = ['договор', 'встреча', 'счёт', 'релиз'];

export function GlobalSearch({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { workspaceId } = useWorkspace();
  const { user } = useAuth();
  const tz = safeTimeZone(user?.timezone);
  const [query, setQuery] = useState('');
  const debounced = useDebouncedValue(query.trim(), 250);

  useEffect(() => {
    if (open) setQuery('');
  }, [open]);

  const enabled = open && Boolean(workspaceId) && debounced.length > 0;
  const searchQuery = useQuery({
    queryKey: ['search', workspaceId, debounced],
    queryFn: () =>
      api.get<SearchResponse>('/search', {
        workspace_id: workspaceId,
        q: debounced,
        limit: 8,
      }),
    enabled,
    staleTime: 15_000,
  });

  const go = (to: string) => {
    onClose();
    navigate(to);
  };

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['search', workspaceId] });
    void searchQuery.refetch();
  };

  const data = searchQuery.data;
  const total = data ? data.counts.events + data.counts.tasks + data.counts.calendar : 0;
  const loading = enabled && (searchQuery.isPending || searchQuery.isFetching);

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Поиск по SYNODA"
      description="События, задачи и календарь — в выбранном пространстве."
      size="lg"
      className="search-modal"
    >
      <div className="search-field">
        <Search size={19} className="search-field__icon" aria-hidden="true" />
        <input
          className="search-field__input"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Что ищем? Например, «договор»…"
          aria-label="Поисковый запрос"
          maxLength={200}
          autoComplete="off"
          spellCheck={false}
          data-autofocus
        />
        {loading && (
          <span className="search-field__spinner">
            <Spinner size={16} label="Ищем" />
          </span>
        )}
        {query && !loading && (
          <button
            type="button"
            className="search-field__clear"
            onClick={() => setQuery('')}
            aria-label="Очистить поиск"
            title="Очистить"
          >
            <X size={16} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="search-body">
        {!workspaceId && (
          <EmptyState
            compact
            icon={Inbox}
            title="Сначала выберите пространство"
            description="Поиск работает внутри одного рабочего пространства."
          />
        )}

        {workspaceId && debounced.length === 0 && (
          <div className="search-hint">
            <div className="search-hint__mark" aria-hidden="true">
              <Search size={22} strokeWidth={1.6} />
            </div>
            <h3 className="search-hint__title">Вспомните, что важно</h3>
            <p className="search-hint__text">
              Начните вводить слово — SYNODA поищет по событиям, задачам и встречам. Например:
            </p>
            <div className="search-hint__chips">
              {SUGGESTIONS.map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  className="chip chip--button"
                  onClick={() => setQuery(suggestion)}
                >
                  {suggestion}
                </button>
              ))}
            </div>
          </div>
        )}

        {enabled && searchQuery.isError && (
          <ErrorState
            compact
            title="Поиск временно недоступен"
            message={getErrorMessage(searchQuery.error)}
            onRetry={refresh}
          />
        )}

        {loading && !data && (
          <div className="search-skeleton" aria-label="Ищем совпадения">
            {[0, 1, 2, 3].map((key) => (
              <div className="search-skeleton__row" key={key}>
                <Skeleton width={34} height={34} radius={10} />
                <div className="search-skeleton__copy">
                  <Skeleton width="58%" height={14} />
                  <Skeleton width="34%" height={11} />
                </div>
              </div>
            ))}
          </div>
        )}

        {enabled && data && !searchQuery.isError && total === 0 && (
          <EmptyState
            compact
            icon={SearchX}
            title="Ничего не нашлось"
            description="Попробуйте другое слово, синоним или проверьте раскладку клавиатуры."
          />
        )}

        {enabled && data && total > 0 && (
          <div className={cn('search-groups', loading && 'is-refreshing')} aria-busy={loading || undefined}>
            {data.groups.events.length > 0 && (
              <section className="search-group" aria-label="События">
                <div className="search-group__title">
                  <Inbox size={14} aria-hidden="true" />
                  <span>События</span>
                  <span className="search-group__count">{data.groups.events.length}</span>
                </div>
                {data.groups.events.map((event) => (
                  <button
                    type="button"
                    key={event.id}
                    className="search-result"
                    onClick={() => go(`/inbox?event=${encodeURIComponent(event.id)}`)}
                  >
                    <SourceIcon type={event.source.type} size="sm" />
                    <span className="search-result__copy">
                      <span className="search-result__title">{event.subject}</span>
                      <span className="search-result__meta">
                        {event.source.name} · {formatShortDateTime(event.occurred_at, tz, true)}
                      </span>
                    </span>
                    <PriorityBadge priority={event.priority} compact />
                    <ArrowUpRight size={16} className="search-result__arrow" aria-hidden="true" />
                  </button>
                ))}
              </section>
            )}

            {data.groups.tasks.length > 0 && (
              <section className="search-group" aria-label="Задачи">
                <div className="search-group__title">
                  <ListTodo size={14} aria-hidden="true" />
                  <span>Задачи</span>
                  <span className="search-group__count">{data.groups.tasks.length}</span>
                </div>
                {data.groups.tasks.map((task) => (
                  <button
                    type="button"
                    key={task.id}
                    className="search-result"
                    onClick={() => go('/tasks')}
                  >
                    <span className="search-result__glyph search-result__glyph--task" aria-hidden="true">
                      <ListTodo size={16} />
                    </span>
                    <span className="search-result__copy">
                      <span className="search-result__title">{task.title}</span>
                      <span className="search-result__meta">
                        {task.source_name} ·{' '}
                        {task.due_at
                          ? `срок ${formatShortDateTime(task.due_at, tz)}`
                          : 'без срока'}
                        {task.status === 'done' ? ' · выполнено' : ''}
                      </span>
                    </span>
                    <PriorityBadge priority={task.priority} compact />
                    <ArrowUpRight size={16} className="search-result__arrow" aria-hidden="true" />
                  </button>
                ))}
              </section>
            )}

            {data.groups.calendar.length > 0 && (
              <section className="search-group" aria-label="Календарь">
                <div className="search-group__title">
                  <CalendarDays size={14} aria-hidden="true" />
                  <span>Календарь</span>
                  <span className="search-group__count">{data.groups.calendar.length}</span>
                </div>
                {data.groups.calendar.map((event) => (
                  <button
                    type="button"
                    key={event.id}
                    className="search-result"
                    onClick={() => go('/calendar')}
                  >
                    <span className="search-result__glyph search-result__glyph--calendar" aria-hidden="true">
                      <CalendarDays size={16} />
                    </span>
                    <span className="search-result__copy">
                      <span className="search-result__title">{event.title}</span>
                      <span className="search-result__meta">
                        {event.all_day
                          ? `Весь день · ${formatShortDateTime(event.start_at, tz)}`
                          : formatAgendaTime(event.start_at, tz)}
                        {event.location ? ` · ${event.location}` : ''}
                      </span>
                    </span>
                    <ArrowUpRight size={16} className="search-result__arrow" aria-hidden="true" />
                  </button>
                ))}
              </section>
            )}
          </div>
        )}
      </div>

      <div className="search-footer">
        <span>Поиск по выбранному пространству</span>
        {data?.used_text_fallback && <span>· по частичному совпадению</span>}
        <span className="search-footer__keys">
          <kbd>Esc</kbd> закрыть
        </span>
      </div>
    </Modal>
  );
}
