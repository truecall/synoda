import {
  Archive,
  ArchiveRestore,
  Clock3,
  Mail,
  MailOpen,
  Sparkles,
  Star,
} from 'lucide-react';
import { Badge } from '../../components/ui';
import { PriorityBadge } from '../../components/Badges';
import { SourceIcon } from '../../components/SourceIcon';
import { eventTypeLabel } from '../../lib/labels';
import { formatAgendaTime, formatRelative, formatShortDateTime } from '../../lib/dates';
import type { EventItem } from '../../lib/types';
import { cn } from '../../components/ui';
import { SnoozeMenu } from './SnoozeMenu';
import type { EventActions } from './useEventActions';

export function EventCard({
  event,
  timeZone,
  onOpen,
  actions,
  showSnooze = true,
}: {
  event: EventItem;
  timeZone: string;
  onOpen: () => void;
  actions: EventActions;
  showSnooze?: boolean;
}) {
  const { state } = event;
  const pending = actions.isPending(event.id);
  const readPending = actions.isPending(event.id, 'read');
  const importantPending = actions.isPending(event.id, 'important');
  const archivePending = actions.isPending(event.id, 'archive');
  const reasons = event.priority_reasons.slice(0, 2);

  return (
    <article
      className={cn(
        'event-card',
        !state.read && 'event-card--unread',
        state.marked_important && 'event-card--important',
        state.archived && 'event-card--archived',
      )}
    >
      <button
        type="button"
        className="event-card__body"
        onClick={onOpen}
        aria-label={`Открыть событие: ${event.subject}`}
      >
        <span className="event-card__top">
          <span className="event-card__source">
            <SourceIcon type={event.source.type} size="sm" />
            <span className="event-card__source-name">{event.source.name}</span>
          </span>
          <span className="event-card__sep" aria-hidden="true">
            ·
          </span>
          <span className="event-card__type">{eventTypeLabel(event.event_type)}</span>
          {event.actor_name && (
            <>
              <span className="event-card__sep" aria-hidden="true">
                ·
              </span>
              <span className="event-card__actor">{event.actor_name}</span>
            </>
          )}
          <span className="event-card__spacer" />
          <span
            className="event-card__state-icon"
            title={state.read ? 'Прочитано' : 'Не прочитано'}
            aria-label={state.read ? 'Прочитано' : 'Не прочитано'}
          >
            {state.read ? <MailOpen size={14} aria-hidden="true" /> : <Mail size={14} aria-hidden="true" />}
          </span>
          <span className="event-card__time" title={formatShortDateTime(event.occurred_at, timeZone, true)}>
            {formatRelative(event.occurred_at, timeZone)}
          </span>
        </span>

        <span className="event-card__heading">
          {!state.read && <span className="unread-dot" aria-hidden="true" />}
          <span className="event-card__subject">{event.subject}</span>
        </span>

        {event.preview && <span className="event-card__preview">{event.preview}</span>}

        <span className="event-card__meta">
          <PriorityBadge priority={event.priority} />
          {state.marked_important && (
            <Badge tone="amber" icon={<Star size={12} aria-hidden="true" />}>
              Важное
            </Badge>
          )}
          {state.snoozed && state.snoozed_until && (
            <Badge tone="violet" icon={<Clock3 size={12} aria-hidden="true" />}>
              Отложено до {formatAgendaTime(state.snoozed_until, timeZone)}
            </Badge>
          )}
          {state.archived && (
            <Badge tone="neutral" icon={<Archive size={12} aria-hidden="true" />}>
              В архиве
            </Badge>
          )}
          {reasons.map((reason) => (
            <span className="event-card__reason" key={reason} title={reason}>
              <Sparkles size={12} aria-hidden="true" />
              <span>{reason}</span>
            </span>
          ))}
        </span>
      </button>

      <div className="event-card__actions" role="group" aria-label="Быстрые действия">
        <button
          type="button"
          className="icon-btn icon-btn--sm event-card__action"
          onClick={() => void actions.markRead(event.id, !state.read)}
          disabled={pending}
          aria-label={state.read ? 'Вернуть в непрочитанные' : 'Отметить прочитанным'}
          title={state.read ? 'Вернуть в непрочитанные' : 'Отметить прочитанным'}
        >
          {readPending ? (
            <span className="mini-loader" aria-hidden="true" />
          ) : state.read ? (
            <Mail size={16} aria-hidden="true" />
          ) : (
            <MailOpen size={16} aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          className={cn('icon-btn icon-btn--sm event-card__action', state.marked_important && 'is-active')}
          onClick={() => void actions.markImportant(event.id, !state.marked_important)}
          disabled={pending}
          aria-label={state.marked_important ? 'Убрать отметку «Важное»' : 'Отметить как важное'}
          title={state.marked_important ? 'Убрать из важного' : 'Отметить важным'}
          aria-pressed={state.marked_important}
        >
          {importantPending ? (
            <span className="mini-loader" aria-hidden="true" />
          ) : (
            <Star size={16} fill={state.marked_important ? 'currentColor' : 'none'} aria-hidden="true" />
          )}
        </button>
        <button
          type="button"
          className="icon-btn icon-btn--sm event-card__action"
          onClick={() => void actions.archive(event.id, !state.archived)}
          disabled={pending}
          aria-label={state.archived ? 'Вернуть из архива' : 'Убрать в архив'}
          title={state.archived ? 'Вернуть из архива' : 'Убрать в архив'}
        >
          {archivePending ? (
            <span className="mini-loader" aria-hidden="true" />
          ) : state.archived ? (
            <ArchiveRestore size={16} aria-hidden="true" />
          ) : (
            <Archive size={16} aria-hidden="true" />
          )}
        </button>
        {showSnooze && !state.archived && (
          <SnoozeMenu
            disabled={pending}
            onSelect={(until) => void actions.snooze(event.id, until)}
          />
        )}
      </div>
    </article>
  );
}
