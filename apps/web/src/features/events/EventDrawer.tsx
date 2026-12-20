import { useQuery } from '@tanstack/react-query';
import {
  Archive,
  ArchiveRestore,
  Clock3,
  ExternalLink,
  Mail,
  MailOpen,
  Sparkles,
  Star,
} from 'lucide-react';
import { useAuth } from '../../app/AuthProvider';
import { useWorkspace } from '../../app/WorkspaceProvider';
import { Drawer } from '../../components/Modal';
import { PriorityBadge } from '../../components/Badges';
import { SourceIcon } from '../../components/SourceIcon';
import { Button, ErrorState, Skeleton } from '../../components/ui';
import { api, getErrorMessage } from '../../lib/api';
import { formatFullDateTime, formatRelative, safeTimeZone } from '../../lib/dates';
import { safeExternalUrl } from '../../lib/integrations';
import { connectorLabel, eventTypeLabel } from '../../lib/labels';
import type { EventDetail } from '../../lib/types';
import { SnoozeMenu } from './SnoozeMenu';
import { useEventActions } from './useEventActions';

/**
 * Right-hand event detail. The inbox controls its id through ?event=<id>, while
 * dashboard and assistant use local state with the same component.
 */
export function EventDrawer({
  eventId,
  onClose,
}: {
  eventId: string | null;
  onClose: () => void;
}) {
  const { workspaceId } = useWorkspace();
  const { user } = useAuth();
  const tz = safeTimeZone(user?.timezone);
  const actions = useEventActions(workspaceId);
  const detailQuery = useQuery({
    queryKey: ['event', eventId],
    queryFn: () => api.get<{ event: EventDetail }>(`/events/${eventId}`),
    enabled: Boolean(eventId),
    staleTime: 15_000,
  });
  const event = detailQuery.data?.event ?? null;

  const pendingAction = event ? actions.isPending(event.id) : false;
  const externalUrl = safeExternalUrl(event?.origin_url ?? null);

  const headerContent = event ? (
    <div className="event-drawer__kicker">
      <span className="event-drawer__source">
        <SourceIcon type={event.source.type} size="sm" />
        <span>{event.source.name}</span>
      </span>
      <PriorityBadge priority={event.priority} />
    </div>
  ) : (
    <div className="event-drawer__kicker">
      <span className="eyebrow">Событие</span>
    </div>
  );

  return (
    <Drawer
      open={Boolean(eventId)}
      onClose={onClose}
      title="Событие"
      headerContent={headerContent}
      width="md"
      className="event-drawer"
      bodyClassName="event-drawer__body"
      footer={
        event ? (
          <div className="event-drawer__actions" role="group" aria-label="Действия с событием">
            <Button
              variant="secondary"
              onClick={() => void actions.markRead(event.id, !event.state.read)}
              loading={actions.isPending(event.id, 'read')}
              disabled={pendingAction && !actions.isPending(event.id, 'read')}
              leftIcon={
                event.state.read ? <Mail size={16} aria-hidden="true" /> : <MailOpen size={16} aria-hidden="true" />
              }
            >
              {event.state.read ? 'В непрочитанные' : 'Прочитано'}
            </Button>
            <Button
              variant="secondary"
              onClick={() => void actions.markImportant(event.id, !event.state.marked_important)}
              loading={actions.isPending(event.id, 'important')}
              disabled={pendingAction && !actions.isPending(event.id, 'important')}
              leftIcon={
                <Star
                  size={16}
                  fill={event.state.marked_important ? 'currentColor' : 'none'}
                  aria-hidden="true"
                />
              }
            >
              {event.state.marked_important ? 'Не важное' : 'Важное'}
            </Button>
            {!event.state.archived && (
              <SnoozeMenu
                variant="button"
                placement="up"
                disabled={pendingAction}
                onSelect={(until) => void actions.snooze(event.id, until)}
              />
            )}
            <Button
              variant="secondary"
              onClick={() => void actions.archive(event.id, !event.state.archived)}
              loading={actions.isPending(event.id, 'archive')}
              disabled={pendingAction && !actions.isPending(event.id, 'archive')}
              leftIcon={
                event.state.archived ? (
                  <ArchiveRestore size={16} aria-hidden="true" />
                ) : (
                  <Archive size={16} aria-hidden="true" />
                )
              }
            >
              {event.state.archived ? 'Из архива' : 'В архив'}
            </Button>
          </div>
        ) : undefined
      }
    >
      {detailQuery.isPending && (
        <div className="event-detail event-detail--loading" aria-label="Загружаем событие">
          <Skeleton width="34%" height={13} />
          <Skeleton width="88%" height={26} />
          <Skeleton width="64%" height={26} />
          <Skeleton width="46%" height={14} />
          <div className="event-detail__skeleton-body">
            <Skeleton width="100%" height={14} />
            <Skeleton width="94%" height={14} />
            <Skeleton width="97%" height={14} />
            <Skeleton width="72%" height={14} />
            <Skeleton width="89%" height={14} />
            <Skeleton width="56%" height={14} />
          </div>
        </div>
      )}

      {detailQuery.isError && (
        <ErrorState
          title="Не удалось открыть событие"
          message={getErrorMessage(detailQuery.error)}
          onRetry={() => void detailQuery.refetch()}
        />
      )}

      {event && (
        <article className="event-detail">
          <h2 className="event-detail__subject">{event.subject}</h2>
          <div className="event-detail__byline">
            <span>{event.actor_name ? `От: ${event.actor_name}` : 'Автор не указан'}</span>
            <span aria-hidden="true">·</span>
            <time dateTime={event.occurred_at} title={formatFullDateTime(event.occurred_at, tz)}>
              {formatRelative(event.occurred_at, tz)}
            </time>
          </div>

          {event.priority_reasons.length > 0 && (
            <section className="priority-reasons" aria-label="Причины приоритета">
              <div className="priority-reasons__title">
                <Sparkles size={14} aria-hidden="true" />
                <span>Почему такой приоритет</span>
              </div>
              <ul className="priority-reasons__list">
                {event.priority_reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            </section>
          )}

          <section className="event-detail__content" aria-label="Содержание события">
            <div className="event-detail__label">Содержание</div>
            <div className="event-detail__text">
              {event.body_text?.trim()
                ? event.body_text
                : event.preview?.trim()
                  ? event.preview
                  : 'Источник не передал текст этого события.'}
            </div>
          </section>

          {externalUrl && (
            <a
              className="btn btn--secondary btn--md event-detail__external"
              href={externalUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span className="btn__label">Открыть в источнике</span>
              <ExternalLink size={16} aria-hidden="true" />
            </a>
          )}

          <section className="event-detail__meta" aria-label="Сведения о событии">
            <div className="event-detail__label">Сведения</div>
            <dl className="meta-grid">
              <div className="meta-grid__row">
                <dt>Тип</dt>
                <dd>
                  {eventTypeLabel(event.event_type)}
                  <span className="meta-grid__code">{event.event_type}</span>
                </dd>
              </div>
              <div className="meta-grid__row">
                <dt>Источник</dt>
                <dd>
                  {event.source.name}
                  <span className="meta-grid__code">{connectorLabel(event.source.type)}</span>
                </dd>
              </div>
              <div className="meta-grid__row">
                <dt>Получено</dt>
                <dd>{formatFullDateTime(event.received_at, tz)}</dd>
              </div>
              <div className="meta-grid__row">
                <dt>Состояние</dt>
                <dd>
                  <span className="inline-status">
                    {event.state.read ? (
                      <MailOpen size={14} aria-hidden="true" />
                    ) : (
                      <Mail size={14} aria-hidden="true" />
                    )}
                    {event.state.read ? 'Прочитано' : 'Не прочитано'}
                  </span>
                  {event.state.marked_important && (
                    <span className="inline-status">
                      <Star size={14} aria-hidden="true" />
                      Важное
                    </span>
                  )}
                  {event.state.snoozed && event.state.snoozed_until && (
                    <span className="inline-status">
                      <Clock3 size={14} aria-hidden="true" />
                      Отложено до {formatFullDateTime(event.state.snoozed_until, tz)}
                    </span>
                  )}
                  {event.state.archived && (
                    <span className="inline-status">
                      <Archive size={14} aria-hidden="true" />
                      В архиве
                    </span>
                  )}
                </dd>
              </div>
              <div className="meta-grid__row">
                <dt>ID события</dt>
                <dd>
                  <span className="meta-grid__code meta-grid__code--block" title={event.id}>
                    {event.id}
                  </span>
                </dd>
              </div>
            </dl>
          </section>
        </article>
      )}
    </Drawer>
  );
}
