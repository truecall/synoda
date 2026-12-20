import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, getErrorMessage } from '../../lib/api';
import { useToast } from '../../components/ToastProvider';

export interface PendingEventAction {
  id: string;
  action: 'read' | 'important' | 'archive' | 'snooze';
}

export interface EventActions {
  pending: PendingEventAction | null;
  isPending: (eventId: string, action?: PendingEventAction['action']) => boolean;
  markRead: (eventId: string, read: boolean) => Promise<void>;
  markImportant: (eventId: string, important: boolean) => Promise<void>;
  archive: (eventId: string, archived: boolean) => Promise<void>;
  snooze: (eventId: string, until: string) => Promise<void>;
}

/**
 * Shared event mutations for Inbox cards and EventDrawer. Each action invalidates
 * the list, the opened detail, dashboard counts and notifications.
 */
export function useEventActions(workspaceId: string | null): EventActions {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [pending, setPending] = useState<PendingEventAction | null>(null);

  const invalidate = useCallback(
    (eventId: string) => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['events'] }),
        queryClient.invalidateQueries({ queryKey: ['event', eventId] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', workspaceId] }),
        queryClient.invalidateQueries({ queryKey: ['notifications', workspaceId] }),
        queryClient.invalidateQueries({ queryKey: ['search', workspaceId] }),
      ]);
    },
    [queryClient, workspaceId],
  );

  const run = useCallback(
    async (
      eventId: string,
      action: PendingEventAction['action'],
      request: () => Promise<unknown>,
      successMessage: string,
    ): Promise<void> => {
      if (pending) return;
      setPending({ id: eventId, action });
      try {
        await request();
        toast.success(successMessage);
        invalidate(eventId);
      } catch (error) {
        toast.error('Не удалось обновить событие', getErrorMessage(error));
      } finally {
        setPending((current) =>
          current && current.id === eventId && current.action === action ? null : current,
        );
      }
    },
    [invalidate, pending, toast],
  );

  const isPending = useCallback(
    (eventId: string, action?: PendingEventAction['action']) =>
      pending !== null && pending.id === eventId && (action === undefined || pending.action === action),
    [pending],
  );

  const markRead = useCallback(
    (eventId: string, read: boolean) =>
      run(
        eventId,
        'read',
        () => api.post(`/events/${eventId}/read`, { read }),
        read ? 'Событие отмечено прочитанным' : 'Событие возвращено в непрочитанные',
      ),
    [run],
  );

  const markImportant = useCallback(
    (eventId: string, important: boolean) =>
      run(
        eventId,
        'important',
        () => api.post(`/events/${eventId}/important`, { important }),
        important ? 'Событие отмечено как важное' : 'Отметка «Важное» снята',
      ),
    [run],
  );

  const archive = useCallback(
    (eventId: string, archived: boolean) =>
      run(
        eventId,
        'archive',
        () => api.post(`/events/${eventId}/archive`, { archived }),
        archived ? 'Событие убрано в архив' : 'Событие возвращено из архива',
      ),
    [run],
  );

  const snooze = useCallback(
    (eventId: string, until: string) =>
      run(
        eventId,
        'snooze',
        () => api.post(`/events/${eventId}/snooze`, { until }),
        'Событие отложено',
      ),
    [run],
  );

  return { pending, isPending, markRead, markImportant, archive, snooze };
}
