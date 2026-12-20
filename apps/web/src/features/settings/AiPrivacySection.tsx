import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Globe2,
  Layers,
  LockKeyhole,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useAuth } from '../../app/AuthProvider';
import { useWorkspace } from '../../app/WorkspaceProvider';
import { Badge, EmptyState, ErrorState, Skeleton, Switch, cn } from '../../components/ui';
import { useToast } from '../../components/ToastProvider';
import { api, getErrorMessage } from '../../lib/api';
import type {
  MeResponse,
  ModelsStatus,
  SettingsUpdateResponse,
  UsageResponse,
  Workspace,
} from '../../lib/types';
import { applySettingsUpdate, formatCost, formatNumber } from './settingsUtils';

function UsageSkeleton() {
  return (
    <div className="usage-cards" aria-label="Загружаем расход токенов">
      {[0, 1, 2].map((key) => (
        <div className="usage-card" key={key}>
          <Skeleton width="52%" height={12} />
          <Skeleton width="64%" height={28} style={{ marginTop: 14 }} />
          <Skeleton width="100%" height={10} radius={99} style={{ marginTop: 16 }} />
        </div>
      ))}
    </div>
  );
}

export function AiPrivacySection() {
  const { me } = useAuth();
  const { workspaceId, currentWorkspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const settings = me?.settings;

  const modelsQuery = useQuery({
    queryKey: ['models', workspaceId],
    queryFn: () => api.get<ModelsStatus>('/settings/models', { workspace_id: workspaceId }),
    enabled: Boolean(workspaceId),
    staleTime: 30_000,
  });
  const usageQuery = useQuery({
    queryKey: ['usage', workspaceId],
    queryFn: () => api.get<UsageResponse>('/agent/usage', { workspace_id: workspaceId }),
    enabled: Boolean(workspaceId),
    staleTime: 30_000,
  });
  const models = modelsQuery.data;

  const [externalAllowed, setExternalAllowed] = useState(
    models?.workspace.allow_external_ai ?? currentWorkspace?.allow_external_ai ?? false,
  );
  useEffect(() => {
    if (models) setExternalAllowed(models.workspace.allow_external_ai);
  }, [models?.workspace.allow_external_ai, models]);

  const backgroundMutation = useMutation({
    mutationFn: (next: boolean) =>
      api.patch<SettingsUpdateResponse>('/settings', { ai_background_analysis: next }),
    onSuccess: (response, next) => {
      applySettingsUpdate(queryClient, response);
      toast.success(
        next ? 'Фоновая аналитика включена' : 'Фоновая аналитика выключена',
        next
          ? 'После настройки маршрута SYNODA сможет анализировать события в фоне.'
          : 'Новые события больше не будут автоматически отправляться на фоновый анализ.',
      );
    },
    onError: (error) => toast.error('Не удалось изменить фоновую аналитику', getErrorMessage(error)),
  });

  const externalMutation = useMutation({
    mutationFn: (next: boolean) =>
      api.patch<{ workspace: Workspace }>(`/workspaces/${workspaceId}`, { allow_external_ai: next }),
    onSuccess: (response, next) => {
      setExternalAllowed(response.workspace.allow_external_ai);
      queryClient.setQueryData<MeResponse | null>(['me'], (old) =>
        old
          ? {
              ...old,
              workspaces: old.workspaces.map((workspace) =>
                workspace.id === response.workspace.id ? response.workspace : workspace,
              ),
            }
          : old,
      );
      void queryClient.invalidateQueries({ queryKey: ['models'] });
      void queryClient.invalidateQueries({ queryKey: ['dashboard', workspaceId] });
      void queryClient.invalidateQueries({ queryKey: ['threads', workspaceId] });
      toast.success(
        next ? 'Внешние ИИ-модели разрешены' : 'Внешние ИИ-модели запрещены',
        next
          ? `Пространство «${response.workspace.name}» теперь может использовать внешние маршруты.`
          : 'Для пространства останутся доступны только локальные маршруты.',
      );
    },
    onError: (error, next) => {
      setExternalAllowed(!next);
      toast.error('Не удалось изменить политику пространства', getErrorMessage(error));
    },
  });

  const handleExternalChange = (next: boolean) => {
    if (externalMutation.isPending || !workspaceId) return;
    setExternalAllowed(next);
    externalMutation.mutate(next);
  };

  const ai = models?.ai;
  const setupMissing = Boolean(models && (!ai?.enabled || !ai?.configured));
  const routeBlocked = Boolean(
    models && ai?.enabled && ai?.configured && !models.workspace.allowed_for_workspace,
  );
  const routeReady = Boolean(
    models && ai?.enabled && ai?.configured && models.workspace.allowed_for_workspace,
  );
  const usage = usageQuery.data;
  const backgroundChecked = settings?.ai_background_analysis ?? false;
  const usagePercent =
    usage && usage.daily_token_limit > 0
      ? Math.min(100, Math.round((usage.today.total_tokens / usage.daily_token_limit) * 100))
      : 0;

  return (
    <section id="ai" className="settings-section card" aria-labelledby="settings-ai-title">
      <div className="settings-section__head">
        <span className="settings-section__index" aria-hidden="true">
          05
        </span>
        <div>
          <h2 id="settings-ai-title" className="settings-section__title">
            ИИ и приватность
          </h2>
          <p className="settings-section__desc">
            Состояние маршрутов модели, политика внешних запросов и расход токенов этого пространства.
          </p>
        </div>
      </div>
      <div className="settings-section__body form-stack">
        {!workspaceId && (
          <EmptyState
            compact
            icon={Layers}
            title="Нужно рабочее пространство"
            description="Политика ИИ и расход токенов привязаны к выбранному пространству. Создайте или выберите пространство в верхнем меню."
          />
        )}

        {workspaceId && modelsQuery.isPending && (
          <div className="ai-status-skeleton" aria-label="Проверяем маршруты модели">
            <Skeleton width="100%" height={92} radius={14} />
            <div className="ai-route-grid">
              <Skeleton width="100%" height={126} radius={14} />
              <Skeleton width="100%" height={126} radius={14} />
            </div>
          </div>
        )}

        {workspaceId && modelsQuery.isError && (
          <ErrorState
            title="Не удалось проверить состояние ИИ"
            message={getErrorMessage(modelsQuery.error)}
            onRetry={() => void modelsQuery.refetch()}
          />
        )}

        {models && ai && (
          <>
            {setupMissing && (
              <div className="ai-setup" role="status">
                <span className="ai-setup__icon" aria-hidden="true">
                  <AlertTriangle size={21} />
                </span>
                <div className="ai-setup__copy">
                  <h3 className="ai-setup__title">
                    {ai.enabled ? 'ИИ-маршрут не настроен' : 'ИИ отключён в конфигурации сервера'}
                  </h3>
                  <p>
                    Чтобы ассистент мог отвечать, администратор SYNODA задаёт параметры модели в окружении
                    backend-сервиса и перезапускает его. Ключи и секреты не показываются в интерфейсе и не
                    хранятся в браузере.
                  </p>
                  <ul className="ai-setup__vars">
                    <li>
                      <code>SYNODA_AI_ENABLED=true</code> — включить ИИ на сервере
                    </li>
                    <li>
                      <code>SYNODA_AI_BASE_URL</code>, <code>SYNODA_AI_MODEL</code>,{' '}
                      <code>SYNODA_AI_API_KEY</code> — основной маршрут
                    </li>
                    <li>
                      <code>SYNODA_AI_LOCATION=local|external</code> — где работает модель
                    </li>
                    <li>
                      <code>SYNODA_AI_FALLBACK_BASE_URL</code>, <code>SYNODA_AI_FALLBACK_MODEL</code>,{' '}
                      <code>SYNODA_AI_FALLBACK_API_KEY</code>, <code>SYNODA_AI_FALLBACK_LOCATION</code> — резервный
                      маршрут
                    </li>
                  </ul>
                  <p className="ai-setup__small">
                    Если параметры уже заданы, проверьте, что <code>SYNODA_AI_ENABLED=true</code> и сервис
                    перезапущен. После настройки обновите страницу — состояние появится здесь автоматически.
                  </p>
                </div>
              </div>
            )}

            {routeBlocked && (
              <div className="ai-policy-warning" role="status">
                <AlertTriangle size={20} aria-hidden="true" />
                <div>
                  <strong>Маршрут настроен, но закрыт для этого пространства</strong>
                  <p>
                    Сейчас модель не может использоваться в «{currentWorkspace?.name ?? 'этом пространстве'}»,
                    потому что внешний маршрут запрещён политикой. Включите «Разрешить внешние ИИ-модели» ниже,
                    если готовы отправлять контекст внешнему провайдеру. Локальные маршруты работают без этого
                    разрешения.
                  </p>
                </div>
              </div>
            )}

            {routeReady && (
              <div className="ai-ready" role="status">
                <span className="ai-ready__icon" aria-hidden="true">
                  <CheckCircle2 size={21} />
                </span>
                <div>
                  <strong>Маршрут готов к работе</strong>
                  <p>
                    Активная модель: <strong>{ai.model ?? '—'}</strong> ·{' '}
                    {ai.location === 'local' ? 'локальный маршрут' : 'внешний провайдер'}
                    {ai.provider_label ? ` · ${ai.provider_label}` : ''}.
                  </p>
                </div>
              </div>
            )}

            <div className="ai-route-grid">
              {[
                { key: 'primary', title: 'Основной маршрут', route: models.primary },
                { key: 'fallback', title: 'Резервный маршрут', route: models.fallback },
              ].map(({ key, title, route }) => (
                <div className={cn('ai-route', route.configured && 'ai-route--configured')} key={key}>
                  <div className="ai-route__top">
                    <span className="eyebrow">{title}</span>
                    <Badge tone={route.configured ? 'green' : 'neutral'}>
                      {route.configured ? 'Настроен' : 'Не настроен'}
                    </Badge>
                  </div>
                  <div className="ai-route__model">{route.model ?? 'Модель не задана'}</div>
                  <div className="ai-route__meta">
                    <span>{route.label || 'Провайдер не указан'}</span>
                    <span className="ai-route__location">
                      {route.is_local ? (
                        <>
                          <ShieldCheck size={13} aria-hidden="true" />
                          Локально
                        </>
                      ) : (
                        <>
                          <Globe2 size={13} aria-hidden="true" />
                          Внешний провайдер
                        </>
                      )}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div className="ai-policy">
              <div className="ai-policy__head">
                <div>
                  <h3 className="settings-subblock__title">Политика пространства</h3>
                  <p>
                    Действует для «{currentWorkspace?.name ?? 'выбранного пространства'}» и не меняет другие
                    пространства.
                  </p>
                </div>
                <span className="ai-policy__scope">только это пространство</span>
              </div>

              <Switch
                checked={externalAllowed}
                onChange={handleExternalChange}
                disabled={externalMutation.isPending}
                label="Разрешить внешние ИИ-модели"
                description={
                  externalAllowed
                    ? 'Внешние маршруты разрешены: сформированный контекст может отправляться выбранному провайдеру.'
                    : 'Внешние маршруты запрещены: используются только локальные модели. Если локального маршрута нет, ассистент не сможет отвечать.'
                }
              />

              <Switch
                checked={backgroundChecked}
                onChange={(next) => backgroundMutation.mutate(next)}
                disabled={backgroundMutation.isPending}
                label="Фоновая аналитика событий"
                description={
                  !models.ai.configured
                    ? 'Предпочтение можно включить заранее, но анализ не выполняется, пока ИИ-маршрут не настроен и не включён.'
                    : backgroundChecked
                      ? 'Новые события могут автоматически отправляться на анализ в рамках маршрута и лимитов.'
                      : 'События не анализируются в фоне. Ассистент отвечает только на ваши явные запросы.'
                }
              />

              <div className="ai-privacy-note">
                <LockKeyhole size={18} aria-hidden="true" />
                <div>
                  <strong>Что уходит наружу</strong>
                  <p>
                    При внешнем маршруте провайдер модели получает только сформированный для запроса контекст:
                    ваш вопрос, релевантные события, задачи, календарь и включённые в ИИ записи памяти. SYNODA
                    не отправляет пароли, токены и сохранённые секреты интеграций.
                  </p>
                  <p>
                    Политика «только локально» означает, что внешние модели для пространства закрыты. Выбор
                    маршрута и запрет внешних запросов проверяются на сервере при каждом обращении к
                    ассистенту.
                  </p>
                </div>
              </div>
            </div>
          </>
        )}

        {workspaceId && (
          <div className="ai-usage">
            <div className="ai-usage__head">
              <div>
                <div className="eyebrow">Расход</div>
                <h3 className="settings-subblock__title">Использование ИИ</h3>
              </div>
              {usage && (
                <span className="ai-usage__month">
                  За месяц: {formatNumber(usage.month.total_tokens)} токенов · {formatNumber(usage.month.requests)}{' '}
                  запросов
                </span>
              )}
            </div>

            {usageQuery.isPending && <UsageSkeleton />}

            {usageQuery.isError && (
              <ErrorState
                compact
                title="Не удалось загрузить расход токенов"
                message={getErrorMessage(usageQuery.error)}
                onRetry={() => void usageQuery.refetch()}
              />
            )}

            {usage && (
              <>
                <div className="usage-cards">
                  <div className="usage-card">
                    <span className="usage-card__label">
                      <Sparkles size={14} aria-hidden="true" />
                      Токены сегодня
                    </span>
                    <div className="usage-card__value">
                      {formatNumber(usage.today.total_tokens)}
                      <span className="usage-card__limit"> / {formatNumber(usage.daily_token_limit)}</span>
                    </div>
                    <div
                      className="usage-bar"
                      role="progressbar"
                      aria-label="Использовано дневного лимита токенов"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={usagePercent}
                    >
                      <span
                        className={cn(usagePercent >= 90 && 'usage-bar__fill--danger')}
                        style={{ width: `${usagePercent}%` }}
                      />
                    </div>
                    <span className="usage-card__sub">
                      Осталось {formatNumber(usage.remaining_today_tokens)} токенов · лимит {formatNumber(usage.daily_token_limit)} в день
                    </span>
                  </div>
                  <div className="usage-card">
                    <span className="usage-card__label">Запросы сегодня</span>
                    <div className="usage-card__value">{formatNumber(usage.today.requests)}</div>
                    <span className="usage-card__sub">
                      За месяц: {formatNumber(usage.month.requests)} запросов · {formatNumber(usage.month.total_tokens)} токенов
                    </span>
                  </div>
                  <div className="usage-card">
                    <span className="usage-card__label">Стоимость сегодня</span>
                    <div className="usage-card__value usage-card__value--cost">
                      {formatCost(usage.today.cost, usage.today.currency)}
                    </div>
                    <span className="usage-card__sub">
                      За месяц: {formatCost(usage.month.cost, usage.month.currency)}
                    </span>
                  </div>
                </div>

                <div className="usage-models">
                  <div className="usage-models__head">
                    <span>Модель за месяц</span>
                    <span>Запросов</span>
                    <span>Токенов</span>
                    <span>Стоимость</span>
                  </div>
                  {usage.by_model.length === 0 ? (
                    <p className="usage-models__empty">В этом месяце запросов к модели ещё не было.</p>
                  ) : (
                    usage.by_model.map((row) => (
                      <div className="usage-models__row" key={`${row.provider}:${row.model}`}>
                        <span className="usage-models__name">
                          <strong>{row.model}</strong>
                          <span>{row.provider}</span>
                        </span>
                        <span>{formatNumber(row.requests)}</span>
                        <span>{formatNumber(row.input_tokens + row.output_tokens)}</span>
                        <span>{formatCost(row.cost, usage.today.currency ?? 'USD')}</span>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
