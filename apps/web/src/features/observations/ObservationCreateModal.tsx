import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Bell, ListFilter } from 'lucide-react';
import { Modal } from '../../components/Modal';
import {
  Button,
  Field,
  FormError,
  Segmented,
  Switch,
  cn,
} from '../../components/ui';
import { useToast } from '../../components/ToastProvider';
import { api, getErrorMessage } from '../../lib/api';
import { localInputToIso } from '../../lib/dates';
import {
  CONNECTOR_OPTIONS,
  EVENT_TYPE_OPTIONS,
  connectorLabel,
  eventTypeLabel,
} from '../../lib/labels';
import type { Observation } from '../../lib/types';

interface ObservationErrors {
  title?: string;
  criteria?: string;
  cooldown?: string;
  expires?: string;
}

function parseKeywords(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(',')) {
    const word = part.trim();
    if (!word) continue;
    const key = word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(word);
  }
  return result;
}

/**
 * Creates an observation: a standing task for SYNODA to watch event keywords,
 * event types and sources, with cooldown, optional expiry and notifications.
 */
export function ObservationCreateModal({
  open,
  workspaceId,
  timeZone,
  onClose,
}: {
  open: boolean;
  workspaceId: string;
  timeZone: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [keywordsRaw, setKeywordsRaw] = useState('');
  const [eventTypes, setEventTypes] = useState<string[]>([]);
  const [sources, setSources] = useState<string[]>([]);
  const [match, setMatch] = useState<'any' | 'all'>('any');
  const [cooldown, setCooldown] = useState('30');
  const [expiresLocal, setExpiresLocal] = useState('');
  const [notify, setNotify] = useState(true);
  const [errors, setErrors] = useState<ObservationErrors>({});

  useEffect(() => {
    if (!open) return;
    setTitle('');
    setDescription('');
    setKeywordsRaw('');
    setEventTypes([]);
    setSources([]);
    setMatch('any');
    setCooldown('30');
    setExpiresLocal('');
    setNotify(true);
    setErrors({});
  }, [open]);

  const createMutation = useMutation({
    mutationFn: (payload: Record<string, unknown>) =>
      api.post<{ observation: Observation }>('/observations', payload),
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['observations', workspaceId] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', workspaceId] }),
      ]);
      toast.success('Наблюдение создано', 'SYNODA начнёт следить за совпадениями в потоке событий.');
      onClose();
    },
  });

  const toggleValue = (list: string[], value: string, setter: (next: string[]) => void) => {
    setter(list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const nextErrors: ObservationErrors = {};
    const cleanTitle = title.trim();
    if (!cleanTitle) nextErrors.title = 'Дайте наблюдению понятное название.';
    const keywords = parseKeywords(keywordsRaw);
    if (keywords.length === 0 && eventTypes.length === 0) {
      nextErrors.criteria = 'Добавьте хотя бы одно ключевое слово или выберите тип события.';
    }
    if (keywords.length > 30) nextErrors.criteria = 'Можно добавить не больше 30 ключевых слов.';
    const cooldownNumber = Number(cooldown);
    if (!Number.isFinite(cooldownNumber) || !Number.isInteger(cooldownNumber) || cooldownNumber < 0 || cooldownNumber > 10080) {
      nextErrors.cooldown = 'Укажите целое число от 0 до 10 080 минут.';
    }
    let expiresIso: string | undefined;
    if (expiresLocal.trim()) {
      const parsed = localInputToIso(expiresLocal, timeZone);
      if (!parsed) nextErrors.expires = 'Не удалось разобрать дату и время.';
      else if (new Date(parsed).getTime() <= Date.now()) nextErrors.expires = 'Срок действия должен быть в будущем.';
      else expiresIso = parsed;
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    createMutation.mutate({
      workspace_id: workspaceId,
      title: cleanTitle,
      description: description.trim(),
      keywords,
      event_types: eventTypes,
      sources,
      match,
      cooldown_minutes: cooldownNumber,
      notify,
      ...(expiresIso ? { expires_at: expiresIso } : {}),
    });
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!createMutation.isPending) onClose();
      }}
      title="Новое наблюдение"
      description="Постоянный вопрос к потоку событий. SYNODA сообщит, когда условия совпадут."
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={createMutation.isPending}>
            Отмена
          </Button>
          <Button variant="primary" type="submit" form="observation-create-form" loading={createMutation.isPending}>
            Создать наблюдение
          </Button>
        </>
      }
    >
      <form id="observation-create-form" className="form-stack" onSubmit={handleSubmit}>
        <Field label="Название" required error={errors.title}>
          <input
            className="input"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Например, «Жду ответ по переносу серверов»"
            maxLength={200}
            required
            data-autofocus
          />
        </Field>

        <Field label="Описание" optional>
          <textarea
            className={cn('input', 'textarea', 'textarea--compact')}
            rows={2}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Зачем следим и что считается важным"
            maxLength={2000}
          />
        </Field>

        <Field
          label="Ключевые слова"
          optional
          hint="Через запятую. SYNODA ищет эти слова в теме и тексте событий."
          error={errors.criteria}
        >
          <input
            className="input"
            value={keywordsRaw}
            onChange={(event) => setKeywordsRaw(event.target.value)}
            placeholder="сервер, перенос, договор"
            autoComplete="off"
          />
        </Field>

        <fieldset className="fieldset">
          <legend className="field__label">Типы событий</legend>
          <div className="check-grid">
            {EVENT_TYPE_OPTIONS.map((type) => {
              const checked = eventTypes.includes(type);
              return (
                <label className={cn('check-card', checked && 'is-checked')} key={type}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleValue(eventTypes, type, setEventTypes)}
                  />
                  <span className="check-card__copy">
                    <span className="check-card__label">{eventTypeLabel(type)}</span>
                    <code className="check-card__code">{type}</code>
                  </span>
                </label>
              );
            })}
          </div>
          <span className="field__hint">Можно не выбирать — тогда наблюдение будет реагировать на любые типы событий.</span>
        </fieldset>

        <fieldset className="fieldset">
          <legend className="field__label">Источники</legend>
          <div className="check-grid check-grid--sources">
            {CONNECTOR_OPTIONS.map((source) => {
              const checked = sources.includes(source);
              return (
                <label className={cn('check-card check-card--compact', checked && 'is-checked')} key={source}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleValue(sources, source, setSources)}
                  />
                  <span className="check-card__label">{connectorLabel(source)}</span>
                </label>
              );
            })}
          </div>
          <span className="field__hint">Если ничего не выбрано, наблюдение охватывает все источники пространства.</span>
        </fieldset>

        <div className="form-grid form-grid--two">
          <div className="field">
            <span className="field__label">Совпадение условий</span>
            <Segmented
              ariaLabel="Как совмещать условия"
              value={match}
              onChange={(value) => setMatch(value)}
              options={[
                { value: 'any', label: 'Любое из условий' },
                { value: 'all', label: 'Все условия' },
              ]}
            />
          </div>
          <Field
            label="Пауза между совпадениями"
            hint="0–10 080 минут. Ограничивает частоту срабатываний."
            error={errors.cooldown}
          >
            <div className="input-affix">
              <input
                className="input"
                type="number"
                min={0}
                max={10080}
                step={1}
                value={cooldown}
                onChange={(event) => setCooldown(event.target.value)}
                aria-label="Пауза между совпадениями в минутах"
              />
              <span>мин</span>
            </div>
          </Field>
        </div>

        <Field
          label="Действует до"
          optional
          hint={`В вашем часовом поясе · ${timeZone}. Без даты наблюдение не истекает.`}
          error={errors.expires}
        >
          <input
            className="input"
            type="datetime-local"
            value={expiresLocal}
            onChange={(event) => setExpiresLocal(event.target.value)}
          />
        </Field>

        <Switch
          checked={notify}
          onChange={setNotify}
          label={
            <span className="switch-label-inline">
              <Bell size={15} aria-hidden="true" />
              Уведомлять о совпадениях
            </span>
          }
          description="Если выключить, наблюдение будет только фиксировать совпадения в журнале и счётчике."
        />

        <div className="observation-form-note">
          <ListFilter size={15} aria-hidden="true" />
          <span>
            Наблюдение не выполняет действий и не отправляет писем — только замечает совпадения и сообщает вам.
          </span>
        </div>

        <FormError message={createMutation.isError ? getErrorMessage(createMutation.error) : null} />
      </form>
    </Modal>
  );
}
