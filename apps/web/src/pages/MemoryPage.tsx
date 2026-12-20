import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  Brain,
  CheckCircle2,
  History,
  Pencil,
  Plus,
  RotateCcw,
  SearchX,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../app/AuthProvider';
import { useWorkspace } from '../app/WorkspaceProvider';
import { NoWorkspaceState } from '../features/workspaces/NoWorkspaceState';
import { MemoryFormModal } from '../features/memory/MemoryFormModal';
import { MemoryHistory } from '../features/memory/MemoryHistory';
import { ConfirmDialog } from '../components/Modal';
import {
  Button,
  EmptyState,
  ErrorState,
  FormError,
  PageHeader,
  Skeleton,
  Switch,
  cn,
} from '../components/ui';
import { MemoryStatusBadge, MemoryTypeBadge } from '../components/Badges';
import { useToast } from '../components/ToastProvider';
import { api, getErrorMessage } from '../lib/api';
import { formatRelative, formatShortDateTime, safeTimeZone } from '../lib/dates';
import {
  MEMORY_STATUSES,
  MEMORY_STATUS_LABEL,
  MEMORY_TYPES,
  MEMORY_TYPE_LABEL,
} from '../lib/labels';
import type { Memory, MemoryStatus, MemoryType } from '../lib/types';

type TypeFilter = 'all' | MemoryType;
type StatusFilter = 'all' | MemoryStatus;

function MemorySkeleton() {
  return (
    <div className="memory-list" aria-label="Загружаем память">
      {[0, 1, 2].map((key) => (
        <div className="memory-card card memory-card--skeleton" key={key}>
          <div className="memory-card__top">
            <Skeleton width={180} height={24} radius={8} />
            <Skeleton width={44} height={24} radius={99} />
          </div>
          <Skeleton width="42%" height={20} style={{ marginTop: 18 }} />
          <Skeleton width="96%" height={13} style={{ marginTop: 14 }} />
          <Skeleton width="82%" height={13} style={{ marginTop: 8 }} />
          <div className="memory-skeleton__foot">
            <Skeleton width={164} height={10} radius={99} />
            <Skeleton width={210} height={34} radius={11} />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function MemoryPage() {
  const { user } = useAuth();
  const { workspaceId, currentWorkspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const tz = safeTimeZone(user?.timezone);
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());
  const [formOpen, setFormOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<Memory | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Memory | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  useEffect(() => {
    setTypeFilter('all');
    setStatusFilter('all');
    setExpandedIds(new Set());
    setFormOpen(false);
    setEditTarget(null);
    setDeleteTarget(null);
  }, [workspaceId]);

  const memoriesQuery = useQuery({
    queryKey: ['memories', workspaceId],
    queryFn: () =>
      api.get<{ items: Memory[]; workspace_id: string }>('/agent/memories', {
        workspace_id: workspaceId,
      }),
    enabled: Boolean(workspaceId),
  });

  const items = memoriesQuery.data?.items ?? [];
  const typeCounts = useMemo(() => {
    const result: Record<TypeFilter, number> = { all: items.length } as Record<TypeFilter, number>;
    for (const type of MEMORY_TYPES) result[type] = 0;
    for (const item of items) {
      if (item.type in result) result[item.type] += 1;
    }
    return result;
  }, [items]);
  const statusCounts = useMemo(() => {
    const result: Record<StatusFilter, number> = { all: items.length } as Record<StatusFilter, number>;
    for (const status of MEMORY_STATUSES) result[status] = 0;
    for (const item of items) {
      if (item.status in result) result[item.status] += 1;
    }
    return result;
  }, [items]);
  const filtered = useMemo(
    () =>
      items.filter(
        (item) =>
          (typeFilter === 'all' || item.type === typeFilter) &&
          (statusFilter === 'all' || item.status === statusFilter),
      ),
    [items, typeFilter, statusFilter],
  );
  const hasFilters = typeFilter !== 'all' || statusFilter !== 'all';

  const invalidate = (memoryId?: string) => {
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ['memories', workspaceId] }),
      ...(memoryId ? [queryClient.invalidateQueries({ queryKey: ['memory-history', memoryId] })] : []),
    ]);
  };

  const includeMutation = useMutation({
    mutationFn: ({ memory, include }: { memory: Memory; include: boolean }) =>
      api.patch<{ memory: Memory }>(`/agent/memories/${memory.id}`, { include_in_ai: include }),
    onSuccess: (_response, variables) => {
      invalidate(variables.memory.id);
      toast.success(
        variables.include
          ? 'Запись учитывается в ответах ИИ'
          : 'Запись исключена из контекста ИИ',
      );
    },
    onError: (error) => toast.error('Не удалось изменить доступ записи к ИИ', getErrorMessage(error)),
  });

  const statusMutation = useMutation({
    mutationFn: ({ memory, status }: { memory: Memory; status: MemoryStatus }) =>
      api.patch<{ memory: Memory }>(`/agent/memories/${memory.id}`, { status }),
    onSuccess: (_response, variables) => {
      invalidate(variables.memory.id);
      const messages: Record<MemoryStatus, string> = {
        confirmed: 'Запись подтверждена',
        retired: 'Запись перемещена в архив',
        proposed: 'Запись возвращена на подтверждение',
        disputed: 'Запись отмечена как спорная',
      };
      toast.success(messages[variables.status]);
    },
    onError: (error) => toast.error('Не удалось изменить статус записи', getErrorMessage(error)),
  });

  const deleteMutation = useMutation({
    mutationFn: (memory: Memory) => api.delete<{ ok: boolean }>(`/agent/memories/${memory.id}`),
    onSuccess: (_response, memory) => {
      invalidate();
      setExpandedIds((current) => {
        const next = new Set(current);
        next.delete(memory.id);
        return next;
      });
      setDeleteTarget(null);
      setDeleteError(null);
      toast.success('Запись удалена из памяти');
    },
    onError: (error) => setDeleteError(getErrorMessage(error)),
  });

  if (!workspaceId) return <NoWorkspaceState title="Память" />;

  const toggleExpanded = (id: string) => {
    setExpandedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const resetFilters = () => {
    setTypeFilter('all');
    setStatusFilter('all');
  };

  const includePendingFor = (memory: Memory) =>
    includeMutation.isPending && includeMutation.variables?.memory.id === memory.id;
  const statusPendingFor = (memory: Memory) =>
    statusMutation.isPending && statusMutation.variables?.memory.id === memory.id;

  return (
    <div className="page memory-page">
      <PageHeader
        eyebrow={`${currentWorkspace?.name ?? 'Пространство'} · память`}
        title="Что агент знает"
        description={`Рабочая память пространства «${currentWorkspace?.name ?? ''}». Записи учитываются в ответах ассистента, только если включён флажок «Учитывать в ИИ».`}
        actions={
          <Button
            variant="primary"
            leftIcon={<Plus size={17} aria-hidden="true" />}
            onClick={() => {
              setEditTarget(null);
              setFormOpen(true);
            }}
          >
            Добавить запись
          </Button>
        }
      />

      <div className="memory-note">
        <ShieldCheck size={17} aria-hidden="true" />
        <p>
          Память привязана только к этому пространству и не смешивается с другими. Вы можете исправить запись,
          отправить её в архив или полностью исключить из контекста ИИ.
        </p>
      </div>

      <div className="memory-filters card">
        <div className="memory-filter-row">
          <span className="filter-label">Тип</span>
          <div className="filter-chips" role="group" aria-label="Фильтр памяти по типу">
            <button
              type="button"
              className={cn('chip', 'chip--button', typeFilter === 'all' && 'is-active')}
              aria-pressed={typeFilter === 'all'}
              onClick={() => setTypeFilter('all')}
            >
              <span>Все</span>
              <span className="chip__count">{typeCounts.all}</span>
            </button>
            {MEMORY_TYPES.map((type) => (
              <button
                key={type}
                type="button"
                className={cn('chip', 'chip--button', typeFilter === type && 'is-active')}
                aria-pressed={typeFilter === type}
                onClick={() => setTypeFilter(type)}
              >
                <span>{MEMORY_TYPE_LABEL[type]}</span>
                <span className="chip__count">{typeCounts[type]}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="memory-filter-row">
          <span className="filter-label">Статус</span>
          <div className="filter-chips" role="group" aria-label="Фильтр памяти по статусу">
            <button
              type="button"
              className={cn('chip', 'chip--button', statusFilter === 'all' && 'is-active')}
              aria-pressed={statusFilter === 'all'}
              onClick={() => setStatusFilter('all')}
            >
              <span>Все</span>
              <span className="chip__count">{statusCounts.all}</span>
            </button>
            {MEMORY_STATUSES.map((status) => (
              <button
                key={status}
                type="button"
                className={cn('chip', 'chip--button', statusFilter === status && 'is-active')}
                aria-pressed={statusFilter === status}
                onClick={() => setStatusFilter(status)}
              >
                <span>{MEMORY_STATUS_LABEL[status]}</span>
                <span className="chip__count">{statusCounts[status]}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {memoriesQuery.isPending && <MemorySkeleton />}

      {memoriesQuery.isError && (
        <div className="card">
          <ErrorState
            title="Не удалось загрузить память"
            message={getErrorMessage(memoriesQuery.error)}
            onRetry={() => void memoriesQuery.refetch()}
          />
        </div>
      )}

      {!memoriesQuery.isPending && !memoriesQuery.isError && items.length === 0 && (
        <div className="card">
          <EmptyState
            icon={Brain}
            title="Агент пока ничего не знает"
            description="Добавьте устойчивые факты, предпочтения или договорённости, которые ассистент должен помнить в этом пространстве. Например: «Клиент предпочитает короткие письма» или «Релиз — по четвергам»."
            action={
              <Button
                variant="primary"
                leftIcon={<Plus size={17} aria-hidden="true" />}
                onClick={() => {
                  setEditTarget(null);
                  setFormOpen(true);
                }}
              >
                Добавить первую запись
              </Button>
            }
          />
        </div>
      )}

      {!memoriesQuery.isPending && !memoriesQuery.isError && items.length > 0 && filtered.length === 0 && (
        <div className="card">
          <EmptyState
            compact
            icon={SearchX}
            title="Записей с такими фильтрами нет"
            description="Попробуйте другой тип или статус — или покажите всю память пространства."
            action={
              hasFilters ? (
                <Button variant="secondary" onClick={resetFilters}>
                  Сбросить фильтры
                </Button>
              ) : undefined
            }
          />
        </div>
      )}

      {!memoriesQuery.isPending && !memoriesQuery.isError && filtered.length > 0 && (
        <div className={cn('memory-list', memoriesQuery.isFetching && 'is-refreshing')}>
          {filtered.map((memory) => {
            const expanded = expandedIds.has(memory.id);
            const percent = Math.round(memory.confidence * 100);
            const includePending = includePendingFor(memory);
            const statusPending = statusPendingFor(memory);
            return (
              <article
                className={cn(
                  'memory-card card',
                  !memory.include_in_ai && 'memory-card--excluded',
                  memory.status === 'retired' && 'memory-card--retired',
                )}
                key={memory.id}
                aria-label={memory.key}
              >
                <div className="memory-card__top">
                  <div className="memory-card__badges">
                    <MemoryTypeBadge type={memory.type} />
                    <MemoryStatusBadge status={memory.status} />
                    <span className="version-tag" title="Версия записи">
                      v{memory.version}
                    </span>
                  </div>
                  <div className="memory-card__ai-toggle">
                    <span className="memory-card__ai-label">
                      {memory.include_in_ai ? 'Учитывать в ИИ' : 'Не отправлять в ИИ'}
                    </span>
                    <Switch
                      checked={memory.include_in_ai}
                      onChange={(checked) => includeMutation.mutate({ memory, include: checked })}
                      disabled={includePending}
                      hideLabel
                      ariaLabel={`Учитывать запись «${memory.key}» в ответах ИИ`}
                    />
                  </div>
                </div>

                <div className="memory-card__key-row">
                  <h2 className="memory-card__key">{memory.key}</h2>
                  <span className="memory-card__scope" title="Записи памяти принадлежат только выбранному пространству">
                    только это пространство
                  </span>
                </div>
                <p className="memory-card__content">{memory.content}</p>

                <div className="memory-card__confidence">
                  <span className="memory-card__confidence-label">Уверенность</span>
                  <div
                    className="confidence-bar"
                    role="progressbar"
                    aria-label="Уверенность в записи"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={percent}
                  >
                    <span style={{ width: `${percent}%` }} />
                  </div>
                  <strong className="memory-card__confidence-value">{percent}%</strong>
                </div>

                <div className="memory-card__meta">
                  <span title={formatShortDateTime(memory.updated_at, tz, true)}>
                    Обновлено {formatRelative(memory.updated_at, tz)}
                  </span>
                  <span title={formatShortDateTime(memory.created_at, tz, true)}>
                    Создано {formatShortDateTime(memory.created_at, tz, true)}
                  </span>
                </div>

                <div className="memory-card__actions">
                  <div className="memory-card__actions-main">
                    {(memory.status === 'proposed' || memory.status === 'disputed') && (
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={statusPending && statusMutation.variables?.status === 'confirmed'}
                        disabled={statusPending}
                        leftIcon={<CheckCircle2 size={15} aria-hidden="true" />}
                        onClick={() => statusMutation.mutate({ memory, status: 'confirmed' })}
                      >
                        Подтвердить
                      </Button>
                    )}
                    {memory.status !== 'retired' ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={statusPending && statusMutation.variables?.status === 'retired'}
                        disabled={statusPending}
                        leftIcon={<Archive size={15} aria-hidden="true" />}
                        onClick={() => statusMutation.mutate({ memory, status: 'retired' })}
                      >
                        В архив
                      </Button>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        loading={statusPending && statusMutation.variables?.status === 'proposed'}
                        disabled={statusPending}
                        leftIcon={<RotateCcw size={15} aria-hidden="true" />}
                        onClick={() => statusMutation.mutate({ memory, status: 'proposed' })}
                      >
                        Вернуть из архива
                      </Button>
                    )}
                  </div>
                  <div className="memory-card__actions-secondary">
                    <Button
                      variant="ghost"
                      size="sm"
                      leftIcon={<Pencil size={15} aria-hidden="true" />}
                      onClick={() => {
                        setEditTarget(memory);
                        setFormOpen(true);
                      }}
                    >
                      Изменить
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      leftIcon={<History size={15} aria-hidden="true" />}
                      onClick={() => toggleExpanded(memory.id)}
                      aria-expanded={expanded}
                    >
                      {expanded ? 'Скрыть историю' : 'История'}
                    </Button>
                    <button
                      type="button"
                      className="icon-btn icon-btn--sm memory-card__delete"
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteTarget(memory);
                      }}
                      aria-label={`Удалить запись «${memory.key}»`}
                      title="Удалить запись"
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  </div>
                </div>

                {expanded && <MemoryHistory memoryId={memory.id} timeZone={tz} />}
              </article>
            );
          })}
        </div>
      )}

      <MemoryFormModal
        open={formOpen}
        memory={editTarget}
        workspaceId={workspaceId}
        onClose={() => {
          setFormOpen(false);
          setEditTarget(null);
        }}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Удалить запись памяти?"
        description={
          deleteTarget
            ? `«${deleteTarget.key}» и её история версий будут удалены. Ассистент больше не сможет опираться на эту запись.`
            : undefined
        }
        confirmLabel="Удалить запись"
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
