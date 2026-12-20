import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Bell,
  BellOff,
  Clock3,
  Eye,
  Pause,
  Play,
  Plus,
  Radar,
  Timer,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../app/AuthProvider';
import { useWorkspace } from '../app/WorkspaceProvider';
import { NoWorkspaceState } from '../features/workspaces/NoWorkspaceState';
import { ObservationCreateModal } from '../features/observations/ObservationCreateModal';
import { ConfirmDialog } from '../components/Modal';
import { Badge, Button, EmptyState, ErrorState, FormError, PageHeader, Skeleton, cn } from '../components/ui';
import { ObservationStatusBadge } from '../components/Badges';
import { useToast } from '../components/ToastProvider';
import { api, getErrorMessage } from '../lib/api';
import {
  formatFullDateTime,
  formatRelative,
  formatShortDateTime,
  safeTimeZone,
} from '../lib/dates';
import {
  CONNECTOR_LABEL,
  OBSERVATION_STATUS_LABEL,
  connectorLabel,
  eventTypeLabel,
} from '../lib/labels';
import type { Observation } from '../lib/types';

type ObservationFilter = 'all' | 'active' | 'paused' | 'expired';

const FILTERS: Array<{ value: ObservationFilter; label: string }> = [
  { value: 'all', label: 'Все' },
  { value: 'active', label: 'Активные' },
  { value: 'paused', label: 'На паузе' },
  { value: 'expired', label: 'Завершённые' },
];

function pluralMatches(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return 'совпадение';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'совпадения';
  return 'совпадений';
}

function ObservationsSkeleton() {
  return (
    <div className="observations-grid" aria-label="Загружаем наблюдения">
      {[0, 1].map((key) => (
        <div className="observation-card card observation-card--skeleton" key={key}>
          <Skeleton width={140} height={24} radius={8} />
          <Skeleton width="70%" height={24} style={{ marginTop: 20 }} />
          <Skeleton width="94%" height={13} style={{ marginTop: 12 }} />
          <Skeleton width="80%" height={13} style={{ marginTop: 7 }} />
          <div className="observation-skeleton__box">
            <Skeleton width="42%" height={22} radius={7} />
            <Skeleton width="56%" height={22} radius={7} />
          </div>
          <Skeleton width="100%" height={40} radius={11} style={{ marginTop: 22 }} />
        </div>
      ))}
    </div>
  );
}

export default function ObservationsPage() {
  const { user } = useAuth();
  const { workspaceId, currentWorkspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const tz = safeTimeZone(user?.timezone);
  const [filter, setFilter] = useState<ObservationFilter>('all');
  const [createOpen, setCreateOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Observation | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const observationsQuery = useQuery({
    queryKey: ['observations', workspaceId],
    queryFn: () => api.get<{ items: Observation[] }>('/observations', { workspace_id: workspaceId }),
    enabled: Boolean(workspaceId),
  });

  const items = observationsQuery.data?.items ?? [];
  const counts = useMemo(() => {
    const result: Record<ObservationFilter, number> = {
      all: items.length,
      active: 0,
      paused: 0,
      expired: 0,
    };
    for (const item of items) result[item.status] += 1;
    return result;
  }, [items]);
  const filtered = useMemo(
    () => (filter === 'all' ? items : items.filter((item) => item.status === filter)),
    [items, filter],
  );

  const invalidate = () => {
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ['observations', workspaceId] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard', workspaceId] }),
    ]);
  };

  const statusMutation = useMutation({
    mutationFn: ({ observation, status }: { observation: Observation; status: 'active' | 'paused' }) =>
      api.patch<{ observation: Observation }>(`/observations/${observation.id}`, { status }),
    onSuccess: (_response, variables) => {
      invalidate();
      toast.success(
        variables.status === 'paused' ? 'Наблюдение поставлено на паузу' : 'Наблюдение возобновлено',
      );
    },
    onError: (error) => toast.error('Не удалось изменить статус наблюдения', getErrorMessage(error)),
  });

  const deleteMutation = useMutation({
    mutationFn: (observation: Observation) =>
      api.delete<{ ok: boolean }>(`/observations/${observation.id}`),
    onSuccess: () => {
      invalidate();
      toast.success('Наблюдение удалено');
      setDeleteTarget(null);
      setDeleteError(null);
    },
    onError: (error) => setDeleteError(getErrorMessage(error)),
  });

  if (!workspaceId) return <NoWorkspaceState title="Наблюдения" />;

  const togglePendingFor = (observation: Observation) =>
    statusMutation.isPending && statusMutation.variables?.observation.id === observation.id;

  return (
    <div className="page observations-page">
      <PageHeader
        eyebrow={`${currentWorkspace?.name ?? 'Пространство'} · внимание`}
        title="Наблюдения"
        description="Постоянные вопросы к потоку событий. SYNODA замечает совпадения и сообщает, когда что-то действительно важно."
        actions={
          <Button
            variant="primary"
            leftIcon={<Plus size={17} aria-hidden="true" />}
            onClick={() => setCreateOpen(true)}
          >
            Новое наблюдение
          </Button>
        }
      />

      <div className="observations-toolbar">
        <div className="filter-chips" role="group" aria-label="Фильтр наблюдений по статусу">
          {FILTERS.map((option) => (
            <button
              key={option.value}
              type="button"
              className={cn('chip', 'chip--button', filter === option.value && 'is-active')}
              aria-pressed={filter === option.value}
              onClick={() => setFilter(option.value)}
            >
              <span>{option.label}</span>
              <span className="chip__count">{counts[option.value]}</span>
            </button>
          ))}
        </div>
        <p className="observations-toolbar__hint">
          <Radar size={15} aria-hidden="true" />
          Наблюдения проверяются по мере поступления событий
        </p>
      </div>

      {observationsQuery.isPending && <ObservationsSkeleton />}

      {observationsQuery.isError && (
        <div className="card">
          <ErrorState
            title="Не удалось загрузить наблюдения"
            message={getErrorMessage(observationsQuery.error)}
            onRetry={() => void observationsQuery.refetch()}
          />
        </div>
      )}

      {!observationsQuery.isPending && !observationsQuery.isError && items.length === 0 && (
        <div className="card">
          <EmptyState
            icon={Radar}
            title="Наблюдения помогают не пропустить важное"
            description="Например: «Жду ответ по переносу серверов» или «Следи за упоминаниями договора». Опишите, что искать, — SYNODA будет проверять новые события и сообщать о совпадениях."
            action={
              <Button
                variant="primary"
                leftIcon={<Plus size={17} aria-hidden="true" />}
                onClick={() => setCreateOpen(true)}
              >
                Создать наблюдение
              </Button>
            }
          />
        </div>
      )}

      {!observationsQuery.isPending && !observationsQuery.isError && items.length > 0 && filtered.length === 0 && (
        <div className="card">
          <EmptyState
            compact
            icon={Eye}
            title="В этом статусе наблюдений нет"
            description="Попробуйте выбрать другой статус или создайте новое наблюдение."
            action={
              <Button variant="secondary" onClick={() => setFilter('all')}>
                Показать все
              </Button>
            }
          />
        </div>
      )}

      {!observationsQuery.isPending && !observationsQuery.isError && filtered.length > 0 && (
        <div className={cn('observations-grid', observationsQuery.isFetching && 'is-refreshing')}>
          {filtered.map((observation) => {
            const keywords = observation.condition.keywords ?? [];
            const eventTypes = observation.condition.event_types ?? [];
            const match = observation.condition.match ?? 'any';
            const togglePending = togglePendingFor(observation);
            return (
              <article className="observation-card card" key={observation.id} aria-label={observation.title}>
                <div className="observation-card__top">
                  <ObservationStatusBadge status={observation.status} />
                  <span className="observation-card__matches">
                    <strong>{observation.match_count}</strong> {pluralMatches(observation.match_count)}
                  </span>
                </div>

                <h2 className="observation-card__title">{observation.title}</h2>
                {observation.description && (
                  <p className="observation-card__description">{observation.description}</p>
                )}

                <div className="observation-card__condition">
                  <div className="condition-row">
                    <span className="condition-row__label">Условия</span>
                    <div className="condition-row__chips">
                      {keywords.map((keyword) => (
                        <span className="keyword-chip" key={`kw-${keyword}`}>
                          «{keyword}»
                        </span>
                      ))}
                      {eventTypes.map((type) => (
                        <span className="eventtype-chip" key={`et-${type}`} title={type}>
                          {eventTypeLabel(type)}
                        </span>
                      ))}
                    </div>
                  </div>
                  {observation.sources.length > 0 && (
                    <div className="condition-row">
                      <span className="condition-row__label">Источники</span>
                      <div className="condition-row__chips">
                        {observation.sources.map((source) => (
                          <span className="source-chip" key={source}>
                            {CONNECTOR_LABEL[source] ? connectorLabel(source) : source}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  <div className="condition-row condition-row--match">
                    <span className="condition-row__label">Совпадение</span>
                    <span className="condition-row__value">
                      {match === 'all' ? 'все условия одновременно' : 'любое из условий'}
                    </span>
                  </div>
                </div>

                <dl className="observation-facts">
                  <div className="observation-fact">
                    <dt>
                      <Eye size={13} aria-hidden="true" />
                      Последнее совпадение
                    </dt>
                    <dd>
                      {observation.last_matched_at
                        ? formatRelative(observation.last_matched_at, tz)
                        : 'Ещё не срабатывало'}
                    </dd>
                  </div>
                  <div className="observation-fact">
                    <dt>
                      <Clock3 size={13} aria-hidden="true" />
                      Последняя проверка
                    </dt>
                    <dd>
                      {observation.last_run_at ? formatRelative(observation.last_run_at, tz) : 'Ещё не запускалось'}
                    </dd>
                  </div>
                  <div className="observation-fact">
                    <dt>
                      <Timer size={13} aria-hidden="true" />
                      Пауза между совпадениями
                    </dt>
                    <dd>{observation.cooldown_minutes} мин</dd>
                  </div>
                  <div className="observation-fact">
                    <dt>
                      {observation.notify ? (
                        <Bell size={13} aria-hidden="true" />
                      ) : (
                        <BellOff size={13} aria-hidden="true" />
                      )}
                      Уведомления
                    </dt>
                    <dd>{observation.notify ? 'Включены' : 'Только журнал'}</dd>
                  </div>
                  <div className="observation-fact observation-fact--wide">
                    <dt>Срок действия</dt>
                    <dd>
                      {observation.expires_at
                        ? formatFullDateTime(observation.expires_at, tz)
                        : 'Без срока'}
                      {observation.status === 'expired' && (
                        <Badge tone="neutral" className="observation-fact__expired">
                          {OBSERVATION_STATUS_LABEL.expired}
                        </Badge>
                      )}
                    </dd>
                  </div>
                </dl>

                <div className="observation-card__foot">
                  <span className="observation-card__created" title={formatShortDateTime(observation.created_at, tz, true)}>
                    Создано {formatShortDateTime(observation.created_at, tz, true)}
                  </span>
                  <div className="observation-card__actions">
                    {observation.status !== 'expired' && (
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={togglePending}
                        disabled={togglePending}
                        leftIcon={
                          observation.status === 'active' ? (
                            <Pause size={15} aria-hidden="true" />
                          ) : (
                            <Play size={15} aria-hidden="true" />
                          )
                        }
                        onClick={() =>
                          statusMutation.mutate({
                            observation,
                            status: observation.status === 'active' ? 'paused' : 'active',
                          })
                        }
                      >
                        {observation.status === 'active' ? 'Пауза' : 'Возобновить'}
                      </Button>
                    )}
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm observation-card__delete"
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteTarget(observation);
                      }}
                      aria-label={`Удалить наблюдение «${observation.title}»`}
                      title="Удалить наблюдение"
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <ObservationCreateModal
        open={createOpen}
        workspaceId={workspaceId}
        timeZone={tz}
        onClose={() => setCreateOpen(false)}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Удалить наблюдение?"
        description={
          deleteTarget
            ? `«${deleteTarget.title}» перестанет отслеживаться. Уже собранная статистика совпадений будет удалена.`
            : undefined
        }
        confirmLabel="Удалить наблюдение"
        tone="danger"
        loading={deleteMutation.isPending}
        onClose={() => {
          if (deleteMutation.isPending) return;
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={() => {
          if (deleteTarget) deleteMutation.mutate(deleteTarget);
        }}
      >
        <FormError message={deleteError} />
      </ConfirmDialog>
    </div>
  );
}
