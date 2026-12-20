import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ListChecks, ListTodo, Plus } from 'lucide-react';
import { useAuth } from '../app/AuthProvider';
import { useWorkspace } from '../app/WorkspaceProvider';
import { NoWorkspaceState } from '../features/workspaces/NoWorkspaceState';
import { TaskModal } from '../features/tasks/TaskModal';
import { TaskRow } from '../features/tasks/TaskRow';
import {
  Button,
  EmptyState,
  ErrorState,
  FormError,
  PageHeader,
  Skeleton,
  Tabs,
  cn,
} from '../components/ui';
import { ConfirmDialog } from '../components/Modal';
import { useToast } from '../components/ToastProvider';
import { api, getErrorMessage } from '../lib/api';
import { safeTimeZone } from '../lib/dates';
import { doneTasks, groupOpenTasks } from '../lib/tasks';
import type { Task, TasksStatus } from '../lib/types';

const TASK_TABS = [
  { value: 'open' as const, label: 'Открытые' },
  { value: 'done' as const, label: 'Выполненные' },
  { value: 'all' as const, label: 'Все' },
];

function TaskSkeleton() {
  return (
    <div className="task-skeletons" aria-label="Загружаем задачи">
      {[0, 1, 2, 3].map((key) => (
        <div className="task-row task-row--skeleton" key={key}>
          <Skeleton width={20} height={20} radius={6} />
          <div className="task-row__body">
            <Skeleton width="56%" height={18} />
            <Skeleton width="34%" height={12} style={{ marginTop: 12 }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function TasksPage() {
  const { user } = useAuth();
  const { workspaceId, currentWorkspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const tz = safeTimeZone(user?.timezone);
  const [status, setStatus] = useState<TasksStatus>('open');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [deletingTask, setDeletingTask] = useState<Task | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const tasksQuery = useQuery({
    queryKey: ['tasks', workspaceId, status],
    queryFn: () =>
      api.get<{ items: Task[] }>('/tasks', { workspace_id: workspaceId, status, limit: 200 }),
    enabled: Boolean(workspaceId),
  });

  const items = tasksQuery.data?.items ?? [];

  const groups = useMemo(
    () => groupOpenTasks(items, tz, new Date()).filter((group) => group.items.length > 0),
    [items, tz],
  );
  const completed = useMemo(() => doneTasks(items), [items]);

  const invalidate = () => {
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ['tasks', workspaceId] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard', workspaceId] }),
      queryClient.invalidateQueries({ queryKey: ['search', workspaceId] }),
    ]);
  };

  const toggleMutation = useMutation({
    mutationFn: ({ task, done }: { task: Task; done: boolean }) =>
      api.patch<{ task: Task }>(`/tasks/${task.id}`, { status: done ? 'done' : 'todo' }),
    onSuccess: (_data, variables) => {
      invalidate();
      toast.success(variables.done ? 'Задача выполнена' : 'Задача возвращена в работу');
    },
    onError: (error) => toast.error('Не удалось изменить статус задачи', getErrorMessage(error)),
  });

  const deleteMutation = useMutation({
    mutationFn: (task: Task) => api.delete<{ ok: boolean }>(`/tasks/${task.id}`),
    onSuccess: () => {
      invalidate();
      toast.success('Задача удалена');
      setDeletingTask(null);
      setDeleteError(null);
    },
    onError: (error) => setDeleteError(getErrorMessage(error)),
  });

  if (!workspaceId) return <NoWorkspaceState title="Задачи" />;

  const openCreate = () => {
    setEditingTask(null);
    setModalOpen(true);
  };

  const openEdit = (task: Task) => {
    setEditingTask(task);
    setModalOpen(true);
  };

  const askDelete = (task: Task) => {
    setDeleteError(null);
    setDeletingTask(task);
  };

  const isPendingToggle = (task: Task) =>
    toggleMutation.isPending && toggleMutation.variables?.task.id === task.id;

  const showOpenSections = status !== 'done';
  const openCount = items.filter((task) => task.status !== 'done').length;
  const noTasksAtAll = !tasksQuery.isPending && !tasksQuery.isError && items.length === 0;
  const hasOpenGroups = groups.length > 0;
  const hasCompleted = completed.length > 0;

  return (
    <div className="page tasks-page">
      <PageHeader
        eyebrow={`${currentWorkspace?.name ?? 'Пространство'} · дела`}
        title="Задачи"
        description="Сроки, приоритеты и обязательства из всех подключённых источников — под рукой."
        actions={
          <Button
            variant="primary"
            leftIcon={<Plus size={17} aria-hidden="true" />}
            onClick={openCreate}
          >
            Новая задача
          </Button>
        }
      />

      <div className="tasks-toolbar">
        <Tabs<TasksStatus>
          ariaLabel="Статус задач"
          value={status}
          onChange={(next) => {
            setStatus(next);
          }}
          options={TASK_TABS}
        />
        {!tasksQuery.isPending && !tasksQuery.isError && (
          <div className="tasks-toolbar__count" aria-live="polite">
            {status === 'open' && `${openCount} открыт${openCount % 10 === 1 && openCount % 100 !== 11 ? 'а' : 'о'}`}
            {status === 'done' && `${completed.length} выполнено`}
            {status === 'all' && `${items.length} всего`}
          </div>
        )}
      </div>

      {tasksQuery.isPending && <TaskSkeleton />}

      {tasksQuery.isError && (
        <div className="card">
          <ErrorState
            title="Не удалось загрузить задачи"
            message={getErrorMessage(tasksQuery.error)}
            onRetry={() => void tasksQuery.refetch()}
          />
        </div>
      )}

      {!tasksQuery.isPending && !tasksQuery.isError && noTasksAtAll && (
        <div className="card">
          <EmptyState
            icon={status === 'done' ? ListChecks : ListTodo}
            title={
              status === 'done'
                ? 'Пока ничего не выполнено'
                : status === 'open'
                  ? 'Открытых задач нет'
                  : 'Задач пока нет'
            }
            description={
              status === 'done'
                ? 'Завершённые дела будут собираться здесь — чтобы видеть, что уже сделано.'
                : 'Добавьте первую задачу или подключите Bitrix24, чтобы видеть внешние задачи в одном списке.'
            }
            action={
              status !== 'done' ? (
                <Button
                  variant="primary"
                  leftIcon={<Plus size={17} aria-hidden="true" />}
                  onClick={openCreate}
                >
                  Новая задача
                </Button>
              ) : undefined
            }
          />
        </div>
      )}

      {!tasksQuery.isPending && !tasksQuery.isError && !noTasksAtAll && (
        <div className="tasks-sections">
          {showOpenSections && !hasOpenGroups && status === 'all' && (
            <p className="tasks-all-clear">Открытых задач нет — всё выполнено.</p>
          )}

          {showOpenSections &&
            groups.map((group) => (
              <section
                className={cn('task-group', group.key === 'overdue' && 'task-group--overdue')}
                key={group.key}
                aria-labelledby={`task-group-${group.key}`}
              >
                <div className="task-group__head">
                  <div className="task-group__heading">
                    <h2 id={`task-group-${group.key}`} className="task-group__title">
                      {group.label}
                    </h2>
                    <span className="task-group__hint">{group.hint}</span>
                  </div>
                  <span className="task-group__count" aria-label={`Задач: ${group.items.length}`}>
                    {group.items.length}
                  </span>
                </div>
                <div className="task-list">
                  {group.items.map((task) => (
                    <TaskRow
                      key={task.id}
                      task={task}
                      timeZone={tz}
                      togglePending={isPendingToggle(task)}
                      onToggle={(done) => toggleMutation.mutate({ task, done })}
                      onEdit={() => openEdit(task)}
                      onDelete={() => askDelete(task)}
                    />
                  ))}
                </div>
              </section>
            ))}

          {status === 'open' && !hasOpenGroups && (
            <div className="card">
              <EmptyState
                compact
                icon={ListTodo}
                title="Открытых задач нет"
                description="Можно выдохнуть или добавить новую задачу."
                action={
                  <Button
                    variant="primary"
                    leftIcon={<Plus size={17} aria-hidden="true" />}
                    onClick={openCreate}
                  >
                    Новая задача
                  </Button>
                }
              />
            </div>
          )}

          {status !== 'open' && hasCompleted && (
            <section className="task-group task-group--done" aria-labelledby="task-group-done">
              <div className="task-group__head">
                <div className="task-group__heading">
                  <h2 id="task-group-done" className="task-group__title">
                    Выполненные
                  </h2>
                  <span className="task-group__hint">Завершённые задачи</span>
                </div>
                <span className="task-group__count" aria-label={`Задач: ${completed.length}`}>
                  {completed.length}
                </span>
              </div>
              <div className="task-list">
                {completed.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    timeZone={tz}
                    togglePending={isPendingToggle(task)}
                    onToggle={(done) => toggleMutation.mutate({ task, done })}
                    onEdit={() => openEdit(task)}
                    onDelete={() => askDelete(task)}
                  />
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      <TaskModal
        open={modalOpen}
        task={editingTask}
        workspaceId={workspaceId}
        timeZone={tz}
        onClose={() => {
          setModalOpen(false);
          setEditingTask(null);
        }}
      />

      <ConfirmDialog
        open={Boolean(deletingTask)}
        title="Удалить задачу?"
        description={
          deletingTask
            ? `«${deletingTask.title}» будет удалена из SYNODA. Это действие нельзя отменить.`
            : undefined
        }
        confirmLabel="Удалить задачу"
        tone="danger"
        loading={deleteMutation.isPending}
        onClose={() => {
          if (!deleteMutation.isPending) {
            setDeletingTask(null);
            setDeleteError(null);
          }
        }}
        onConfirm={() => {
          if (deletingTask) deleteMutation.mutate(deletingTask);
        }}
      >
        <FormError message={deleteError} />
      </ConfirmDialog>
    </div>
  );
}
