import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, BellOff, CheckCheck, X } from 'lucide-react';
import { api, getErrorMessage } from '../../lib/api';
import { formatRelative } from '../../lib/dates';
import { useDismissable } from '../../lib/hooks';
import type { NotificationItem, NotificationsResponse } from '../../lib/types';
import { Button, EmptyState, ErrorState, Skeleton, cn } from '../../components/ui';
import { PriorityBadge } from '../../components/Badges';
import { useToast } from '../../components/ToastProvider';
import { useAuth } from '../../app/AuthProvider';
import { useWorkspace } from '../../app/WorkspaceProvider';

const KIND_LABEL: Record<string, string> = {
  event: 'Событие',
  observation: 'Наблюдение',
  briefing: 'Сводка',
};

export function NotificationsBell() {
  const { workspaceId } = useWorkspace();
  const { user } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const tz = user?.timezone ?? 'UTC';
  useDismissable(open, wrapRef, () => setOpen(false));

  useEffect(() => {
    setOpen(false);
  }, [workspaceId]);

  const notificationsQuery = useQuery({
    queryKey: ['notifications', workspaceId],
    queryFn: () =>
      api.get<NotificationsResponse>('/notifications', {
        workspace_id: workspaceId,
        limit: 40,
        include_suppressed: false,
      }),
    enabled: Boolean(workspaceId),
    staleTime: 20_000,
  });

  const markReadMutation = useMutation({
    mutationFn: (notificationId: string) => api.post(`/notifications/${notificationId}/read`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['notifications', workspaceId] });
    },
  });

  const readAllMutation = useMutation({
    mutationFn: () =>
      api.post('/notifications/read-all', undefined, { params: { workspace_id: workspaceId } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['notifications', workspaceId] });
      toast.success('Все уведомления прочитаны');
    },
    onError: (error) => toast.error('Не удалось отметить уведомления', getErrorMessage(error)),
  });

  const unreadCount = notificationsQuery.data?.unread_count ?? 0;
  const items = notificationsQuery.data?.items ?? [];

  const handleItemClick = async (note: NotificationItem) => {
    if (!note.read_at) {
      try {
        await markReadMutation.mutateAsync(note.id);
      } catch (error) {
        toast.error('Не удалось отметить уведомление прочитанным', getErrorMessage(error));
      }
    }
    setOpen(false);
    if (note.event_id) {
      navigate(`/inbox?event=${encodeURIComponent(note.event_id)}`);
    }
  };

  return (
    <div className="notif-wrap" ref={wrapRef}>
      <button
        type="button"
        className="icon-btn notif-bell"
        aria-label={unreadCount > 0 ? `Уведомления, непрочитанных: ${unreadCount}` : 'Уведомления'}
        title="Уведомления"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Bell size={18} aria-hidden="true" />
        {unreadCount > 0 && (
          <span className="notif-badge" aria-hidden="true">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <>
          <div className="notif-scrim" aria-hidden="true" onClick={() => setOpen(false)} />
          <div className="popover notif-panel" id="notifications-panel" role="dialog" aria-label="Уведомления">
            <div className="notif-panel__head">
              <div>
                <div className="eyebrow">SYNODA · сигналы</div>
                <h2 className="notif-panel__title">Уведомления</h2>
              </div>
              <button
                type="button"
                className="icon-btn icon-btn--sm"
                onClick={() => setOpen(false)}
                aria-label="Закрыть уведомления"
                title="Закрыть"
              >
                <X size={17} aria-hidden="true" />
              </button>
            </div>
            <div className="notif-panel__toolbar">
              <span className="notif-panel__count">
                {unreadCount > 0 ? `${unreadCount} новых` : 'Всё прочитано'}
              </span>
              <Button
                variant="ghost"
                size="sm"
                loading={readAllMutation.isPending}
                disabled={unreadCount === 0}
                onClick={() => readAllMutation.mutate()}
                leftIcon={<CheckCheck size={15} aria-hidden="true" />}
              >
                Прочитать все
              </Button>
            </div>
            <div className="notif-panel__list">
              {!workspaceId && (
                <EmptyState
                  compact
                  icon={BellOff}
                  title="Нужно пространство"
                  description="Уведомления относятся к выбранному рабочему пространству."
                />
              )}
              {workspaceId && notificationsQuery.isPending && (
                <div className="notif-skeleton" aria-label="Загружаем уведомления">
                  {[0, 1, 2].map((key) => (
                    <div className="notif-skeleton__row" key={key}>
                      <Skeleton width="38%" height={12} />
                      <Skeleton width="88%" height={16} />
                      <Skeleton width="70%" height={12} />
                    </div>
                  ))}
                </div>
              )}
              {workspaceId && notificationsQuery.isError && (
                <ErrorState
                  compact
                  title="Уведомления недоступны"
                  message={getErrorMessage(notificationsQuery.error)}
                  onRetry={() => void notificationsQuery.refetch()}
                />
              )}
              {workspaceId && !notificationsQuery.isPending && !notificationsQuery.isError && items.length === 0 && (
                <EmptyState
                  compact
                  icon={BellOff}
                  title="Пока тихо"
                  description="Здесь появятся важные события, сработавшие наблюдения и сводки."
                />
              )}
              {workspaceId &&
                !notificationsQuery.isError &&
                items.map((note) => {
                  const unread = !note.read_at;
                  return (
                    <button
                      key={note.id}
                      type="button"
                      className={cn('notif-item', unread && 'is-unread')}
                      onClick={() => void handleItemClick(note)}
                    >
                      <span className="notif-item__top">
                        <span className="notif-item__kind">
                          {unread && <span className="notif-dot" aria-hidden="true" />}
                          {unread && <span className="sr-only">Новое. </span>}
                          {KIND_LABEL[note.kind] ?? note.kind}
                        </span>
                        <span className="notif-item__time">{formatRelative(note.created_at, tz)}</span>
                      </span>
                      <span className="notif-item__title">{note.title}</span>
                      {note.body && <span className="notif-item__body">{note.body}</span>}
                      <span className="notif-item__foot">
                        <PriorityBadge priority={note.priority} compact />
                        {unread && <span className="notif-item__new">Новое</span>}
                      </span>
                    </button>
                  );
                })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
