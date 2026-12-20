import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ArrowLeft, Plug } from 'lucide-react';
import { Modal } from '../../components/Modal';
import { Button, EmptyState, ErrorState, Field, FormError, Skeleton } from '../../components/ui';
import { SourceIcon, sourceIconFor } from '../../components/SourceIcon';
import { api, getErrorMessage } from '../../lib/api';
import {
  buildConnectorPayload,
  initialConnectorValues,
} from '../../lib/integrations';
import { connectorLabel } from '../../lib/labels';
import type { ConnectorInfo, Integration } from '../../lib/types';
import { ConnectorFields } from './ConnectorFields';

export interface IntegrationCreatedPayload {
  integration: Integration;
  webhookSecret: string | null;
}

function ConnectorSkeleton() {
  return (
    <div className="connector-grid" aria-label="Загружаем коннекторы">
      {[0, 1, 2, 3].map((key) => (
        <div className="connector-card connector-card--skeleton" key={key}>
          <Skeleton width={42} height={42} radius={12} />
          <Skeleton width="58%" height={17} style={{ marginTop: 16 }} />
          <Skeleton width="96%" height={12} style={{ marginTop: 12 }} />
          <Skeleton width="70%" height={12} style={{ marginTop: 7 }} />
        </div>
      ))}
    </div>
  );
}

/**
 * Two-step connect flow: choose a connector, then fill its dynamic fields.
 * Secrets are split into `credentials`; everything else goes to `config`.
 */
export function ConnectIntegrationModal({
  open,
  workspaceId,
  onClose,
  onConnected,
}: {
  open: boolean;
  workspaceId: string;
  onClose: () => void;
  onConnected: (payload: IntegrationCreatedPayload) => void;
}) {
  const [selectedType, setSelectedType] = useState<string | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [displayName, setDisplayName] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [generalError, setGeneralError] = useState<string | null>(null);
  const formId = 'connect-integration-form';

  const connectorsQuery = useQuery({
    queryKey: ['connectors'],
    queryFn: () => api.get<{ items: ConnectorInfo[] }>('/integrations/connectors'),
    enabled: open,
    staleTime: 5 * 60_000,
  });
  const connectors = connectorsQuery.data?.items ?? [];
  const selectedConnector = useMemo(
    () => connectors.find((connector) => connector.type === selectedType) ?? null,
    [connectors, selectedType],
  );

  useEffect(() => {
    if (!open) return;
    setSelectedType(null);
    setValues({});
    setDisplayName('');
    setFieldErrors({});
    setGeneralError(null);
  }, [open]);

  const createMutation = useMutation({
    mutationFn: (connector: ConnectorInfo) => {
      const built = buildConnectorPayload(connector.fields, values);
      return api.post<{ integration: Integration; webhook_secret?: string | null }>('/integrations', {
        workspace_id: workspaceId,
        connector_type: connector.type,
        display_name: displayName.trim() || undefined,
        config: built.config,
        credentials: built.credentials,
      });
    },
    onSuccess: (response) => {
      onConnected({
        integration: response.integration,
        webhookSecret: response.webhook_secret ?? null,
      });
    },
  });

  const chooseConnector = (connector: ConnectorInfo) => {
    setSelectedType(connector.type);
    setValues(initialConnectorValues(connector.fields, null));
    setDisplayName('');
    setFieldErrors({});
    setGeneralError(null);
    createMutation.reset();
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!selectedConnector) return;
    const built = buildConnectorPayload(selectedConnector.fields, values);
    setFieldErrors(built.errors);
    if (Object.keys(built.errors).length > 0) {
      setGeneralError('Проверьте отмеченные поля — без обязательных параметров подключение не проверить.');
      return;
    }
    setGeneralError(null);
    createMutation.mutate(selectedConnector);
  };

  const pending = createMutation.isPending;

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!pending) onClose();
      }}
      title="Подключить интеграцию"
      description="Выберите источник. SYNODA проверит доступы перед сохранением — пароли и ключи не показываются после подключения."
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            Отмена
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            loading={pending}
            disabled={!selectedConnector || connectorsQuery.isPending}
          >
            {selectedConnector ? 'Подключить' : 'Выберите источник'}
          </Button>
        </>
      }
    >
      {connectorsQuery.isPending && <ConnectorSkeleton />}

      {connectorsQuery.isError && (
        <ErrorState
          compact
          title="Не удалось загрузить список коннекторов"
          message={getErrorMessage(connectorsQuery.error)}
          onRetry={() => void connectorsQuery.refetch()}
        />
      )}

      {!connectorsQuery.isPending && !connectorsQuery.isError && connectors.length === 0 && (
        <EmptyState
          compact
          icon={Plug}
          title="Нет доступных коннекторов"
          description="Сервер не вернул ни одного типа подключения. Попробуйте обновить список позже."
        />
      )}

      {!connectorsQuery.isPending && !connectorsQuery.isError && connectors.length > 0 && !selectedConnector && (
        <div className="connector-chooser">
          <div className="connector-grid" role="group" aria-label="Тип интеграции">
            {connectors.map((connector) => {
              const Icon = sourceIconFor(connector.type);
              return (
                <button
                  key={connector.type}
                  type="button"
                  className="connector-card"
                  onClick={() => chooseConnector(connector)}
                  aria-label={`Подключить: ${connector.label || connectorLabel(connector.type)}`}
                  data-autofocus={connectors[0]?.type === connector.type ? true : undefined}
                >
                  <span className="connector-card__top">
                    <SourceIcon type={connector.type} size="lg" />
                    <Icon size={18} className="connector-card__arrow" aria-hidden="true" />
                  </span>
                  <span className="connector-card__label">
                    {connector.label || connectorLabel(connector.type)}
                  </span>
                  <span className="connector-card__description">{connector.description}</span>
                  <span className="connector-card__meta">
                    {connector.supports_poll && <span>Опрос</span>}
                    {connector.supports_webhook && <span>Webhook</span>}
                    {connector.read_only && <span>Только чтение</span>}
                    {connector.requires_credentials && <span>Нужны доступы</span>}
                  </span>
                  {connector.scopes.length > 0 && (
                    <span className="connector-card__scopes">{connector.scopes.join(' · ')}</span>
                  )}
                </button>
              );
            })}
          </div>
          <p className="connector-chooser__hint">
            Не уверены, что выбрать? Начните с демо-источника — он наполнит пространство примерами событий и
            поможет освоиться.
          </p>
        </div>
      )}

      {selectedConnector && (
        <div className="connector-selected">
          <div className="connector-selected__head">
            <SourceIcon type={selectedConnector.type} size="lg" />
            <div className="connector-selected__copy">
              <h3 className="connector-selected__label">
                {selectedConnector.label || connectorLabel(selectedConnector.type)}
              </h3>
              <p className="connector-selected__description">{selectedConnector.description}</p>
            </div>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              leftIcon={<ArrowLeft size={15} aria-hidden="true" />}
              onClick={() => {
                if (pending) return;
                setSelectedType(null);
                setFieldErrors({});
                setGeneralError(null);
                createMutation.reset();
              }}
              disabled={pending}
            >
              Другой тип
            </Button>
          </div>

          <form id={formId} className="form-stack" onSubmit={handleSubmit} noValidate>
            {selectedConnector.fields.length === 0 ? (
              <div className="connector-zero-fields">
                <strong>Дополнительные параметры не нужны.</strong>
                <p>
                  {selectedConnector.type === 'webhook'
                    ? 'После подключения SYNODA один раз покажет URL и секрет webhook. Сохраните их — секрет нельзя будет посмотреть повторно.'
                    : 'После подключения SYNODA сразу проверит источник и начнёт собирать данные.'}
                </p>
              </div>
            ) : (
              <ConnectorFields
                fields={selectedConnector.fields}
                values={values}
                onChange={(name, value) => {
                  setValues((current) => ({ ...current, [name]: value }));
                  setFieldErrors((current) => {
                    if (!(name in current)) return current;
                    const next = { ...current };
                    delete next[name];
                    return next;
                  });
                }}
                errors={fieldErrors}
                idPrefix="connector-create"
              />
            )}

            {selectedConnector.type === 'mcp' && (
              <p className="connector-transport-note">
                MCP работает по Streamable HTTP. Для stdio-MCP используйте mcp-proxy.
              </p>
            )}

            <Field
              label="Название в интерфейсе"
              optional
              hint="Так источник будет называться в ленте и фильтрах. Если не указать — используем название коннектора."
            >
              <input
                className="input"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder={selectedConnector.label || connectorLabel(selectedConnector.type)}
                maxLength={160}
                disabled={pending}
              />
            </Field>

            <FormError
              message={
                generalError ??
                (createMutation.isError ? getErrorMessage(createMutation.error) : null)
              }
            />
          </form>
        </div>
      )}
    </Modal>
  );
}
