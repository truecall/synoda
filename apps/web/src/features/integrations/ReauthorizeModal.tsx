import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { KeyRound } from 'lucide-react';
import { Modal } from '../../components/Modal';
import { Button, ErrorState, FormError } from '../../components/ui';
import { useToast } from '../../components/ToastProvider';
import { api, getErrorMessage } from '../../lib/api';
import { buildConnectorPayload, initialConnectorValues } from '../../lib/integrations';
import type { ConnectorInfo, Integration } from '../../lib/types';
import { ConnectorFields } from './ConnectorFields';

/**
 * Reauthorization dialog for auth_required/degraded integrations. Non-secret
 * config is prefilled from the server (never the secret values); all fields are
 * taken from ConnectorInfo.fields so no connector-specific UI is hardcoded.
 */
export function ReauthorizeModal({
  open,
  integration,
  connector,
  onClose,
}: {
  open: boolean;
  integration: Integration | null;
  connector: ConnectorInfo | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [values, setValues] = useState<Record<string, string>>({});
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [generalError, setGeneralError] = useState<string | null>(null);
  const formId = `reauth-${integration?.id ?? 'none'}`;
  const workspaceId = integration?.workspace_id;

  useEffect(() => {
    if (!open || !integration || !connector) return;
    setValues(initialConnectorValues(connector.fields, integration.config));
    setFieldErrors({});
    setGeneralError(null);
  }, [open, integration, connector]);

  const reauthorizeMutation = useMutation({
    mutationFn: async () => {
      if (!integration || !connector) throw new Error('Интеграция не выбрана');
      const built = buildConnectorPayload(connector.fields, values);
      if (Object.keys(built.errors).length > 0) {
        setFieldErrors(built.errors);
        throw new Error('Проверьте отмеченные поля.');
      }
      setFieldErrors({});
      return api.post<{ integration: Integration }>(`/integrations/${integration.id}/reauthorize`, {
        config: built.config,
        credentials: built.credentials,
      });
    },
    onSuccess: (response) => {
      if (workspaceId) {
        void Promise.all([
          queryClient.invalidateQueries({ queryKey: ['integrations', workspaceId] }),
          queryClient.invalidateQueries({ queryKey: ['dashboard', workspaceId] }),
          queryClient.invalidateQueries({ queryKey: ['models'] }),
          queryClient.invalidateQueries({ queryKey: ['me'] }),
        ]);
      }
      toast.success('Доступ обновлён', `«${response.integration.display_name}» снова готова к работе.`);
      onClose();
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!integration || !connector || reauthorizeMutation.isPending) return;
    const built = buildConnectorPayload(connector.fields, values);
    setFieldErrors(built.errors);
    if (Object.keys(built.errors).length > 0) {
      setGeneralError('Проверьте отмеченные поля — обязательные параметры нужно заполнить заново.');
      return;
    }
    setGeneralError(null);
    reauthorizeMutation.mutate();
  };

  const pending = reauthorizeMutation.isPending;
  const errorMessage = generalError
    ? generalError
    : reauthorizeMutation.isError
      ? getErrorMessage(reauthorizeMutation.error)
      : null;

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!pending) onClose();
      }}
      title="Обновить доступ"
      description={
        integration
          ? `Проверьте параметры подключения «${integration.display_name}» и заново введите учётные данные.`
          : undefined
      }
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
            disabled={!integration || !connector}
            leftIcon={<KeyRound size={16} aria-hidden="true" />}
          >
            Проверить и обновить
          </Button>
        </>
      }
    >
      {!integration || !connector ? (
        <ErrorState
          compact
          title="Не удалось открыть форму доступа"
          message="Не найден коннектор для этой интеграции. Обновите страницу и попробуйте ещё раз."
        />
      ) : (
        <form id={formId} className="form-stack" onSubmit={handleSubmit} noValidate>
          <div className="reauth-note">
            <KeyRound size={17} aria-hidden="true" />
            <p>
              {connector.requires_credentials
                ? 'Сохранённые секреты не отображаются в целях безопасности. Введите обязательные учётные данные заново — SYNODA проверит их перед сохранением.'
                : 'У этого подключения нет секретных параметров. Проверьте настройки и обновите доступ.'}
            </p>
          </div>

          {connector.fields.length > 0 ? (
            <ConnectorFields
              fields={connector.fields}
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
              idPrefix="connector-reauth"
              secretHint="Секрет не показывается. Обязательные поля нужно заполнить заново для проверки доступа."
            />
          ) : (
            <p className="reauth-zero-fields">
              Для этого типа подключения дополнительных параметров нет. Нажмите «Проверить и обновить», чтобы
              перепроверить настройки и вернуть интеграцию в активное состояние.
            </p>
          )}

          <FormError message={errorMessage} />
        </form>
      )}
    </Modal>
  );
}
