import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Send } from 'lucide-react';
import { useAuth } from '../../app/AuthProvider';
import {
  Button,
  Field,
  FormError,
  Switch,
  cn,
} from '../../components/ui';
import { useToast } from '../../components/ToastProvider';
import { api, getErrorMessage } from '../../lib/api';
import type { SettingsUpdateResponse } from '../../lib/types';
import { applySettingsUpdate } from './settingsUtils';

interface FieldErrors {
  dailyLimit?: string;
  chatId?: string;
}

export function NotificationsSection({ telegramConfigured }: { telegramConfigured: boolean | null }) {
  const { me } = useAuth();
  const settings = me?.settings;
  const queryClient = useQueryClient();
  const toast = useToast();
  const [quietEnabled, setQuietEnabled] = useState(settings?.quiet_hours_enabled ?? false);
  const [quietStart, setQuietStart] = useState(settings?.quiet_hours_start ?? '23:00');
  const [quietEnd, setQuietEnd] = useState(settings?.quiet_hours_end ?? '08:00');
  const [criticalBypass, setCriticalBypass] = useState(settings?.critical_bypass_quiet_hours ?? true);
  const [morningEnabled, setMorningEnabled] = useState(settings?.morning_briefing_enabled ?? false);
  const [morningTime, setMorningTime] = useState(settings?.morning_briefing_time ?? '08:30');
  const [eveningEnabled, setEveningEnabled] = useState(settings?.evening_briefing_enabled ?? false);
  const [eveningTime, setEveningTime] = useState(settings?.evening_briefing_time ?? '19:00');
  const [dailyLimit, setDailyLimit] = useState(String(settings?.daily_notification_limit ?? 20));
  const [telegramChatId, setTelegramChatId] = useState(settings?.telegram_chat_id ?? '');
  const [telegramEnabled, setTelegramEnabled] = useState(settings?.telegram_notifications_enabled ?? false);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!settings) return;
    setQuietEnabled(settings.quiet_hours_enabled);
    setQuietStart(settings.quiet_hours_start);
    setQuietEnd(settings.quiet_hours_end);
    setCriticalBypass(settings.critical_bypass_quiet_hours);
    setMorningEnabled(settings.morning_briefing_enabled);
    setMorningTime(settings.morning_briefing_time);
    setEveningEnabled(settings.evening_briefing_enabled);
    setEveningTime(settings.evening_briefing_time);
    setDailyLimit(String(settings.daily_notification_limit));
    setTelegramChatId(settings.telegram_chat_id ?? '');
    setTelegramEnabled(settings.telegram_notifications_enabled);
  }, [
    settings?.quiet_hours_enabled,
    settings?.quiet_hours_start,
    settings?.quiet_hours_end,
    settings?.critical_bypass_quiet_hours,
    settings?.morning_briefing_enabled,
    settings?.morning_briefing_time,
    settings?.evening_briefing_enabled,
    settings?.evening_briefing_time,
    settings?.daily_notification_limit,
    settings?.telegram_chat_id,
    settings?.telegram_notifications_enabled,
  ]);

  const mutation = useMutation({
    mutationFn: (patch: Record<string, unknown>) =>
      api.patch<SettingsUpdateResponse>('/settings', patch),
    onSuccess: (response) => {
      applySettingsUpdate(queryClient, response);
      toast.success('Настройки уведомлений сохранены');
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const nextErrors: FieldErrors = {};
    const limitNumber = Number(dailyLimit);
    if (!Number.isInteger(limitNumber) || limitNumber < 1 || limitNumber > 200) {
      nextErrors.dailyLimit = 'Укажите целое число от 1 до 200.';
    }
    const chatId = telegramChatId.trim();
    if (chatId && !/^-?\d+$/.test(chatId)) {
      nextErrors.chatId = 'Chat ID состоит только из цифр и может начинаться со знака минус.';
    }
    if (telegramEnabled && !chatId) {
      nextErrors.chatId = 'Укажите Chat ID, чтобы включить уведомления в Telegram.';
    }
    if (!quietStart || !quietEnd || !morningTime || !eveningTime) {
      setLocalError('Заполните время во всех полях расписания в формате ЧЧ:ММ.');
    } else {
      setLocalError(null);
    }
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0 || !quietStart || !quietEnd || !morningTime || !eveningTime) {
      return;
    }
    mutation.mutate({
      quiet_hours_enabled: quietEnabled,
      quiet_hours_start: quietStart,
      quiet_hours_end: quietEnd,
      critical_bypass_quiet_hours: criticalBypass,
      morning_briefing_enabled: morningEnabled,
      morning_briefing_time: morningTime,
      evening_briefing_enabled: eveningEnabled,
      evening_briefing_time: eveningTime,
      daily_notification_limit: limitNumber,
      telegram_chat_id: chatId || null,
      telegram_notifications_enabled: telegramEnabled,
    });
  };

  const telegramKnown = telegramConfigured !== null;
  const telegramReady = telegramConfigured === true;
  const telegramSwitchDisabled =
    !telegramReady && !telegramEnabled ? true : mutation.isPending;

  return (
    <section id="notifications" className="settings-section card" aria-labelledby="settings-notifications-title">
      <div className="settings-section__head">
        <span className="settings-section__index" aria-hidden="true">
          03
        </span>
        <div>
          <h2 id="settings-notifications-title" className="settings-section__title">
            Уведомления
          </h2>
          <p className="settings-section__desc">
            Что и когда SYNODA считает достаточно важным, чтобы отвлечь вас. Критичные события остаются
            приоритетом.
          </p>
        </div>
      </div>
      <div className="settings-section__body">
        <form className="form-stack" onSubmit={handleSubmit}>
          <div className="settings-subblock">
            <h3 className="settings-subblock__title">Тихие часы</h3>
            <Switch
              checked={quietEnabled}
              onChange={setQuietEnabled}
              label="Не беспокоить в тихие часы"
              description="Уведомления в этот интервал подавляются или откладываются до его окончания."
            />
            <div className="form-grid form-grid--two">
              <Field label="Начало тихих часов">
                <input
                  className="input input--time"
                  type="time"
                  value={quietStart}
                  onChange={(event) => setQuietStart(event.target.value)}
                  disabled={!quietEnabled}
                  aria-label="Начало тихих часов"
                />
              </Field>
              <Field label="Окончание тихих часов">
                <input
                  className="input input--time"
                  type="time"
                  value={quietEnd}
                  onChange={(event) => setQuietEnd(event.target.value)}
                  disabled={!quietEnabled}
                  aria-label="Окончание тихих часов"
                />
              </Field>
            </div>
            {quietEnabled && quietStart && quietEnd && quietStart >= quietEnd && (
              <p className="settings-inline-hint">
                Интервал переходит через полночь: тишина с {quietStart} до {quietEnd} следующего дня.
              </p>
            )}
            <Switch
              checked={criticalBypass}
              onChange={setCriticalBypass}
              disabled={!quietEnabled}
              label="Критичные события обходят тишину"
              description="События с приоритетом «Критично» смогут прервать тихие часы."
            />
          </div>

          <div className="settings-subblock">
            <h3 className="settings-subblock__title">Утренняя и вечерняя сводки</h3>
            <div className="briefing-grid">
              <div className="briefing-card">
                <Switch
                  checked={morningEnabled}
                  onChange={setMorningEnabled}
                  label="Утренняя сводка"
                  description="Короткий обзор на старте дня."
                />
                <label className="briefing-time">
                  <span className="briefing-time__label">Время</span>
                  <input
                    className="input input--time"
                    type="time"
                    value={morningTime}
                    onChange={(event) => setMorningTime(event.target.value)}
                    disabled={!morningEnabled}
                    aria-label="Время утренней сводки"
                  />
                </label>
              </div>
              <div className="briefing-card">
                <Switch
                  checked={eveningEnabled}
                  onChange={setEveningEnabled}
                  label="Вечерняя сводка"
                  description="Итоги дня и что важно не забыть завтра."
                />
                <label className="briefing-time">
                  <span className="briefing-time__label">Время</span>
                  <input
                    className="input input--time"
                    type="time"
                    value={eveningTime}
                    onChange={(event) => setEveningTime(event.target.value)}
                    disabled={!eveningEnabled}
                    aria-label="Время вечерней сводки"
                  />
                </label>
              </div>
            </div>
          </div>

          <div className="settings-subblock">
            <h3 className="settings-subblock__title">Лимит и Telegram</h3>
            <div className="form-grid form-grid--two">
              <Field
                label="Дневной лимит уведомлений"
                hint="Сколько уведомлений в сутки SYNODA может отправить в каналы. От 1 до 200."
                error={fieldErrors.dailyLimit}
              >
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={200}
                  step={1}
                  value={dailyLimit}
                  onChange={(event) => setDailyLimit(event.target.value)}
                  aria-label="Дневной лимит уведомлений"
                />
              </Field>
              <Field
                label="Chat ID Telegram"
                hint="Числовой идентификатор личного чата или группы. Можно сохранить до включения бота."
                error={fieldErrors.chatId}
              >
                <input
                  className="input"
                  value={telegramChatId}
                  onChange={(event) => setTelegramChatId(event.target.value)}
                  placeholder="Например, 123456789 или -100…"
                  maxLength={64}
                  inputMode="numeric"
                  autoComplete="off"
                />
              </Field>
            </div>

            <div className="telegram-grid">
              <div
                className={cn(
                  'telegram-status',
                  telegramReady ? 'telegram-status--ok' : telegramKnown ? 'telegram-status--warn' : 'telegram-status--unknown',
                )}
              >
                <span className="telegram-status__icon" aria-hidden="true">
                  {telegramReady ? <CheckCircle2 size={18} /> : telegramKnown ? <AlertTriangle size={18} /> : <Send size={18} />}
                </span>
                <div>
                  <div className="telegram-status__title">
                    {telegramReady
                      ? 'Telegram-бот подключён'
                      : telegramKnown
                        ? 'Telegram-бот пока не подключён'
                        : 'Статус Telegram-бота недоступен'}
                  </div>
                  <p>
                    {telegramReady
                      ? 'Бот из раздела «Интеграции → Telegram · бот» готов отправлять уведомления. Укажите Chat ID и включите доставку.'
                      : telegramKnown
                        ? 'Подключите бота в разделе «Интеграции → Telegram · бот» — понадобится токен от @BotFather. После подключения укажите Chat ID и включите уведомления здесь; доступ к серверу не нужен. Chat ID можно сохранить заранее.'
                        : 'Выберите рабочее пространство или обновите страницу, чтобы проверить, подключён ли Telegram-бот.'}
                  </p>
                  {telegramKnown && !telegramReady && (
                    <Link to="/integrations" className="text-link telegram-status__link">
                      <span>Перейти к «Интеграции → Telegram · бот»</span>
                    </Link>
                  )}
                </div>
              </div>
              <Switch
                checked={telegramEnabled}
                onChange={setTelegramEnabled}
                disabled={telegramSwitchDisabled}
                label="Уведомления в Telegram"
                description={
                  telegramReady
                    ? 'Дублировать важные уведомления в Telegram.'
                    : telegramKnown
                      ? 'Сначала подключите Telegram-бота в разделе «Интеграции».'
                      : 'Ожидаем статус интеграции Telegram.'
                }
              />
            </div>
          </div>

          <FormError message={localError} />
          <FormError message={mutation.isError ? getErrorMessage(mutation.error) : null} />
          <div className="settings-actions">
            <span className="settings-actions__hint">
              Настройки применяются к будущим уведомлениям и сводкам.
            </span>
            <Button variant="primary" type="submit" loading={mutation.isPending}>
              Сохранить уведомления
            </Button>
          </div>
        </form>
      </div>
    </section>
  );
}
