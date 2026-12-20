import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  CircleSlash,
  Clock3,
  Globe2,
  Info,
  KeyRound,
  Pencil,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Star,
  Trash2,
  Zap,
} from 'lucide-react';
import { useAuth } from '../../app/AuthProvider';
import { useWorkspace } from '../../app/WorkspaceProvider';
import { ConfirmDialog } from '../../components/Modal';
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  FormError,
  Skeleton,
  cn,
} from '../../components/ui';
import { useToast } from '../../components/ToastProvider';
import { api, getErrorMessage } from '../../lib/api';
import { formatShortDateTime, safeTimeZone } from '../../lib/dates';
import type {
  AiProvider,
  AiProviderTestResponse,
  AiRoutesMutationResponse,
  AiRoutesPayload,
  AiSettingsResponse,
} from '../../lib/types';
import {
  assignAiRole,
  clearAiRole,
  clearAllAiRoutes,
  invalidateAiQueries,
  roleChangeNote,
} from './aiConfig';
import { AiProviderFormModal } from './AiProviderFormModal';
import { formatCost, formatNumber } from './settingsUtils';

interface RouteMutationVariables {
  primary: string | null;
  fallback: string | null;
  providerId: string | null;
  action: 'primary' | 'fallback' | 'clear' | 'reset';
  successDescription: string;
  errorTitle: string;
}

function ProviderCheckStatus({ provider, timeZone }: { provider: AiProvider; timeZone: string }) {
  if (!provider.last_check_at) {
    return (
      <div className="ai-provider-check ai-provider-check--idle">
        <Clock3 size={16} aria-hidden="true" />
        <span>Подключение ещё не проверялось. Нажмите «Проверить», чтобы узнать доступность модели.</span>
      </div>
    );
  }
  const ok = provider.last_check_ok === true;
  const failed = provider.last_check_ok === false;
  const statusClass = ok ? 'is-ok' : failed ? 'is-error' : 'is-unknown';
  const StatusIcon = ok ? CheckCircle2 : failed ? AlertTriangle : Clock3;
  return (
    <div className={cn('ai-provider-check', statusClass)}>
      <StatusIcon size={17} aria-hidden="true" />
      <div className="ai-provider-check__copy">
        <div className="ai-provider-check__title">
          {ok ? 'Проверка пройдена' : failed ? 'Проверка не пройдена' : 'Результат проверки неизвестен'}
          {provider.last_check_latency_ms !== null && (
            <span className="ai-provider-check__latency"> · {provider.last_check_latency_ms} мс</span>
          )}
        </div>
        <div className="ai-provider-check__meta">
          {formatShortDateTime(provider.last_check_at, timeZone, true)}
        </div>
        {failed && provider.last_check_error && (
          <div className="ai-provider-check__error">{provider.last_check_error}</div>
        )}
      </div>
    </div>
  );
}

function AiManagerSkeleton() {
  return (
    <div className="ai-manager-skeleton" aria-label="Загружаем провайдеров моделей">
      <Skeleton width="100%" height={68} radius={14} />
      {[0, 1].map((key) => (
        <div className="ai-provider-card ai-provider-card--skeleton" key={key}>
          <div className="ai-provider-card__head">
            <div className="ai-provider-card__title-wrap">
              <Skeleton width="46%" height={18} />
              <Skeleton width="32%" height={12} style={{ marginTop: 8 }} />
            </div>
            <Skeleton width={160} height={22} radius={7} />
          </div>
          <Skeleton width="72%" height={14} style={{ marginTop: 18 }} />
          <Skeleton width="56%" height={14} style={{ marginTop: 8 }} />
          <Skeleton width="100%" height={46} radius={11} style={{ marginTop: 16 }} />
          <Skeleton width="58%" height={34} radius={9} style={{ marginTop: 16 }} />
        </div>
      ))}
    </div>
  );
}

/**
 * Global AI provider manager: saved providers, role assignment, connection
 * checks, deletion and the add/edit wizard. Provider settings are shared by
 * every workspace; workspace privacy/usage settings live in AiPrivacySection.
 */
export function AiProvidersPanel() {
  const { user } = useAuth();
  const { workspaceId } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const tz = safeTimeZone(user?.timezone);
  const [createOpen, setCreateOpen] = useState(false);
  const [editTarget, setEditTarget] = useState<AiProvider | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<AiProvider | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const settingsQuery = useQuery({
    queryKey: ['ai-settings'],
    queryFn: () => api.get<AiSettingsResponse>('/settings/ai'),
    staleTime: 20_000,
  });
  const data = settingsQuery.data;
  const providers = data?.providers ?? [];
  const templates = data?.templates ?? [];
  const effective = data?.effective;
  const source = data?.routes.source ?? 'none';

  const primaryProvider = providers.find((provider) => provider.is_primary) ?? null;
  const fallbackProvider = providers.find((provider) => provider.is_fallback) ?? null;
  const currentRoutes: AiRoutesPayload = {
    primary_provider_id: primaryProvider?.id ?? null,
    fallback_provider_id: fallbackProvider?.id ?? null,
  };
  const hasAssigned = Boolean(primaryProvider || fallbackProvider);

  const routeMutation = useMutation({
    mutationFn: (variables: RouteMutationVariables) =>
      api.put<AiRoutesMutationResponse>('/settings/ai/routes', {
        primary_provider_id: variables.primary,
        fallback_provider_id: variables.fallback,
      }),
    onSuccess: (_response, variables) => {
      invalidateAiQueries(queryClient, workspaceId);
      toast.success('Маршруты обновлены', variables.successDescription);
    },
    onError: (error, variables) => {
      toast.error(variables.errorTitle, getErrorMessage(error));
      void queryClient.invalidateQueries({ queryKey: ['ai-settings'] });
    },
  });

  const testMutation = useMutation({
    mutationFn: (provider: AiProvider) =>
      api.post<AiProviderTestResponse>(`/settings/ai/providers/${provider.id}/test`),
    onSuccess: (result, provider) => {
      invalidateAiQueries(queryClient, workspaceId);
      if (result.ok) {
        const latency =
          result.latency_ms !== null ? ` за ${result.latency_ms} мс` : '';
        toast.success('Провайдер доступен', `«${provider.name}» ответил${latency}.`);
      } else {
        toast.error(
          `Провайдер «${provider.name}» недоступен`,
          result.error || 'Проверьте адрес, модель и API-ключ провайдера.',
        );
      }
    },
    onError: (error, provider) => {
      toast.error(`Не удалось проверить «${provider.name}»`, getErrorMessage(error));
      void queryClient.invalidateQueries({ queryKey: ['ai-settings'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (provider: AiProvider) =>
      api.delete<{ ok: boolean }>(`/settings/ai/providers/${provider.id}`),
    onSuccess: (_response, provider) => {
      invalidateAiQueries(queryClient, workspaceId);
      setDeleteTarget(null);
      setDeleteError(null);
      toast.success('Провайдер удалён', `«${provider.name}» больше не доступен для маршрутов.`);
    },
    onError: (error) => {
      const message = getErrorMessage(error);
      setDeleteError(message);
      toast.error('Не удалось удалить провайдера', message);
    },
  });

  const handleAssign = (provider: AiProvider, role: 'primary' | 'fallback') => {
    if (routeMutation.isPending) return;
    const result = assignAiRole(currentRoutes, provider.id, role);
    if (!result.changed) return;

    let description =
      role === 'primary'
        ? `Основной маршрут — «${provider.name}».`
        : `Резервный маршрут — «${provider.name}».`;
    const conflictNote = roleChangeNote(result, provider.name);
    if (conflictNote) description += ` ${conflictNote}`;
    if (role === 'primary' && primaryProvider && primaryProvider.id !== provider.id) {
      description += ` «${primaryProvider.name}» остался в списке сохранённых провайдеров.`;
    }
    if (role === 'fallback' && fallbackProvider && fallbackProvider.id !== provider.id) {
      description += ` «${fallbackProvider.name}» остался в списке сохранённых провайдеров.`;
    }
    routeMutation.mutate({
      primary: result.primary_provider_id,
      fallback: result.fallback_provider_id,
      providerId: provider.id,
      action: role,
      successDescription: description,
      errorTitle: 'Не удалось обновить маршруты',
    });
  };

  const handleClearProvider = (provider: AiProvider) => {
    if (routeMutation.isPending) return;
    const result = clearAiRole(currentRoutes, provider.id);
    if (!result.changed) return;
    let description = `«${provider.name}» убран из маршрутов. Провайдер сохранён в списке.`;
    if (result.primary_provider_id === null && result.fallback_provider_id === null) {
      description += ' Назначенных маршрутов среди сохранённых провайдеров не осталось.';
      if (source === 'env') description += ' Сейчас действуют маршруты из переменных окружения.';
    }
    routeMutation.mutate({
      primary: result.primary_provider_id,
      fallback: result.fallback_provider_id,
      providerId: provider.id,
      action: 'clear',
      successDescription: description,
      errorTitle: 'Не удалось снять провайдера с маршрутов',
    });
  };

  const handleResetRoutes = () => {
    if (routeMutation.isPending) return;
    const result = clearAllAiRoutes(currentRoutes);
    if (!result.changed) return;
    let description = 'Все назначения сняты. Сохранённые провайдеры остались в списке.';
    if (source === 'env') {
      description += ' Сейчас действуют маршруты из переменных окружения.';
    } else if (data?.env.ai_enabled && data.env.configured) {
      description += ' После снятия сохранённых маршрутов будут действовать переменные окружения.';
    } else {
      description += ' Основной и резервный маршруты сейчас не назначены.';
    }
    routeMutation.mutate({
      primary: null,
      fallback: null,
      providerId: null,
      action: 'reset',
      successDescription: description,
      errorTitle: 'Не удалось сбросить маршруты',
    });
  };

  const pendingRoute = routeMutation.isPending ? routeMutation.variables : null;
  const routeBusy = routeMutation.isPending;
  const testBusy = testMutation.isPending;
  const deleteBusy = deleteMutation.isPending;
  const globalBusy = routeBusy || testBusy || deleteBusy;

  const isRoleLoading = (
    provider: AiProvider,
    action: RouteMutationVariables['action'],
  ) => pendingRoute?.providerId === provider.id && pendingRoute.action === action;

  const sourceTone = source === 'database' ? 'green' : source === 'env' ? 'amber' : 'neutral';
  const sourceLabel =
    source === 'database'
      ? 'сохранённые провайдеры'
      : source === 'env'
        ? 'переменные окружения'
        : 'маршруты не заданы';
  const effectiveParts: string[] = [];
  if (effective?.provider_label) effectiveParts.push(effective.provider_label);
  if (effective?.model) effectiveParts.push(effective.model);
  if (effective?.location === 'local') effectiveParts.push('локально');
  else if (effective?.location) effectiveParts.push('внешний');
  const effectiveText = effective?.configured
    ? effectiveParts.join(' · ') || 'маршрут настроен'
    : 'ИИ пока не настроен';

  const deleteDescription = deleteTarget
    ? `Провайдер «${deleteTarget.name}» и его API-ключ будут удалены без возможности восстановления.${
        deleteTarget.is_primary
          ? ' Он занимает роль основного маршрута — после удаления она останется свободной, пока вы не назначите другого провайдера.'
          : deleteTarget.is_fallback
            ? ' Он занимает роль резервного маршрута — после удаления она останется свободной.'
            : ''
      }`
    : undefined;

  return (
    <div className="ai-manager">
      <div className="ai-manager__head">
        <div className="ai-manager__intro">
          <div className="eyebrow">Провайдеры моделей</div>
          <h3 className="ai-manager__title">Подключение ИИ</h3>
          <p className="ai-manager__desc">
            Настройки ИИ общие для всех пространств. Добавляйте провайдеров, проверяйте подключение и
            назначайте основной и резервный маршруты прямо здесь — без доступа к серверу.
          </p>
        </div>
        <div className="ai-manager__head-actions">
          {hasAssigned && (
            <Button
              variant="ghost"
              size="sm"
              onClick={handleResetRoutes}
              loading={pendingRoute?.action === 'reset'}
              disabled={globalBusy && pendingRoute?.action !== 'reset'}
              leftIcon={<RotateCcw size={15} aria-hidden="true" />}
            >
              Сбросить маршруты
            </Button>
          )}
          <Button
            variant="primary"
            onClick={() => setCreateOpen(true)}
            disabled={settingsQuery.isPending || settingsQuery.isError}
            leftIcon={<Plus size={17} aria-hidden="true" />}
          >
            Добавить провайдера
          </Button>
        </div>
      </div>

      {settingsQuery.isPending && <AiManagerSkeleton />}

      {settingsQuery.isError && (
        <ErrorState
          compact
          title="Не удалось загрузить настройки провайдеров"
          message={getErrorMessage(settingsQuery.error)}
          onRetry={() => void settingsQuery.refetch()}
        />
      )}

      {data && effective && (
        <>
          <div className="ai-source-bar">
            <div className="ai-source-bar__main">
              <div className="ai-source-bar__badges">
                <Badge tone={sourceTone}>Источник: {sourceLabel}</Badge>
                <span className={cn('ai-source-bar__effective', !effective.configured && 'is-empty')}>
                  {effectiveText}
                </span>
              </div>
              <p className="ai-source-bar__note">
                Сохранённые провайдеры имеют приоритет над переменными окружения. Настройки ниже
                действуют во всех пространствах.
              </p>
            </div>
            <span className="ai-source-bar__limits">
              Лимит: {formatNumber(data.limits.daily_token_limit)} токенов в день
            </span>
          </div>

          {source === 'env' && (
            <div className="ai-env-note" role="status">
              <Info size={18} aria-hidden="true" />
              <div>
                <strong>Сейчас действуют маршруты из переменных окружения</strong>
                <p>
                  Они продолжат работать, пока среди сохранённых провайдеров не назначен основной или
                  резервный маршрут. Как только вы назначите роль, приоритет получит сохранённый
                  провайдер.
                </p>
              </div>
            </div>
          )}

          {providers.length === 0 ? (
            <div className="ai-provider-empty">
              <EmptyState
                icon={Sparkles}
                title="Провайдеры пока не добавлены"
                description="Подключите облачную модель — OpenAI, Anthropic Claude, Gemini, DeepSeek и другие — или локальный сервер Ollama, LM Studio или vLLM. Всё настраивается в этом интерфейсе, ключи хранятся в зашифрованном виде и не показываются после сохранения."
                action={
                  <Button
                    variant="primary"
                    leftIcon={<Plus size={17} aria-hidden="true" />}
                    onClick={() => setCreateOpen(true)}
                  >
                    Добавить первого провайдера
                  </Button>
                }
              />
            </div>
          ) : (
            <>
              {!hasAssigned && source !== 'env' && (
                <div className="ai-unassigned-note" role="status">
                  <Info size={18} aria-hidden="true" />
                  <div>
                    <strong>Сохранённые провайдеры пока не назначены на маршруты</strong>
                    <p>
                      Нажмите «Сделать основным» или «Сделать резервным» на карточке провайдера.
                      Пока роли не назначены, ИИ-запросы не смогут использовать этих провайдеров.
                    </p>
                  </div>
                </div>
              )}

              <div className="ai-provider-list">
                {providers.map((provider) => {
                  const testingThis =
                    testMutation.isPending && testMutation.variables?.id === provider.id;
                  const busy = globalBusy;
                  const hasCosts =
                    provider.input_cost_per_million !== null ||
                    provider.output_cost_per_million !== null;
                  return (
                    <article
                      key={provider.id}
                      className={cn(
                        'ai-provider-card',
                        provider.is_primary && 'ai-provider-card--primary',
                        provider.is_fallback && 'ai-provider-card--fallback',
                      )}
                      aria-label={`Провайдер ${provider.name}`}
                    >
                      <div className="ai-provider-card__head">
                        <div className="ai-provider-card__title-wrap">
                          <h4 className="ai-provider-card__name">{provider.name}</h4>
                          <div className="ai-provider-card__sub">
                            {provider.template_label} · {provider.protocol_label}
                          </div>
                        </div>
                        <div className="ai-provider-card__badges">
                          {provider.is_primary && (
                            <Badge tone="green" icon={<Star size={12} aria-hidden="true" />}>
                              Основной
                            </Badge>
                          )}
                          {provider.is_fallback && (
                            <Badge tone="amber" icon={<ShieldCheck size={12} aria-hidden="true" />}>
                              Резервный
                            </Badge>
                          )}
                          <Badge
                            tone="outline"
                            icon={
                              provider.is_local ? (
                                <ShieldCheck size={12} aria-hidden="true" />
                              ) : (
                                <Globe2 size={12} aria-hidden="true" />
                              )
                            }
                          >
                            {provider.is_local ? 'Локально' : 'Внешний'}
                          </Badge>
                          <Badge
                            tone={provider.has_api_key ? 'green' : 'neutral'}
                            icon={
                              provider.has_api_key ? (
                                <KeyRound size={12} aria-hidden="true" />
                              ) : (
                                <CircleSlash size={12} aria-hidden="true" />
                              )
                            }
                          >
                            {provider.has_api_key ? 'Ключ сохранён' : 'Без API-ключа'}
                          </Badge>
                        </div>
                      </div>

                      <div className="ai-provider-card__endpoint">
                        <div className="ai-provider-endpoint">
                          <span className="ai-provider-endpoint__label">Модель</span>
                          <code className="ai-provider-endpoint__value">{provider.model}</code>
                        </div>
                        <div className="ai-provider-endpoint">
                          <span className="ai-provider-endpoint__label">Base URL</span>
                          <span
                            className="ai-provider-endpoint__value ai-provider-endpoint__url"
                            title={provider.base_url}
                          >
                            {provider.base_url}
                          </span>
                        </div>
                      </div>

                      {hasCosts && (
                        <div className="ai-provider-card__cost">
                          <span>Стоимость за 1 млн токенов</span>
                          <span>
                            вход — {formatCost(provider.input_cost_per_million, provider.currency)},
                            выход — {formatCost(provider.output_cost_per_million, provider.currency)}
                          </span>
                        </div>
                      )}

                      <ProviderCheckStatus provider={provider} timeZone={tz} />

                      <div className="ai-provider-card__actions">
                        <div
                          className="ai-provider-card__roles"
                          role="group"
                          aria-label={`Назначение маршрутов для «${provider.name}»`}
                        >
                          {!provider.is_primary && (
                            <Button
                              variant="secondary"
                              size="sm"
                              leftIcon={<Star size={15} aria-hidden="true" />}
                              loading={isRoleLoading(provider, 'primary')}
                              disabled={busy && !isRoleLoading(provider, 'primary')}
                              onClick={() => handleAssign(provider, 'primary')}
                            >
                              Сделать основным
                            </Button>
                          )}
                          {!provider.is_fallback && (
                            <Button
                              variant="secondary"
                              size="sm"
                              leftIcon={<ShieldCheck size={15} aria-hidden="true" />}
                              loading={isRoleLoading(provider, 'fallback')}
                              disabled={busy && !isRoleLoading(provider, 'fallback')}
                              onClick={() => handleAssign(provider, 'fallback')}
                            >
                              Сделать резервным
                            </Button>
                          )}
                          {(provider.is_primary || provider.is_fallback) && (
                            <Button
                              variant="ghost"
                              size="sm"
                              leftIcon={<CircleSlash size={15} aria-hidden="true" />}
                              loading={isRoleLoading(provider, 'clear')}
                              disabled={busy && !isRoleLoading(provider, 'clear')}
                              onClick={() => handleClearProvider(provider)}
                            >
                              Убрать из маршрутов
                            </Button>
                          )}
                        </div>
                        <div className="ai-provider-card__tools">
                          <Button
                            variant="secondary"
                            size="sm"
                            leftIcon={<Zap size={15} aria-hidden="true" />}
                            loading={testingThis}
                            disabled={busy && !testingThis}
                            onClick={() => testMutation.mutate(provider)}
                          >
                            Проверить
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            leftIcon={<Pencil size={15} aria-hidden="true" />}
                            disabled={busy}
                            onClick={() => setEditTarget(provider)}
                          >
                            Изменить
                          </Button>
                          <button
                            type="button"
                            className="icon-btn icon-btn--sm ai-provider-card__delete"
                            onClick={() => {
                              setDeleteError(null);
                              setDeleteTarget(provider);
                            }}
                            disabled={busy}
                            aria-label={`Удалить провайдера «${provider.name}»`}
                            title="Удалить провайдера"
                          >
                            <Trash2 size={16} aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}

      <AiProviderFormModal
        open={createOpen}
        provider={null}
        templates={templates}
        onClose={() => setCreateOpen(false)}
      />
      <AiProviderFormModal
        open={Boolean(editTarget)}
        provider={editTarget}
        templates={templates}
        onClose={() => setEditTarget(null)}
      />

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Удалить провайдера?"
        description={deleteDescription}
        confirmLabel="Удалить провайдера"
        tone="danger"
        size="md"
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
          <p className="confirm-note">
            Сохранённый API-ключ будет удалён вместе с провайдером. Отменить это действие нельзя.
          </p>
          <FormError message={deleteError} />
        </div>
      </ConfirmDialog>
    </div>
  );
}
