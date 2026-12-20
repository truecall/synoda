import { useEffect } from 'react';
import type { QueryClient } from '@tanstack/react-query';

const ENTITY_TYPES = [
  'event',
  'task',
  'integration',
  'agent',
  'action',
  'memory',
  'observation',
  'workspace',
  'notification',
  'ai_settings',
] as const;

const ACTIONS = ['created', 'updated', 'deleted'] as const;

// EventSource cannot listen to arbitrary named events, so we subscribe to every
// entity.action pair the backend emits, plus the unnamed default message event.
const SSE_EVENT_NAMES: string[] = [
  ...ENTITY_TYPES.flatMap((entity) => ACTIONS.map((action) => `${entity}.${action}`)),
  'reconnect',
];

const INVALIDATED_KEYS = [
  'dashboard',
  'events',
  'event',
  'notifications',
  'integrations',
  'actions',
  'tasks',
  'calendar',
  'observations',
  'memories',
  'memory-history',
  'threads',
  'thread',
  'usage',
  'search',
  'weather',
  'ai-settings',
  'models',
] as const;

/**
 * Subscribes to the workspace change stream. Any real change invalidates the
 * relevant React Query caches (debounced); `/api` data is never cached by the SW.
 */
export function useWorkspaceStream(workspaceId: string | null, queryClient: QueryClient): void {
  useEffect(() => {
    if (!workspaceId) return undefined;
    if (typeof EventSource === 'undefined') return undefined;

    let source: EventSource;
    try {
      source = new EventSource(`/api/v1/stream?workspace_id=${encodeURIComponent(workspaceId)}`, {
        withCredentials: true,
      });
    } catch {
      return undefined;
    }

    let timer: number | null = null;
    const scheduleInvalidation = () => {
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        void Promise.all(
          INVALIDATED_KEYS.map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
        );
      }, 350);
    };

    const handleEvent = (event: Event) => {
      if (event.type === 'ready') return;
      const message = event as MessageEvent<string>;
      let payload: unknown = null;
      try {
        payload = message.data ? (JSON.parse(message.data) as unknown) : null;
      } catch {
        payload = null;
      }
      if (payload && typeof payload === 'object') {
        const data = payload as Record<string, unknown>;
        const action = typeof data.action === 'string' ? data.action : '';
        const reason = typeof data.reason === 'string' ? data.reason : '';
        if (action === 'keepalive' || reason === 'keepalive' || reason === 'ready') return;
      }
      scheduleInvalidation();
    };

    const onReady = (event: Event) => {
      // The ready frame only carries the initial cursor; nothing changed yet.
      event.stopPropagation?.();
    };

    source.onmessage = handleEvent;
    source.addEventListener('ready', onReady);
    for (const name of SSE_EVENT_NAMES) {
      source.addEventListener(name, handleEvent);
    }

    return () => {
      if (timer !== null) window.clearTimeout(timer);
      source.onmessage = null;
      source.removeEventListener('ready', onReady);
      for (const name of SSE_EVENT_NAMES) {
        source.removeEventListener(name, handleEvent);
      }
      source.close();
    };
  }, [workspaceId, queryClient]);
}
