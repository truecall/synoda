import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Plug, ShieldCheck } from 'lucide-react';
import { Modal } from '../../components/Modal';
import { Button, Field, FormError, Skeleton, cn } from '../../components/ui';
import { useToast } from '../../components/ToastProvider';
import {
  eligibleEmailAccounts,
  invalidEmails,
  parseEmailList,
} from '../../lib/approvals';
import { api, getErrorMessage } from '../../lib/api';
import type { ActionRequest, Integration } from '../../lib/types';

interface FieldErrors {
  to?: string;
  subject?: string;
  body?: string;
  account?: string;
}

/**
 * "Подготовить письмо" form. It only creates an R2 draft action — sending happens
 * later, after an explicit confirmation with the same preview.
 */
export function ComposeEmailModal({
  open,
  workspaceId,
  onClose,
  onCreated,
}: {
  open: boolean;
  workspaceId: string;
  onClose: () => void;
  onCreated: (action: ActionRequest) => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [accountId, setAccountId] = useState('');
  const [to, setTo] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});

  const integrationsQuery = useQuery({
    queryKey: ['integrations', workspaceId],
    queryFn: () => api.get<{ items: Integration[] }>('/integrations', { workspace_id: workspaceId }),
    enabled: open && Boolean(workspaceId),
    staleTime: 60_000,
  });
  const allAccounts = integrationsQuery.data?.items ?? [];
  const eligible = useMemo(() => eligibleEmailAccounts(allAccounts), [allAccounts]);
  const selectedAccount = eligible.find((account) => account.id === accountId) ?? null;

  useEffect(() => {
    if (!open) return;
    setAccountId('');
    setTo('');
    setSubject('');
    setBody('');
    setErrors({});
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (eligible.length === 0) {
      if (accountId) setAccountId('');
      return;
    }
    if (!eligible.some((account) => account.id === accountId)) {
      setAccountId(eligible[0]?.id ?? '');
    }
  }, [eligible, accountId, open]);

  const createMutation = useMutation({
    mutationFn: (args: {
      account_id: string;
      to: string[];
      subject: string;
      body: string;
    }) =>
      api.post<{ action: ActionRequest }>('/agent/actions', {
        workspace_id: workspaceId,
        tool_id: 'email.send',
        args,
      }),
    onSuccess: (response) => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['actions', workspaceId] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', workspaceId] }),
      ]);
      toast.success('Черновик письма создан', 'Проверьте получателей и подтвердите отправку в карточке действия.');
      onCreated(response.action);
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const nextErrors: FieldErrors = {};
    const recipients = parseEmailList(to);
    const bad = invalidEmails(recipients);
    if (recipients.length === 0) nextErrors.to = 'Укажите хотя бы одного получателя.';
    else if (recipients.length > 10) nextErrors.to = 'Можно добавить не больше 10 получателей.';
    else if (bad.length > 0) nextErrors.to = `Проверьте адреса: ${bad.join(', ')}.`;

    const cleanSubject = subject.trim();
    if (!cleanSubject) nextErrors.subject = 'Напишите тему письма.';
    else if (cleanSubject.length > 200) nextErrors.subject = 'Тема должна быть короче 200 символов.';
    else if (/[\r\n]/.test(cleanSubject)) nextErrors.subject = 'В теме письма не должно быть переводов строк.';

    const cleanBody = body.trim();
    if (!cleanBody) nextErrors.body = 'Добавьте текст письма.';
    else if (cleanBody.length > 50_000) nextErrors.body = 'Текст письма слишком длинный.';

    if (!selectedAccount) nextErrors.account = 'Выберите аккаунт отправки.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0 || !selectedAccount) return;

    createMutation.mutate({
      account_id: selectedAccount.id,
      to: recipients,
      subject: cleanSubject,
      body: cleanBody,
    });
  };

  const canSubmit = eligible.length > 0 && !integrationsQuery.isPending;

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!createMutation.isPending) onClose();
      }}
      title="Подготовить письмо"
      description="SYNODA создаст черновик-заявку. Отправка произойдёт только после вашего подтверждения."
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={createMutation.isPending}>
            Отмена
          </Button>
          <Button
            variant="primary"
            type="submit"
            form="compose-email-form"
            loading={createMutation.isPending}
            disabled={!canSubmit}
          >
            Создать черновик
          </Button>
        </>
      }
    >
      <form id="compose-email-form" className="form-stack" onSubmit={handleSubmit}>
        <div className="compose-note">
          <ShieldCheck size={17} aria-hidden="true" />
          <p>
            Письмо уйдёт только после отдельного подтверждения. До этого момента его можно отклонить или
            отредактировать, создав новый черновик.
          </p>
        </div>

        {integrationsQuery.isPending && (
          <div aria-label="Загружаем аккаунты отправки">
            <Skeleton width="24%" height={13} />
            <Skeleton width="100%" height={42} radius={10} style={{ marginTop: 8 }} />
          </div>
        )}

        {integrationsQuery.isError && (
          <div className="compose-integrations-error">
            <FormError message={`Не удалось загрузить интеграции. ${getErrorMessage(integrationsQuery.error)}`} />
            <Button variant="secondary" size="sm" onClick={() => void integrationsQuery.refetch()}>
              Повторить
            </Button>
          </div>
        )}

        {!integrationsQuery.isPending && !integrationsQuery.isError && eligible.length === 0 && (
          <div className="compose-no-account" role="status">
            <span className="compose-no-account__icon" aria-hidden="true">
              <AlertTriangle size={19} />
            </span>
            <div>
              <div className="compose-no-account__title">Нет IMAP-интеграции с правом отправки</div>
              <p>
                Чтобы подготовить письмо, подключите IMAP-аккаунт и настройте SMTP в его параметрах
                (<code>smtp_host</code>, <code>from_address</code>). После этого аккаунт появится в списке.
              </p>
              <Link to="/integrations" className="text-link" onClick={onClose}>
                <Plug size={14} aria-hidden="true" />
                <span>Перейти к интеграциям</span>
              </Link>
            </div>
          </div>
        )}

        {!integrationsQuery.isPending && !integrationsQuery.isError && eligible.length > 0 && (
          <Field
            label="Аккаунт отправки"
            required
            error={errors.account}
            hint="Только IMAP-интеграции с правом smtp:send в статусе «Активна» или «Работает с ошибками»."
          >
            <select
              className="input"
              value={selectedAccount?.id ?? ''}
              onChange={(event) => {
                setAccountId(event.target.value);
                setErrors((current) => ({ ...current, account: undefined }));
              }}
              required
            >
              {eligible.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.display_name}
                  {account.status === 'degraded' ? ' · работает с ошибками' : ''}
                </option>
              ))}
            </select>
          </Field>
        )}

        <div className={cn(eligible.length === 0 && 'compose-disabled-fields')}>
          <Field
            label="Кому"
            required
            error={errors.to}
            hint="Адреса через запятую, до 10 получателей."
          >
            <textarea
              className={cn('input', 'textarea', 'textarea--compact')}
              rows={2}
              value={to}
              onChange={(event) => setTo(event.target.value)}
              placeholder="client@example.com, team@example.com"
              autoComplete="off"
              spellCheck={false}
              disabled={!canSubmit}
              data-autofocus
            />
          </Field>
          <Field label="Тема" required error={errors.subject}>
            <input
              className="input"
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              placeholder="О чём письмо?"
              maxLength={200}
              disabled={!canSubmit}
              required
            />
          </Field>
          <Field label="Текст письма" required error={errors.body}>
            <textarea
              className={cn('input', 'textarea')}
              rows={8}
              value={body}
              onChange={(event) => setBody(event.target.value)}
              placeholder="Здравствуйте! …"
              maxLength={50000}
              disabled={!canSubmit}
              required
            />
          </Field>
        </div>

        <FormError message={createMutation.isError ? getErrorMessage(createMutation.error) : null} />
      </form>
    </Modal>
  );
}
