import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, History, Plus, ShieldCheck, X } from 'lucide-react';
import { useAuth } from '../app/AuthProvider';
import { useWorkspace } from '../app/WorkspaceProvider';
import { NoWorkspaceState } from '../features/workspaces/NoWorkspaceState';
import { ApprovalCard, EmailDraftPreview } from '../features/approvals/ApprovalCard';
import { ComposeEmailModal } from '../features/approvals/ComposeEmailModal';
import { ConfirmDialog, Modal } from '../components/Modal';
import {
  Button,
  EmptyState,
  ErrorState,
  Field,
  FormError,
  PageHeader,
  Skeleton,
  Tabs,
  cn,
} from '../components/ui';
import { useToast } from '../components/ToastProvider';
import { emailArgsFromCanonical } from '../lib/approvals';
import { api, getErrorMessage } from '../lib/api';
import { formatShortDateTime, safeTimeZone } from '../lib/dates';
import type { ActionRequest, ActionsResponse, Integration } from '../lib/types';

type ApprovalTab = 'pending' | 'history';
type ReconcileOutcome = 'sent' | 'not_sent';

function ApprovalSkeleton() {
  return (
    <div className="approvals-list" aria-label="Загружаем согласования">
      {[0, 1].map((key) => (
        <div className="approval-card card approval-card--skeleton" key={key}>
          <Skeleton width={210} height={24} radius={8} />
          <Skeleton width="64%" height={24} style={{ marginTop: 20 }} />
          <Skeleton width="92%" height={13} style={{ marginTop: 12 }} />
          <div className="approval-skeleton__box">
            <Skeleton width="28%" height={12} />
            <Skeleton width="54%" height={18} style={{ marginTop: 14 }} />
            <Skeleton width="100%" height={12} style={{ marginTop: 20 }} />
            <Skeleton width="100%" height={12} style={{ marginTop: 8 }} />
            <Skeleton width="72%" height={12} style={{ marginTop: 8 }} />
          </div>
          <div className="approval-card__actions-buttons approval-card__actions-buttons--skeleton">
            <Skeleton width={122} height={40} radius={11} />
            <Skeleton width={148} height={40} radius={11} />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function ApprovalsPage() {
  const { user } = useAuth();
  const { workspaceId, currentWorkspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const tz = safeTimeZone(user?.timezone);
  const [tab, setTab] = useState<ApprovalTab>('pending');
  const [composeOpen, setComposeOpen] = useState(false);
  const [approveTarget, setApproveTarget] = useState<ActionRequest | null>(null);
  const [approveError, setApproveError] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<ActionRequest | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectError, setRejectError] = useState<string | null>(null);
  const [reconcileTarget, setReconcileTarget] = useState<{
    action: ActionRequest;
    outcome: ReconcileOutcome;
  } | null>(null);
  const [reconcileError, setReconcileError] = useState<string | null>(null);

  useEffect(() => {
    setTab('pending');
    setComposeOpen(false);
    setApproveTarget(null);
    setRejectTarget(null);
    setReconcileTarget(null);
  }, [workspaceId]);

  const actionsQuery = useQuery({
    queryKey: ['actions', workspaceId, tab],
    queryFn: () =>
      api.get<ActionsResponse>('/agent/actions', { workspace_id: workspaceId, state: tab }),
    enabled: Boolean(workspaceId),
    staleTime: 15_000,
  });

  const integrationsQuery = useQuery({
    queryKey: ['integrations', workspaceId],
    queryFn: () => api.get<{ items: Integration[] }>('/integrations', { workspace_id: workspaceId }),
    enabled: Boolean(workspaceId),
    staleTime: 60_000,
  });

  const accountsById = useMemo(() => {
    const map = new Map<string, Integration>();
    for (const account of integrationsQuery.data?.items ?? []) map.set(account.id, account);
    return map;
  }, [integrationsQuery.data]);

  const invalidateActions = () => {
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ['actions', workspaceId] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard', workspaceId] }),
    ]);
  };

  const approveMutation = useMutation({
    mutationFn: (action: ActionRequest) =>
      api.post<{ action: ActionRequest }>(`/agent/actions/${action.id}/approve`),
    onSuccess: (response) => {
      const result = response.action;
      const email = result.tool_id === 'email.send';
      setApproveTarget(null);
      setApproveError(null);
      invalidateActions();
      if (result.approval_state === 'succeeded') {
        toast.success(email ? 'Письмо отправлено' : 'Действие выполнено');
      } else if (result.approval_state === 'failed') {
        toast.error(
          email ? 'Письмо не отправлено' : 'Действие не выполнено',
          'Проверьте подключение источника и журнал действий.',
        );
      } else if (result.approval_state === 'unknown' || result.approval_state === 'executing') {
        toast.info(
          'Статус отправки неизвестен',
          'Проверьте папку «Отправленные» и подтвердите результат в карточке действия.',
        );
      } else if (result.approval_state === 'awaiting_approval') {
        toast.info('Заявка всё ещё ожидает подтверждения');
      } else {
        toast.info('Статус действия обновлён');
      }
    },
    onError: (error) => {
      setApproveError(getErrorMessage(error));
      invalidateActions();
    },
  });

  const rejectMutation = useMutation({
    mutationFn: ({ action, reason }: { action: ActionRequest; reason: string }) =>
      api.post<{ action: ActionRequest }>(`/agent/actions/${action.id}/reject`, {
        reason: reason || undefined,
      }),
    onSuccess: () => {
      setRejectTarget(null);
      setRejectReason('');
      setRejectError(null);
      invalidateActions();
      toast.success('Действие отклонено', 'Письмо не будет отправлено.');
    },
    onError: (error) => setRejectError(getErrorMessage(error)),
  });

  const reconcileMutation = useMutation({
    mutationFn: ({ action, outcome }: { action: ActionRequest; outcome: ReconcileOutcome }) =>
      api.post<{ action: ActionRequest }>(`/agent/actions/${action.id}/reconcile`, { outcome }),
    onSuccess: (_response, variables) => {
      setReconcileTarget(null);
      setReconcileError(null);
      invalidateActions();
      toast.success(
        variables.outcome === 'sent'
          ? 'Результат зафиксирован: письмо отправлено'
          : 'Результат зафиксирован: письмо не отправлено',
      );
    },
    onError: (error) => setReconcileError(getErrorMessage(error)),
  });

  if (!workspaceId) return <NoWorkspaceState title="Согласования" />;

  const items = actionsQuery.data?.items ?? [];
  const pendingCount = actionsQuery.data?.pending_count ?? 0;
  const approveEmailArgs = approveTarget ? emailArgsFromCanonical(approveTarget.canonical_args) : null;
  const approveAccountName = approveEmailArgs
    ? accountsById.get(approveEmailArgs.account_id)?.display_name
    : undefined;
  const rejectBusy = rejectMutation.isPending;
  const reconcileBusy = reconcileMutation.isPending;
  const approveBusy = approveMutation.isPending;

  return (
    <div className="page approvals-page">
      <PageHeader
        eyebrow={`${currentWorkspace?.name ?? 'Пространство'} · контроль`}
        title="Согласования"
        description="Действия, которые SYNODA выполнит только с вашего явного разрешения. Точные параметры — всегда перед глазами."
        actions={
          <Button
            variant="primary"
            leftIcon={<Plus size={17} aria-hidden="true" />}
            onClick={() => setComposeOpen(true)}
          >
            Подготовить письмо
          </Button>
        }
      />

      <div className="approvals-note">
        <ShieldCheck size={18} aria-hidden="true" />
        <p>
          <strong>R2 — действие с внешним эффектом.</strong> Отправка письма или изменение внешней системы
          выполняются один раз и только после подтверждения конкретных параметров. При неопределённом
          результате SYNODA не повторяет отправку вслепую.
        </p>
      </div>

      <div className="approvals-toolbar">
        <Tabs<ApprovalTab>
          ariaLabel="Разделы согласований"
          value={tab}
          onChange={(next) => setTab(next)}
          options={[
            { value: 'pending', label: 'Ожидают', count: pendingCount },
            { value: 'history', label: 'История' },
          ]}
        />
        {!actionsQuery.isPending && !actionsQuery.isError && tab === 'pending' && (
          <span className="approvals-toolbar__hint">Обновляется по мере решений · в реальном времени</span>
        )}
      </div>

      {actionsQuery.isPending && <ApprovalSkeleton />}

      {actionsQuery.isError && (
        <div className="card">
          <ErrorState
            title="Не удалось загрузить согласования"
            message={getErrorMessage(actionsQuery.error)}
            onRetry={() => void actionsQuery.refetch()}
          />
        </div>
      )}

      {!actionsQuery.isPending && !actionsQuery.isError && items.length === 0 && (
        <div className="card">
          {tab === 'pending' ? (
            <EmptyState
              icon={ShieldCheck}
              title="Нет действий, ожидающих подтверждения"
              description="Когда ассистент предложит отправить письмо или выполнить другое действие с внешним эффектом, заявка появится здесь. Можно подготовить письмо вручную."
              action={
                <Button
                  variant="primary"
                  leftIcon={<Plus size={17} aria-hidden="true" />}
                  onClick={() => setComposeOpen(true)}
                >
                  Подготовить письмо
                </Button>
              }
            />
          ) : (
            <EmptyState
              icon={History}
              title="История пока пуста"
              description="Здесь появятся подтверждённые, отклонённые и завершённые действия — с итоговым статусом и временем решения."
            />
          )}
        </div>
      )}

      {!actionsQuery.isPending && !actionsQuery.isError && items.length > 0 && (
        <div className={cn('approvals-list', actionsQuery.isFetching && 'is-refreshing')}>
          {items.map((action) => {
            const emailArgs = emailArgsFromCanonical(action.canonical_args);
            const accountName = emailArgs ? accountsById.get(emailArgs.account_id)?.display_name : undefined;
            return (
              <ApprovalCard
                key={action.id}
                action={action}
                timeZone={tz}
                accountName={accountName}
                onApprove={() => {
                  setApproveError(null);
                  setApproveTarget(action);
                }}
                onReject={() => {
                  setRejectReason('');
                  setRejectError(null);
                  setRejectTarget(action);
                }}
                onReconcile={(outcome) => {
                  setReconcileError(null);
                  setReconcileTarget({ action, outcome });
                }}
              />
            );
          })}
        </div>
      )}

      <ComposeEmailModal
        open={composeOpen}
        workspaceId={workspaceId}
        onClose={() => setComposeOpen(false)}
        onCreated={() => {
          setComposeOpen(false);
          setTab('pending');
        }}
      />

      <ConfirmDialog
        open={Boolean(approveTarget)}
        title={approveEmailArgs ? 'Подтвердить отправку письма?' : 'Подтвердить действие?'}
        description={
          approveEmailArgs
            ? 'Проверьте адресатов и текст. После подтверждения SYNODA отправит письмо по-настоящему — отменить отправку будет нельзя.'
            : 'Проверьте точные параметры действия. После подтверждения SYNODA выполнит его по-настоящему.'
        }
        size="lg"
        confirmLabel={approveEmailArgs ? 'Отправить письмо' : 'Подтвердить действие'}
        loading={approveBusy}
        onClose={() => {
          if (approveBusy) return;
          setApproveTarget(null);
          setApproveError(null);
        }}
        onConfirm={() => {
          if (approveTarget) approveMutation.mutate(approveTarget);
        }}
      >
        {approveTarget && (
          <div className="confirm-stack">
            {approveEmailArgs ? (
              <EmailDraftPreview args={approveEmailArgs} accountName={approveAccountName} />
            ) : (
              <div className="approval-raw">
                <pre className="approval-args">{JSON.stringify(approveTarget.canonical_args, null, 2)}</pre>
              </div>
            )}
            <div className="confirm-warning">
              <ShieldCheck size={16} aria-hidden="true" />
              <span>
                {approveEmailArgs
                  ? 'Это реальная отправка от имени выбранного аккаунта. Убедитесь, что получатели и текст верны.'
                  : `Цель: ${approveTarget.target || '—'}. Действие будет выполнено один раз.`}
              </span>
            </div>
            <FormError message={approveError} />
          </div>
        )}
      </ConfirmDialog>

      <Modal
        open={Boolean(rejectTarget)}
        onClose={() => {
          if (rejectBusy) return;
          setRejectTarget(null);
          setRejectError(null);
        }}
        title="Отклонить действие?"
        description="Письмо не будет отправлено. Заявка останется в истории как отклонённая."
        size="md"
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                setRejectTarget(null);
                setRejectError(null);
              }}
              disabled={rejectBusy}
            >
              Отмена
            </Button>
            <Button
              variant="danger"
              loading={rejectBusy}
              leftIcon={<X size={16} aria-hidden="true" />}
              onClick={() => {
                if (rejectTarget) {
                  rejectMutation.mutate({ action: rejectTarget, reason: rejectReason.trim() });
                }
              }}
            >
              Отклонить действие
            </Button>
          </>
        }
      >
        <div className="form-stack">
          {rejectTarget && (
            <div className="reject-target">
              <span className="reject-target__label">Заявка</span>
              <strong>{rejectTarget.title}</strong>
              {rejectTarget.summary && <span className="reject-target__summary">{rejectTarget.summary}</span>}
            </div>
          )}
          <Field label="Причина отказа" optional hint="Необязательно. Причина сохранится в журнале действий.">
            <textarea
              className={cn('input', 'textarea')}
              rows={3}
              value={rejectReason}
              onChange={(event) => setRejectReason(event.target.value)}
              placeholder="Например: не тот адресат или тон письма"
              maxLength={1000}
              data-autofocus
            />
          </Field>
          <FormError message={rejectError} />
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(reconcileTarget)}
        title={
          reconcileTarget?.outcome === 'sent'
            ? 'Подтвердить, что письмо отправлено?'
            : 'Подтвердить, что письмо не отправлено?'
        }
        description={
          reconcileTarget?.outcome === 'sent'
            ? 'Убедитесь, что письмо действительно есть в папке «Отправленные». Заявка будет переведена в статус «Выполнено»; повторная отправка не выполняется.'
            : 'Заявка будет переведена в статус «Не выполнено». SYNODA не будет отправлять это письмо повторно; при необходимости создайте новый черновик.'
        }
        confirmLabel={
          reconcileTarget?.outcome === 'sent' ? 'Да, письмо отправлено' : 'Да, письмо не отправлено'
        }
        loading={reconcileBusy}
        onClose={() => {
          if (reconcileBusy) return;
          setReconcileTarget(null);
          setReconcileError(null);
        }}
        onConfirm={() => {
          if (reconcileTarget) {
            reconcileMutation.mutate({
              action: reconcileTarget.action,
              outcome: reconcileTarget.outcome,
            });
          }
        }}
      >
        <div className="confirm-stack">
          {reconcileTarget && (
            <div className="reconcile-confirm">
              <span className="reconcile-confirm__label">
                {reconcileTarget.outcome === 'sent' ? 'Фактический результат' : 'Фактический результат'}
              </span>
              <div className="reconcile-confirm__result">
                {reconcileTarget.outcome === 'sent' ? (
                  <Check size={17} aria-hidden="true" />
                ) : (
                  <X size={17} aria-hidden="true" />
                )}
                <span>
                  {reconcileTarget.outcome === 'sent' ? 'Письмо отправлено' : 'Письмо не отправлено'}
                </span>
              </div>
              <div className="reconcile-confirm__action">
                {reconcileTarget.action.title} ·{' '}
                {formatShortDateTime(reconcileTarget.action.created_at, tz, true)}
              </div>
            </div>
          )}
          <FormError message={reconcileError} />
        </div>
      </ConfirmDialog>
    </div>
  );
}
