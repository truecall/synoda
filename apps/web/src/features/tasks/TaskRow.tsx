import {
  Clock3,
  ExternalLink,
  LockKeyhole,
  Pencil,
  Trash2,
  UserRound,
} from 'lucide-react';
import { Badge, cn } from '../../components/ui';
import { PriorityBadge } from '../../components/Badges';
import { SourceIcon } from '../../components/SourceIcon';
import {
  formatShortDateTime,
  formatTime,
  getZonedParts,
  addCivilDays,
  civilKey,
  civilOfParts,
} from '../../lib/dates';
import { safeExternalUrl } from '../../lib/integrations';
import type { Task } from '../../lib/types';

function taskDueLabel(dueIso: string, timeZone: string, now: Date): string {
  const due = new Date(dueIso);
  if (Number.isNaN(due.getTime())) return '';
  const dueCivil = civilOfParts(getZonedParts(due, timeZone));
  const nowCivil = civilOfParts(getZonedParts(now, timeZone));
  const time = formatTime(due, timeZone);
  if (civilKey(dueCivil) === civilKey(nowCivil)) return `Сегодня, ${time}`;
  if (civilKey(dueCivil) === civilKey(addCivilDays(nowCivil, 1))) return `Завтра, ${time}`;
  if (civilKey(dueCivil) === civilKey(addCivilDays(nowCivil, -1))) return `Вчера, ${time}`;
  return formatShortDateTime(due, timeZone, dueCivil.year !== nowCivil.year);
}

export function TaskRow({
  task,
  timeZone,
  togglePending,
  onToggle,
  onEdit,
  onDelete,
}: {
  task: Task;
  timeZone: string;
  togglePending: boolean;
  onToggle: (done: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const done = task.status === 'done';
  const overdue = Boolean(task.overdue) && !done;
  const externalUrl = safeExternalUrl(task.origin_url);
  return (
    <article className={cn('task-row', done && 'is-done', overdue && 'is-overdue')}>
      {task.is_local ? (
        <input
          type="checkbox"
          className="task-check"
          checked={done}
          onChange={(event) => onToggle(event.target.checked)}
          disabled={togglePending}
          aria-label={done ? `Вернуть задачу «${task.title}» в работу` : `Отметить задачу «${task.title}» выполненной`}
          title={done ? 'Вернуть в работу' : 'Отметить выполненной'}
        />
      ) : (
        <span className="task-check-lock" title="Внешняя задача — только чтение" aria-hidden="true">
          <LockKeyhole size={15} />
        </span>
      )}

      <div className="task-row__body">
        <div className="task-row__top">
          <h3 className="task-row__title">{task.title}</h3>
          <PriorityBadge priority={task.priority} compact />
        </div>
        {task.description && <p className="task-row__description">{task.description}</p>}
        <div className="task-row__meta">
          <span className="task-source">
            <SourceIcon type={task.source_type} size="sm" />
            <span>{task.source_name || 'SYNODA'}</span>
          </span>
          {!task.is_local && (
            <Badge tone="neutral" icon={<LockKeyhole size={12} aria-hidden="true" />}>
              Только чтение
            </Badge>
          )}
          {task.due_at ? (
            <span className={cn('task-due', overdue && 'is-overdue')}>
              <Clock3 size={13} aria-hidden="true" />
              {overdue && <span className="task-due__overdue">Просрочено</span>}
              {taskDueLabel(task.due_at, timeZone, new Date())}
            </span>
          ) : (
            <span className="task-due task-due--none">Без срока</span>
          )}
          {task.owner_name && (
            <span className="task-owner">
              <UserRound size={13} aria-hidden="true" />
              {task.owner_name}
            </span>
          )}
        </div>
      </div>

      <div className="task-row__actions">
        {externalUrl && (
          <a
            className="icon-btn icon-btn--sm"
            href={externalUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Открыть задачу «${task.title}» в источнике`}
            title="Открыть в источнике"
          >
            <ExternalLink size={16} aria-hidden="true" />
          </a>
        )}
        {task.is_local && (
          <>
            <button
              type="button"
              className="icon-btn icon-btn--sm"
              onClick={onEdit}
              aria-label={`Редактировать задачу «${task.title}»`}
              title="Редактировать"
            >
              <Pencil size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="icon-btn icon-btn--sm task-row__delete"
              onClick={onDelete}
              aria-label={`Удалить задачу «${task.title}»`}
              title="Удалить"
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
    </article>
  );
}
