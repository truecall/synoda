import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  KeyRound,
  Link2,
  Pause,
  Play,
  Plus,
  Plug,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useAuth } from '../app/AuthProvider';
import { useWorkspace } from '../app/WorkspaceProvider';
import { NoWorkspaceState } from '../features/workspaces/NoWorkspaceState';
import { ConnectIntegrationModal } from '../features/integrations/ConnectIntegrationModal';
import { ReauthorizeModal } from '../features/integrations/ReauthorizeModal';
import {
  WebhookSecretModal,
  type WebhookSecretData,
} from '../features/integrations/WebhookSecretModal';
import {
  Button,
  EmptyState,
  ErrorState,
  FormError,
  PageHeader,
  Skeleton,
  cn,
} from '../components/ui';
import { ConfirmDialog } from '../components/Modal';
import { IntegrationStatusBadge } from '../components/Badges';
import { SourceIcon } from '../components/SourceIcon';
import { useToast } from '../components/ToastProvider';
import { api, getErrorMessage } from '../lib/api';
import {
  formatRelative,
  formatShortDateTime,
  safeTimeZone,
} from '../lib/dates';
import {
  INTEGRATION_STATUS_HELP,
  connectorLabel,
} from '../lib/labels';
import type { ConnectorInfo, Integration } from '../lib/types';

function IntegrationsSkeleton() {
  return (
    <div className="integrations-grid" aria-label="Загружаем интеграции">
      {[0, 1, 2].map((key) => (
        <div className="integration-card card integration-card--skeleton" key={key}>
          <div className="integration-card__head">
            <Skeleton width={50} height={50} radius={14} />
            <div className="integration-card__head-copy">
              <Skeleton width="64%" height={20} />
              <Skeleton width="38%" height={12} style={{ marginTop: 9 }} />
            </div>
          </div>
          <Skeleton width="92%" height={13} style={{ marginTop: 20 }} />
          <Skeleton width="72%" height={13} style={{ marginTop: 7 }} />
          <div className="integration-skeleton__facts">
            <Skeleton width="100%" height={48} radius={10} />
            <Skeleton width="100%" height={48} radius={10} />
            <Skeleton width="100%" height={48} radius={10} />
          </div>
          <Skeleton width="58%" height={36} radius={11} style={{ marginTop: 22 }} />
        </div>
      ))}
    </div>
  );
}

function IntegrationCard({
  integration,
  connector,
  timeZone,
  syncing,
  pausing,
  busy,
  onSync,
  onPause,
  onReauthorize,
  onRotate,
  onDelete,
}: {
  integration: Integration;
  connector: ConnectorInfo | undefined;
  timeZone: string;
  syncing: boolean;
  pausing: boolean;
  busy: boolean;
  onSync: () => void;
  onPause: () => void;
  onReauthorize: () => void;
  onRotate: () => void;
  onDelete: () => void;
}) {
  const status = integration.status;
  const connectorName = connector?.label || connectorLabel(integration.connector_type);
  const statusHelp = INTEGRATION_STATUS_HELP[status] ?? '';
  const canSync =
    integration.connector_type !== 'webhook' && (status === 'active' || status === 'degraded');
  const canPause = status === 'active' || status === 'degraded' || status === 'paused';
  const canReauthorize = (status === 'auth_required' || status === 'degraded') && Boolean(connector);
  const canRotate = integration.connector_type === 'webhook' && status !== 'disabled';
  const hasError = Boolean(integration.last_error_message || integration.last_error_code);

  return (
    <article className={cn('integration-card card', `integration-card--${status}`)} aria-label={integration.display_name}>
      <div className="integration-card__head">
        <SourceIcon type={integration.connector_type} size="lg" />
        <div className="integration-card__head-copy">
          <h2 className="integration-card__name">{integration.display_name}</h2>
          <div className="integration-card__type">{connectorName}</div>
        </div>
        <IntegrationStatusBadge status={status} />
      </div>

      <p className="integration-card__status-help">{statusHelp}</p>

      {hasError && (
        <div className="integration-error" role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <div className="integration-error__copy">
            {integration.last_error_message && (
              <div className="integration-error__message">{integration.last_error_message}</div>
            )}
            {integration.last_error_code && (
              <code className="integration-error__code">{integration.last_error_code}</code>
            )}
          </div>
        </div>
      )}

      <dl className="integration-facts">
        <div className="integration-fact">
          <dt>Последний успех</dt>
          <dd title={integration.last_success_at ?? undefined}>
            {integration.last_success_at
              ? formatRelative(integration.last_success_at, timeZone)
              : 'Ещё не было'}
          </dd>
        </div>
        <div className="integration-fact">
          <dt>Последняя попытка</dt>
          <dd title={integration.last_attempt_at ?? undefined}>
            {integration.last_attempt_at
              ? formatRelative(integration.last_attempt_at, timeZone)
              : 'Ещё не было'}
          </dd>
        </div>
        <div className="integration-fact">
          <dt>Следующая попытка</dt>
          <dd>
            {integration.next_retry_at
              ? formatShortDateTime(integration.next_retry_at, timeZone, true)
              : 'Не запланирована'}
          </dd>
        </div>
        <div className={cn('integration-fact', integration.failure_count > 0 && 'integration-fact--warning')}>
          <dt>Ошибок подряд</dt>
          <dd>{integration.failure_count}</dd>
        </div>
      </dl>

      {integration.webhook_url && (
        <div className="integration-webhook">
          <Link2 size={14} aria-hidden="true" />
          <div>
            <div className="integration-webhook__label">URL webhook</div>
            <code>{integration.webhook_url}</code>
          </div>
        </div>
      )}

      <div className="integration-scopes">
        <span className="integration-scopes__label">Права</span>
        {integration.scopes.length > 0 ? (
          <div className="scope-chips">
            {integration.scopes.map((scope) => (
              <code className="scope-chip" key={scope}>
                {scope}
              </code>
            ))}
          </div>
        ) : (
          <span className="integration-scopes__empty">не указаны</span>
        )}
      </div>

      <div className="integration-card__actions">
        {canSync && (
          <Button
            variant="secondary"
            size="sm"
            loading={syncing}
            disabled={busy && !syncing}
            onClick={onSync}
            leftIcon={<RefreshCw size={15} aria-hidden="true" />}
          >
            Синхронизировать
          </Button>
        )}
        {canPause && (
          <Button
            variant="secondary"
            size="sm"
            loading={pausing}
            disabled={busy && !pausing}
            onClick={onPause}
            leftIcon={
              status === 'paused' ? (
                <Play size={15} aria-hidden="true" />
              ) : (
                <Pause size={15} aria-hidden="true" />
              )
            }
          >
            {status === 'paused' ? 'Возобновить' : 'Пауза'}
          </Button>
        )}
        {canReauthorize && (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={onReauthorize}
            leftIcon={<KeyRound size={15} aria-hidden="true" />}
          >
            Обновить доступ
          </Button>
        )}
        {canRotate && (
          <Button
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={onRotate}
            leftIcon={<KeyRound size={15} aria-hidden="true" />}
          >
            Ротировать секрет
          </Button>
        )}
        <button
          type="button"
          className="icon-btn icon-btn--sm integration-card__delete"
          onClick={onDelete}
          disabled={busy}
          aria-label={`Удалить интеграцию «${integration.display_name}»`}
          title="Удалить интеграцию"
        >
          <Trash2 size={16} aria-hidden="true" />
        </button>
      </div>
    </article>
  );
}

export default function IntegrationsPage() {
  const { user } = useAuth();
  const { workspaceId, currentWorkspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const tz = safeTimeZone(user?.timezone);
  const [connectOpen, setConnectOpen] = useState(false);
  const [secretData, setSecretData] = useState<WebhookSecretData | null>(null);
  const [reauthTarget, setReauthTarget] = useState<Integration | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Integration | null>(null);
  const [deleteLocalData, setDeleteLocalData] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [rotateTarget, setRotateTarget] = useState<Integration | null>(null);
  const [rotateError, setRotateError] = useState<string | null>(null);

  useEffect(() => {
    setConnectOpen(false);
    setSecretData(null);
    setReauthTarget(null);
    setDeleteTarget(null);
    setRotateTarget(null);
  }, [workspaceId]);

  const connectorsQuery = useQuery({
    queryKey: ['connectors'],
    queryFn: () => api.get<{ items: ConnectorInfo[] }>('/integrations/connectors'),
    staleTime: 5 * 60_000,
  });
  const connectorsByType = useMemo(() => {
    const map = new Map<string, ConnectorInfo>();
    for (const connector of connectorsQuery.data?.items ?? []) map.set(connector.type, connector);
    return map;
  }, [connectorsQuery.data]);

  const integrationsQuery = useQuery({
    queryKey: ['integrations', workspaceId],
    queryFn: () => api.get<{ items: Integration[] }>('/integrations', { workspace_id: workspaceId }),
    enabled: Boolean(workspaceId),
  });
  const integrations = integrationsQuery.data?.items ?? [];

  const invalidateAfterChange = () => {
    void Promise.all([
      queryClient.invalidateQueries({ queryKey: ['integrations', workspaceId] }),
      queryClient.invalidateQueries({ queryKey: ['dashboard', workspaceId] }),
      queryClient.invalidateQueries({ queryKey: ['events'] }),
      queryClient.invalidateQueries({ queryKey: ['tasks'] }),
      queryClient.invalidateQueries({ queryKey: ['calendar'] }),
      queryClient.invalidateQueries({ queryKey: ['actions', workspaceId] }),
      queryClient.invalidateQueries({ queryKey: ['notifications', workspaceId] }),
      queryClient.invalidateQueries({ queryKey: ['search', workspaceId] }),
      queryClient.invalidateQueries({ queryKey: ['models'] }),
      queryClient.invalidateQueries({ queryKey: ['me'] }),
    ]);
  };

  const syncMutation = useMutation({
    mutationFn: (integration: Integration) =>
      api.post<{ accepted: boolean; integration: Integration }>(`/integrations/${integration.id}/sync`),
    onSuccess: (_response, integration) => {
      invalidateAfterChange();
      toast.success('Синхронизация запущена', `«${integration.display_name}» обновит данные в фоне.`);
    },
    onError: (error) => toast.error('Не удалось запустить синхронизацию', getErrorMessage(error)),
  });

  const pauseMutation = useMutation({
    mutationFn: ({
      integration,
      status,
    }: {
      integration: Integration;
      status: 'active' | 'paused';
    }) => api.patch<{ integration: Integration }>(`/integrations/${integration.id}`, { status }),
    onSuccess: (_response, variables) => {
      invalidateAfterChange();
      toast.success(
        variables.status === 'paused' ? 'Интеграция поставлена на паузу' : 'Интеграция возобновлена',
      );
    },
    onError: (error) => toast.error('Не удалось изменить статус интеграции', getErrorMessage(error)),
  });

  const rotateMutation = useMutation({
    mutationFn: (integration: Integration) =>
      api.post<{ webhook_secret: string; integration: Integration }>(
        `/integrations/${integration.id}/rotate-webhook-secret`,
      ),
    onSuccess: (response, integration) => {
      setRotateTarget(null);
      setRotateError(null);
      invalidateAfterChange();
      setSecretData({
        title: 'Новый секрет webhook',
        url: response.integration.webhook_url ?? integration.webhook_url ?? null,
        secret: response.webhook_secret,
      });
    },
    onError: (error) => setRotateError(getErrorMessage(error)),
  });

  const deleteMutation = useMutation({
    mutationFn: (integration: Integration) =>
      api.delete<{ ok: boolean }>(`/integrations/${integration.id}`, {
        delete_local_data: deleteLocalData,
      }),
    onSuccess: (_response, integration) => {
      invalidateAfterChange();
      toast.success(
        'Интеграция удалена',
        deleteLocalData
          ? `Локальные копии данных «${integration.display_name}» удалены.`
          : 'Локальные копии данных сохранены в пространстве.',
      );
      setDeleteTarget(null);
      setDeleteError(null);
    },
    onError: (error) => setDeleteError(getErrorMessage(error)),
  });

  if (!workspaceId) return <NoWorkspaceState title="Интеграции" />;

  const busyId = syncMutation.isPending
    ? syncMutation.variables?.id
    : pauseMutation.isPending
      ? pauseMutation.variables?.integration.id
      : rotateMutation.isPending
        ? rotateMutation.variables?.id
        : null;

  return (
    <div className="page integrations-page">
      <PageHeader
        eyebrow={`${currentWorkspace?.name ?? 'Пространство'} · источники`}
        title="Интеграции"
        description="Почта, календарь, задачи и внешние события — в одном контуре. SYNODA хранит доступы на сервере и никогда не показывает сохранённые секреты."
        actions={
          <Button
            variant="primary"
            leftIcon={<Plus size={17} aria-hidden="true" />}
            onClick={() => setConnectOpen(true)}
          >
            Подключить
          </Button>
        }
      />

      {connectorsQuery.isError && (
        <div className="integrations-connectors-warning">
          <FormError
            message={`Не удалось загрузить описание коннекторов. ${getErrorMessage(connectorsQuery.error)} Названия и действия могут быть неполными.`}
          />
          <Button variant="secondary" size="sm" onClick={() => void connectorsQuery.refetch()}>
            Повторить
          </Button>
        </div>
      )}

      {integrationsQuery.isPending && <IntegrationsSkeleton />}

      {integrationsQuery.isError && (
        <div className="card">
          <ErrorState
            title="Не удалось загрузить интеграции"
            message={getErrorMessage(integrationsQuery.error)}
            onRetry={() => void integrationsQuery.refetch()}
          />
        </div>
      )}

      {!integrationsQuery.isPending && !integrationsQuery.isError && integrations.length === 0 && (
        <div className="card">
          <EmptyState
            icon={Plug}
            title="Подключите первый источник"
            description="Начните с демо-источника, чтобы наполнить пространство примерами, или подключите почту IMAP, календарь ICS, Bitrix24 либо webhook для внешних событий."
            action={
              <Button
                variant="primary"
                leftIcon={<Plus size={17} aria-hidden="true" />}
                onClick={() => setConnectOpen(true)}
              >
                Подключить источник
              </Button>
            }
          />
        </div>
      )}

      {!integrationsQuery.isPending && !integrationsQuery.isError && integrations.length > 0 && (
        <div className={cn('integrations-grid', integrationsQuery.isFetching && 'is-refreshing')}>
          {integrations.map((integration) => {
            const isSyncing =
              syncMutation.isPending && syncMutation.variables?.id === integration.id;
            const isPausing =
              pauseMutation.isPending && pauseMutation.variables?.integration.id === integration.id;
            return (
              <IntegrationCard
                key={integration.id}
                integration={integration}
                connector={connectorsByType.get(integration.connector_type)}
                timeZone={tz}
                syncing={isSyncing}
                pausing={isPausing}
                busy={busyId === integration.id || deleteMutation.isPending}
                onSync={() => syncMutation.mutate(integration)}
                onPause={() =>
                  pauseMutation.mutate({
                    integration,
                    status: integration.status === 'paused' ? 'active' : 'paused',
                  })
                }
                onReauthorize={() => setReauthTarget(integration)}
                onRotate={() => {
                  setRotateError(null);
                  setRotateTarget(integration);
                }}
                onDelete={() => {
                  setDeleteLocalData(false);
                  setDeleteError(null);
                  setDeleteTarget(integration);
                }}
              />
            );
          })}
        </div>
      )}

      <p className="integrations-footnote">
        <ShieldCheck size={15} aria-hidden="true" />
        Пароли, токены и секреты хранятся в зашифрованном виде на сервере и не возвращаются API после сохранения.
        Webhook-секрет показывается один раз при создании или ротации.
      </p>

      <ConnectIntegrationModal
        open={connectOpen}
        workspaceId={workspaceId}
        onClose={() => setConnectOpen(false)}
        onConnected={({ integration, webhookSecret }) => {
          setConnectOpen(false);
          invalidateAfterChange();
          if (webhookSecret) {
            setSecretData({
              title: 'Webhook подключён',
              url: integration.webhook_url ?? null,
              secret: webhookSecret,
            });
          } else {
            toast.success('Интеграция подключена', `«${integration.display_name}» готова к работе.`);
          }
        }}
      />

      <ReauthorizeModal
        open={Boolean(reauthTarget)}
        integration={reauthTarget}
        connector={reauthTarget ? (connectorsByType.get(reauthTarget.connector_type) ?? null) : null}
        onClose={() => setReauthTarget(null)}
      />

      <WebhookSecretModal data={secretData} onClose={() => setSecretData(null)} />

      <ConfirmDialog
        open={Boolean(rotateTarget)}
        title="Ротировать секрет webhook?"
        description={
          rotateTarget
            ? `Для «${rotateTarget.display_name}» будет выпущен новый секрет. Старый перестанет работать сразу — отправляющая сторона должна начать использовать новый секрет.`
            : undefined
        }
        confirmLabel="Ротировать секрет"
        loading={rotateMutation.isPending}
        onClose={() => {
          if (rotateMutation.isPending) return;
          setRotateTarget(null);
          setRotateError(null);
        }}
        onConfirm={() => {
          if (rotateTarget) rotateMutation.mutate(rotateTarget);
        }}
      >
        <div className="confirm-stack">
          <p className="confirm-note">
            Новый секрет будет показан один раз сразу после ротации. URL webhook останется прежним.
          </p>
          <FormError message={rotateError} />
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Удалить интеграцию?"
        description={
          deleteTarget
            ? `«${deleteTarget.display_name}» будет отключена и удалена из пространства. Это действие нельзя отменить.`
            : undefined
        }
        confirmLabel="Удалить интеграцию"
        tone="danger"
        loading={deleteMutation.isPending}
        onClose={() => {
          if (deleteMutation.isPending) return;
          setDeleteTarget(null);
          setDeleteError(null);
        }}
        onConfirm={() => {
          if (deleteTarget) deleteMutation.mutate(deleteTarget);
        }}
      >
        <div className="confirm-stack">
          <label className="check-line">
            <input
              type="checkbox"
              checked={deleteLocalData}
              onChange={(event) => setDeleteLocalData(event.target.checked)}
              disabled={deleteMutation.isPending}
            />
            <span>
              <strong>Удалить локальные копии данных</strong>
              <span>
                События, задачи, встречи и другие данные этого источника будут удалены из SYNODA. Если оставить
                флажок снятым, история останется в пространстве.
              </span>
            </span>
          </label>
          <p className="confirm-note">
            {deleteLocalData
              ? 'Будут удалены и настройки интеграции, и локальные копии её данных.'
              : 'Настройки интеграции будут удалены, локальные копии данных сохранятся.'}
          </p>
          <FormError message={deleteError} />
        </div>
      </ConfirmDialog>
    </div>
  );
}
