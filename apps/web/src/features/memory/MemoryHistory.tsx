import { useQuery } from '@tanstack/react-query';
import { api, getErrorMessage } from '../../lib/api';
import { formatShortDateTime } from '../../lib/dates';
import { MEMORY_STATUS_LABEL } from '../../lib/labels';
import type { MemoryVersionItem } from '../../lib/types';
import { ErrorState, Skeleton } from '../../components/ui';

/** Previous versions of one memory record (the current version is shown on the card). */
export function MemoryHistory({ memoryId, timeZone }: { memoryId: string; timeZone: string }) {
  const historyQuery = useQuery({
    queryKey: ['memory-history', memoryId],
    queryFn: () =>
      api.get<{ items: MemoryVersionItem[] }>(`/agent/memories/${memoryId}/history`),
    staleTime: 15_000,
  });

  if (historyQuery.isPending) {
    return (
      <div className="memory-history" aria-label="Загружаем историю версий">
        <Skeleton width={150} height={12} />
        <Skeleton width="92%" height={13} style={{ marginTop: 12 }} />
        <Skeleton width="76%" height={13} style={{ marginTop: 7 }} />
      </div>
    );
  }

  if (historyQuery.isError) {
    return (
      <div className="memory-history">
        <ErrorState
          compact
          title="Не удалось загрузить историю"
          message={getErrorMessage(historyQuery.error)}
          onRetry={() => void historyQuery.refetch()}
        />
      </div>
    );
  }

  const items = historyQuery.data?.items ?? [];
  if (items.length === 0) {
    return (
      <div className="memory-history">
        <p className="memory-history__empty">Предыдущих версий пока нет — запись ещё не редактировали.</p>
      </div>
    );
  }

  return (
    <div className="memory-history" aria-label="История предыдущих версий">
      <div className="memory-history__title">Предыдущие версии</div>
      <ol className="memory-history__list">
        {items.map((item) => (
          <li className="memory-history__item" key={item.id}>
            <div className="memory-history__meta">
              <span className="memory-history__version">Версия {item.version}</span>
              <span>{MEMORY_STATUS_LABEL[item.status] ?? item.status}</span>
              <span>{formatShortDateTime(item.created_at, timeZone, true)}</span>
            </div>
            {item.key && <div className="memory-history__key">{item.key}</div>}
            <div className="memory-history__content">{item.content}</div>
          </li>
        ))}
      </ol>
    </div>
  );
}
