import { useEffect, useId, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ExternalLink,
  Globe2,
  KeyRound,
  Minus,
  ShieldCheck,
  Star,
} from 'lucide-react';
import { useWorkspace } from '../../app/WorkspaceProvider';
import { Modal } from '../../components/Modal';
import {
  Badge,
  Button,
  Field,
  FormError,
  Segmented,
  cn,
} from '../../components/ui';
import { useToast } from '../../components/ToastProvider';
import { api, getErrorMessage } from '../../lib/api';
import { safeExternalUrl } from '../../lib/integrations';
import type {
  AiProvider,
  AiProviderCreatePayload,
  AiProviderMutationResponse,
  AiProviderProtocol,
  AiProviderRole,
  AiProviderTemplate,
  AiProviderUpdatePayload,
} from '../../lib/types';
import {
  AI_PROTOCOL_OPTIONS,
  invalidateAiQueries,
  isValidHttpUrl,
  parseOptionalCost,
  templateDraft,
} from './aiConfig';

type FieldErrors = Record<string, string>;

function formatCostInput(value: number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}

/**
 * Add/edit wizard for an AI provider. In create mode all templates returned by
 * the backend are shown as a grid; choosing one prefills name/base URL/model/
 * protocol/location. In edit mode the saved API key is never requested or
 * rendered — leaving the password field empty omits `api_key` from the PATCH.
 */
export function AiProviderFormModal({
  open,
  provider,
  templates,
  onClose,
}: {
  open: boolean;
  provider: AiProvider | null;
  templates: AiProviderTemplate[];
  onClose: () => void;
}) {
  const editing = Boolean(provider);
  const workspaceId = useWorkspace().workspaceId;
  const queryClient = useQueryClient();
  const toast = useToast();
  const formId = `ai-provider-form-${provider?.id ?? 'new'}`;
  const rawId = useId();
  const datalistId = `ai-model-list-${rawId.replace(/:/g, '')}`;

  const [templateId, setTemplateId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [protocol, setProtocol] = useState<AiProviderProtocol>('openai_compatible');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [location, setLocation] = useState<'external' | 'local'>('external');
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [inputCost, setInputCost] = useState('');
  const [outputCost, setOutputCost] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [activate, setActivate] = useState<AiProviderRole>('none');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);

  const selectedTemplate = useMemo(
    () => templates.find((template) => template.id === templateId) ?? null,
    [templates, templateId],
  );

  useEffect(() => {
    if (!open) return;
    setFieldErrors({});
    setFormError(null);
    setApiKey('');
    setClearKey(false);
    if (provider) {
      setTemplateId(provider.template_id);
      setName(provider.name);
      setProtocol(provider.protocol === 'anthropic' ? 'anthropic' : 'openai_compatible');
      setBaseUrl(provider.base_url);
      setModel(provider.model);
      setLocation(provider.location === 'local' ? 'local' : 'external');
      setInputCost(formatCostInput(provider.input_cost_per_million));
      setOutputCost(formatCostInput(provider.output_cost_per_million));
      setCurrency(provider.currency || 'USD');
      setActivate('none');
      setAdvancedOpen(
        provider.input_cost_per_million !== null ||
          provider.output_cost_per_million !== null ||
          (provider.currency !== '' && provider.currency !== 'USD'),
      );
    } else {
      setTemplateId(null);
      setName('');
      setProtocol('openai_compatible');
      setBaseUrl('');
      setModel('');
      setLocation('external');
      setInputCost('');
      setOutputCost('');
      setCurrency('USD');
      setActivate('none');
      setAdvancedOpen(false);
    }
    // Reset only when the dialog is opened or its edited provider changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, provider?.id]);

  const hasStoredKey = Boolean(provider?.has_api_key);
  const keyRequired = Boolean(selectedTemplate?.api_key_required);
  const keyRequiredNow = keyRequired && !hasStoredKey;
  const clearKeyAvailable = editing && hasStoredKey && !keyRequired;

  const protocolOptions = useMemo(() => {
    const options: Array<{ value: string; label: string }> = [...AI_PROTOCOL_OPTIONS];
    const extraProtocol = provider?.protocol;
    if (extraProtocol && !options.some((option) => option.value === extraProtocol)) {
      options.push({ value: extraProtocol, label: provider?.protocol_label || extraProtocol });
    }
    return options;
  }, [provider]);

  const saveMutation = useMutation({
    mutationFn: (payload: AiProviderCreatePayload | AiProviderUpdatePayload) => {
      if (provider) {
        return api.patch<AiProviderMutationResponse>(
          `/settings/ai/providers/${provider.id}`,
          payload,
        );
      }
      return api.post<AiProviderMutationResponse>('/settings/ai/providers', payload);
    },
    onSuccess: (response) => {
      invalidateAiQueries(queryClient, workspaceId);
      const saved = response.provider;
      if (editing) {
        toast.success(
          'Провайдер сохранён',
          'Изменения применены ко всем пространствам. Если подключение менялось, проверьте провайдера заново.',
        );
      } else if (saved.is_primary) {
        toast.success('Провайдер добавлен', `«${saved.name}» назначен основным маршрутом.`);
      } else if (saved.is_fallback) {
        toast.success('Провайдер добавлен', `«${saved.name}» назначен резервным маршрутом.`);
      } else {
        toast.success(
          'Провайдер добавлен',
          `«${saved.name}» сохранён без роли. Его можно назначить на маршрут в карточке.`,
        );
      }
      onClose();
    },
    onError: (error) => {
      toast.error('Не удалось сохранить провайдера', getErrorMessage(error));
    },
  });

  const handleClose = () => {
    if (saveMutation.isPending) return;
    onClose();
  };

  const chooseTemplate = (template: AiProviderTemplate) => {
    if (editing) return;
    const draft = templateDraft(template);
    setTemplateId(template.id);
    setName(draft.name);
    setProtocol(draft.protocol);
    setBaseUrl(draft.base_url);
    setModel(draft.model);
    setLocation(draft.location);
    setApiKey('');
    setClearKey(false);
    setFieldErrors({});
    setFormError(null);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (saveMutation.isPending) return;

    const errors: FieldErrors = {};
    if (!editing && !selectedTemplate) {
      errors.template = 'Выберите шаблон провайдера.';
    }

    const cleanName = name.trim();
    if (!cleanName) errors.name = 'Укажите название — оно будет видно только в этом интерфейсе.';

    const cleanBaseUrl = baseUrl.trim();
    if (!cleanBaseUrl) {
      errors.base_url = 'Укажите Base URL API провайдера.';
    } else if (!isValidHttpUrl(cleanBaseUrl)) {
      errors.base_url = 'Укажите корректный URL, начинающийся с http:// или https://.';
    }

    const cleanModel = model.trim();
    if (!cleanModel) errors.model = 'Укажите идентификатор модели.';

    const cleanProtocol = protocol === 'anthropic' ? 'anthropic' : 'openai_compatible';
    const parsedInputCost = parseOptionalCost(inputCost);
    const parsedOutputCost = parseOptionalCost(outputCost);
    if (parsedInputCost.error) errors.input_cost = parsedInputCost.error;
    if (parsedOutputCost.error) errors.output_cost = parsedOutputCost.error;

    const cleanCurrency = currency.trim().toUpperCase();
    if (!/^[A-Za-z]{1,8}$/.test(cleanCurrency)) {
      errors.currency = 'Код валюты состоит из латинских букв, например USD.';
    }

    const newKey = apiKey.trim();
    if (clearKey && newKey) {
      errors.api_key = 'Снимите флажок удаления ключа или оставьте поле пустым.';
    } else if (keyRequiredNow && !newKey) {
      errors.api_key = editing
        ? 'Для этого провайдера API-ключ обязателен — укажите его.'
        : `Для шаблона «${selectedTemplate?.label ?? ''}» укажите API-ключ.`;
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      setFormError('Проверьте отмеченные поля.');
      if (errors.input_cost || errors.output_cost || errors.currency) setAdvancedOpen(true);
      return;
    }
    setFormError(null);

    if (provider) {
      const payload: AiProviderUpdatePayload = {
        name: cleanName,
        protocol: cleanProtocol,
        base_url: cleanBaseUrl,
        model: cleanModel,
        location,
        input_cost_per_million: parsedInputCost.value,
        output_cost_per_million: parsedOutputCost.value,
        currency: cleanCurrency,
      };
      if (clearKey) payload.clear_api_key = true;
      else if (newKey) payload.api_key = newKey;
      // An empty key field is intentionally omitted: the saved key stays untouched.
      saveMutation.mutate(payload);
      return;
    }

    if (!selectedTemplate) return;
    const payload: AiProviderCreatePayload = {
      template_id: selectedTemplate.id,
      name: cleanName,
      protocol: cleanProtocol,
      base_url: cleanBaseUrl,
      model: cleanModel,
      location,
      input_cost_per_million: parsedInputCost.value,
      output_cost_per_million: parsedOutputCost.value,
      currency: cleanCurrency,
      activate,
    };
    if (newKey) payload.api_key = newKey;
    saveMutation.mutate(payload);
  };

  const pending = saveMutation.isPending;
  const infoTemplate = selectedTemplate;
  const infoTitle = infoTemplate?.label ?? provider?.template_label ?? 'Шаблон не найден';
  const infoProtocol = infoTemplate?.protocol_label ?? provider?.protocol_label ?? '';
  const infoDescription =
    infoTemplate?.description ??
    (editing
      ? 'Шаблон, из которого создан провайдер. Параметры подключения можно менять ниже.'
      : '');
  const docsUrl = safeExternalUrl(infoTemplate?.docs_url ?? null);
  const modelSuggestions = infoTemplate?.models ?? [];
  const canSubmit = editing || Boolean(selectedTemplate);

  return (
    <Modal
      open={open}
      onClose={handleClose}
      title={editing ? 'Настроить провайдера' : 'Добавить провайдера ИИ'}
      description={
        editing
          ? 'Изменения применятся ко всем пространствам. Сохранённый API-ключ не показывается.'
          : 'Настройки ИИ общие для всех пространств. Ключ хранится в зашифрованном виде и не показывается после сохранения.'
      }
      size="xl"
      bodyClassName="ai-provider-modal__body"
      footer={
        <>
          <Button variant="secondary" onClick={handleClose} disabled={pending}>
            Отмена
          </Button>
          <Button
            variant="primary"
            type="submit"
            form={formId}
            loading={pending}
            disabled={!canSubmit}
          >
            {editing ? 'Сохранить изменения' : 'Добавить провайдера'}
          </Button>
        </>
      }
    >
      <form id={formId} className="form-stack ai-provider-form" onSubmit={handleSubmit} noValidate>
        {!editing && (
          <section className="ai-template-picker" aria-labelledby="ai-template-picker-title">
            <div className="ai-template-picker__head">
              <div>
                <h3 id="ai-template-picker-title" className="ai-template-picker__title">
                  Выберите шаблон
                </h3>
                <p className="ai-template-picker__desc">
                  Все провайдеры доступны сразу. После выбора адрес, модель и протокол можно изменить
                  вручную.
                </p>
              </div>
              <Badge tone="outline">
                {templates.length} {templates.length === 1 ? 'шаблон' : templates.length < 5 ? 'шаблона' : 'шаблонов'}
              </Badge>
            </div>
            {templates.length === 0 ? (
              <FormError message="Сервер не вернул шаблоны провайдеров. Обновите страницу и попробуйте снова." />
            ) : (
              <div className="ai-template-grid" role="group" aria-label="Шаблон провайдера">
                {templates.map((template, index) => {
                  const selected = template.id === templateId;
                  return (
                    <button
                      key={template.id}
                      type="button"
                      className={cn('ai-template-card', selected && 'is-selected')}
                      aria-pressed={selected}
                      onClick={() => chooseTemplate(template)}
                      data-autofocus={!editing && index === 0 ? true : undefined}
                    >
                      <span className="ai-template-card__top">
                        <span className="ai-template-card__label">{template.label}</span>
                        <Badge tone={template.is_local ? 'green' : 'neutral'}>
                          {template.is_local ? 'Локально' : 'Внешний'}
                        </Badge>
                      </span>
                      <span className="ai-template-card__desc">{template.description}</span>
                      <span className="ai-template-card__meta">{template.protocol_label}</span>
                    </button>
                  );
                })}
              </div>
            )}
            <FormError message={fieldErrors.template} />
          </section>
        )}

        {(editing || selectedTemplate) && (
          <>
            <div className="ai-template-selected">
              <div className="ai-template-selected__copy">
                <div className="ai-template-selected__title">{infoTitle}</div>
                <div className="ai-template-selected__protocol">{infoProtocol}</div>
                {infoDescription && <p className="ai-template-selected__desc">{infoDescription}</p>}
              </div>
              {docsUrl && (
                <a
                  className="text-link"
                  href={docsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <span>Документация</span>
                  <ExternalLink size={13} aria-hidden="true" />
                </a>
              )}
            </div>

            <div className="form-grid form-grid--two">
              <Field label="Название" required error={fieldErrors.name}>
                <input
                  className="input"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  placeholder={infoTemplate?.label ?? 'Например, OpenAI · рабочий'}
                  maxLength={120}
                  autoComplete="off"
                  required
                  data-autofocus={editing ? true : undefined}
                />
              </Field>
              <Field label="Протокол" required error={fieldErrors.protocol}>
                <select
                  className="input"
                  value={protocol}
                  onChange={(event) => setProtocol(event.target.value as AiProviderProtocol)}
                >
                  {protocolOptions.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            <Field
              label="Base URL"
              required
              error={fieldErrors.base_url}
              hint="Адрес API. Для локальных серверов из Docker подойдёт host.docker.internal."
            >
              <input
                className="input"
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
                placeholder={infoTemplate?.base_url || 'https://api.example.com/v1'}
                maxLength={2000}
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                required
              />
            </Field>

            <div className="form-grid form-grid--two">
              <Field
                label="Модель"
                required
                error={fieldErrors.model}
                hint={
                  modelSuggestions.length > 0
                    ? 'Выберите из подсказок или введите идентификатор модели вручную.'
                    : 'Введите идентификатор модели, поддерживаемый вашим endpoint.'
                }
              >
                <input
                  className="input"
                  value={model}
                  onChange={(event) => setModel(event.target.value)}
                  placeholder={infoTemplate?.default_model || 'Например, gpt-4.1-mini'}
                  maxLength={200}
                  autoComplete="off"
                  spellCheck={false}
                  list={datalistId}
                  required
                />
                <datalist id={datalistId}>
                  {modelSuggestions.map((suggestion) => (
                    <option key={suggestion} value={suggestion} />
                  ))}
                </datalist>
              </Field>
              <div className="field">
                <span className="field__label">Расположение модели</span>
                <Segmented<'external' | 'local'>
                  ariaLabel="Где работает модель"
                  value={location}
                  onChange={setLocation}
                  options={[
                    {
                      value: 'external',
                      label: 'Внешний',
                      icon: <Globe2 size={15} aria-hidden="true" />,
                      title: 'Провайдер вне вашего сервера',
                    },
                    {
                      value: 'local',
                      label: 'Локально',
                      icon: <ShieldCheck size={15} aria-hidden="true" />,
                      title: 'Модель работает в вашем контуре',
                    },
                  ]}
                />
                <span className="field__hint">
                  «Локально» не требует разрешения на внешнюю отправку данных.
                </span>
              </div>
            </div>

            <Field
              label={
                <span className="ai-api-key-label">
                  API-ключ
                  {hasStoredKey && (
                    <Badge
                      tone="green"
                      icon={<KeyRound size={11} aria-hidden="true" />}
                    >
                      Ключ сохранён
                    </Badge>
                  )}
                </span>
              }
              required={keyRequiredNow}
              optional={!keyRequired && !hasStoredKey}
              error={fieldErrors.api_key}
              hint={
                hasStoredKey
                  ? 'Ключ уже сохранён — оставьте поле пустым, чтобы не менять.'
                  : keyRequired
                    ? 'Обязателен для выбранного шаблона. Ключ не показывается после сохранения.'
                    : 'Необязателен для этого провайдера. Ключ не показывается после сохранения.'
              }
            >
              <input
                className="input"
                type="password"
                value={apiKey}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  if (clearKey) setClearKey(false);
                }}
                placeholder={
                  hasStoredKey
                    ? 'Оставьте пустым, чтобы не менять'
                    : infoTemplate?.api_key_placeholder || 'sk-...'
                }
                maxLength={12000}
                autoComplete="off"
                spellCheck={false}
                disabled={pending || clearKey}
              />
            </Field>

            {clearKeyAvailable && (
              <label className="check-line ai-clear-key">
                <input
                  type="checkbox"
                  checked={clearKey}
                  onChange={(event) => {
                    setClearKey(event.target.checked);
                    if (event.target.checked) setApiKey('');
                  }}
                  disabled={pending}
                />
                <span>
                  <strong>Удалить сохранённый API-ключ</strong>
                  <span>
                    Провайдер останется в списке, но без ключа. Для шаблонов с обязательным ключом
                    удаление недоступно.
                  </span>
                </span>
              </label>
            )}

            <details
              className="ai-advanced"
              open={advancedOpen}
              onToggle={(event) => setAdvancedOpen(event.currentTarget.open)}
            >
              <summary className="ai-advanced__summary">Стоимость и расчёт стоимости</summary>
              <div className="ai-advanced__body">
                <div className="form-grid form-grid--three">
                  <Field label="Входные токены, за 1 млн" optional error={fieldErrors.input_cost}>
                    <input
                      className="input"
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={100000}
                      step="any"
                      value={inputCost}
                      onChange={(event) => setInputCost(event.target.value)}
                      placeholder="например, 0.15"
                    />
                  </Field>
                  <Field label="Выходные токены, за 1 млн" optional error={fieldErrors.output_cost}>
                    <input
                      className="input"
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={100000}
                      step="any"
                      value={outputCost}
                      onChange={(event) => setOutputCost(event.target.value)}
                      placeholder="например, 0.60"
                    />
                  </Field>
                  <Field label="Валюта" error={fieldErrors.currency}>
                    <input
                      className="input"
                      value={currency}
                      onChange={(event) => setCurrency(event.target.value)}
                      placeholder="USD"
                      maxLength={8}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </Field>
                </div>
                <p className="ai-advanced__hint">
                  Цены за 1 миллион токенов. Необязательны — если не указаны, стоимость в разделе
                  «Расход» не рассчитывается. Валюта — код из латинских букв, например USD.
                </p>
              </div>
            </details>

            {!editing && (
              <div className="field">
                <span className="field__label">Роль после добавления</span>
                <Segmented<AiProviderRole>
                  ariaLabel="Роль нового провайдера"
                  value={activate}
                  onChange={setActivate}
                  options={[
                    {
                      value: 'primary',
                      label: 'Основной',
                      icon: <Star size={14} aria-hidden="true" />,
                    },
                    {
                      value: 'fallback',
                      label: 'Резервный',
                      icon: <ShieldCheck size={14} aria-hidden="true" />,
                    },
                    {
                      value: 'none',
                      label: 'Пока не использовать',
                      icon: <Minus size={14} aria-hidden="true" />,
                    },
                  ]}
                />
                <span className="field__hint">
                  Первый сохранённый провайдер автоматически станет основным, даже если выбрано
                  «Пока не использовать».
                </span>
              </div>
            )}
          </>
        )}

        <FormError
          message={
            formError ??
            (saveMutation.isError ? getErrorMessage(saveMutation.error) : null)
          }
        />
      </form>
    </Modal>
  );
}
