import {
  Check,
  CircleHelp,
  Clock3,
  LoaderCircle,
  Mail,
  ShieldAlert,
  X,
} from 'lucide-react';
import { Badge, Button, cn } from '../../components/ui';
import { ActionStateBadge, RiskBadge } from '../../components/Badges';
import { emailArgsFromCanonical } from '../../lib/approvals';
import { formatFullDateTime, formatRelative } from '../../lib/dates';
import type { ActionRequest, EmailSendArgs } from '../../lib/types';

/** Readable email.send preview (also reused in the explicit confirmation dialog). */
export function EmailDraftPreview({
  args,
  accountName,
}: {
  args: EmailSendArgs;
  accountName?: string;
}) {
  return (
    <div className="draft-preview">
      <div className="draft-preview__head">
        <span className="draft-preview__label">
          <Mail size={14} aria-hidden="true" />
          Черновик письма
        </span>
        <span className="draft-preview__readonly">только для чтения</span>
      </div>
      <div className="draft-preview__field">
        <span className="draft-preview__field-label">Кому</span>
        <div className="recipient-chips">
          {args.to.map((address) => (
            <span className="recipient-chip" key={address}>
              {address}
            </span>
          ))}
        </div>
      </div>
      <div className="draft-preview__field">
        <span className="draft-preview__field-label">Тема</span>
        <div className="draft-preview__subject">{args.subject}</div>
      </div>
      <div className="draft-preview__field">
        <span className="draft-preview__field-label">Текст</span>
        <div className="draft-preview__body">{args.body}</div>
      </div>
      <div className="draft-preview__account">
        <span>Аккаунт отправки</span>
        <span className="draft-preview__account-value">
          {accountName ? `${accountName} · ` : ''}
          <code title={args.account_id}>{args.account_id}</code>
        </span>
      </div>
    </div>
  );
}

/**
 * Card for one action request. R2 actions always show the exact payload that
 * will be executed; uncertain outcomes get a manual reconciliation block.
 */
export function ApprovalCard({
  action,
  timeZone,
  accountName,
  onApprove,
  onReject,
  onReconcile,
}: {
  action: ActionRequest;
  timeZone: string;
  accountName?: string;
  onApprove: () => void;
  onReject: () => void;
  onReconcile: (outcome: 'sent' | 'not_sent') => void;
}) {
  const state = action.approval_state;
  const emailArgs = emailArgsFromCanonical(action.canonical_args);
  const email = action.tool_id === 'email.send' ? emailArgs : null;
  const expiredByTime =
    state === 'awaiting_approval' && new Date(action.expires_at).getTime() <= Date.now();
  const reconciling = state === 'unknown' || state === 'executing';
  const showRawJson = !email;

  return (
    <article className={cn('approval-card card', `approval-card--${state}`)} aria-label={action.title}>
      <div className="approval-card__head">
        <div className="approval-card__tags">
          <RiskBadge risk={action.risk} />
          <ActionStateBadge state={state} />
          {expiredByTime && <Badge tone="red">Срок истёк</Badge>}
          <span className="tool-tag" title={`Инструмент: ${action.tool_id}`}>
            {action.tool_id}
          </span>
        </div>
        <span className="approval-card__created" title={formatFullDateTime(action.created_at, timeZone)}>
          {formatRelative(action.created_at, timeZone)}
        </span>
      </div>

      <h2 className="approval-card__title">{action.title}</h2>
      {action.summary && <p className="approval-card__summary">{action.summary}</p>}

      <div className="approval-meta">
        <div className="approval-meta__item">
          <span className="approval-meta__label">Цель действия</span>
          <span className="approval-meta__value">{action.target || '—'}</span>
        </div>
        <div className="approval-meta__item">
          <span className="approval-meta__label">Действует до</span>
          <span className={cn('approval-meta__value', expiredByTime && 'approval-meta__value--expired')}>
            <Clock3 size={13} aria-hidden="true" />
            {formatFullDateTime(action.expires_at, timeZone)}
            {expiredByTime && ' · срок истёк'}
          </span>
        </div>
        {action.decided_at && (
          <div className="approval-meta__item">
            <span className="approval-meta__label">Решение принято</span>
            <span className="approval-meta__value">{formatFullDateTime(action.decided_at, timeZone)}</span>
          </div>
        )}
      </div>

      {email ? (
        <EmailDraftPreview args={email} accountName={accountName} />
      ) : showRawJson ? (
        <div className="approval-raw">
          <div className="draft-preview__head">
            <span className="draft-preview__label">
              <ShieldAlert size={14} aria-hidden="true" />
              Точные параметры действия
            </span>
          </div>
          <pre className="approval-args">{JSON.stringify(action.canonical_args, null, 2)}</pre>
          <div className="draft-preview__account">
            <span>Хеш параметров</span>
            <code title={action.args_hash}>{action.args_hash}</code>
          </div>
        </div>
      ) : null}

      {reconciling && (
        <div className="reconcile-box" role="group" aria-label="Подтверждение результата отправки">
          <div className="reconcile-box__title">
            {state === 'executing' ? (
              <LoaderCircle size={17} aria-hidden="true" />
            ) : (
              <CircleHelp size={17} aria-hidden="true" />
            )}
            <span>
              {state === 'executing'
                ? 'Отправка ещё выполняется'
                : 'Неизвестно, было ли письмо отправлено'}
            </span>
          </div>
          <p className="reconcile-box__text">
            {state === 'executing'
              ? 'Если статус долго не меняется, проверьте папку «Отправленные» в почтовом ящике. SYNODA не будет отправлять письмо повторно, пока вы не подтвердите фактический результат.'
              : 'Проверьте папку «Отправленные» в почтовом ящике и укажите, что произошло на самом деле. Повторная отправка не выполняется — вы только фиксируете результат для журнала.'}
          </p>
          <div className="reconcile-box__actions">
            <Button
              variant="primary"
              size="sm"
              leftIcon={<Check size={15} aria-hidden="true" />}
              onClick={() => onReconcile('sent')}
            >
              Письмо отправлено
            </Button>
            <Button
              variant="secondary"
              size="sm"
              leftIcon={<X size={15} aria-hidden="true" />}
              onClick={() => onReconcile('not_sent')}
            >
              Письмо не отправлено
            </Button>
          </div>
        </div>
      )}

      {state === 'awaiting_approval' && (
        <div className="approval-card__actions">
          <div className="approval-card__actions-copy">
            {expiredByTime
              ? 'Срок действия заявки истёк — подтвердить её уже нельзя. Отклоните заявку или создайте новый черновик.'
              : 'Проверьте адресатов и текст. После подтверждения действие будет выполнено по-настоящему.'}
          </div>
          <div className="approval-card__actions-buttons">
            <Button
              variant="secondary"
              onClick={onReject}
              leftIcon={<X size={16} aria-hidden="true" />}
            >
              Отклонить
            </Button>
            <Button
              variant="primary"
              onClick={onApprove}
              disabled={expiredByTime}
              leftIcon={<Check size={16} aria-hidden="true" />}
            >
              Подтвердить
            </Button>
          </div>
        </div>
      )}
    </article>
  );
}
