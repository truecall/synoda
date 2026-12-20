import { useEffect, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { UserRound } from 'lucide-react';
import { useAuth } from '../../app/AuthProvider';
import { Button, Field, FormError, cn } from '../../components/ui';
import { useToast } from '../../components/ToastProvider';
import { api, getErrorMessage } from '../../lib/api';
import type { SettingsUpdateResponse } from '../../lib/types';
import { TIMEZONES, applySettingsUpdate } from './settingsUtils';
import { useQueryClient } from '@tanstack/react-query';

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'S';
  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

export function ProfileSection() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [displayName, setDisplayName] = useState(user?.display_name ?? '');
  const [timezone, setTimezone] = useState(user?.timezone ?? 'UTC');
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setDisplayName(user?.display_name ?? '');
    setTimezone(user?.timezone ?? 'UTC');
  }, [user?.display_name, user?.timezone]);

  const mutation = useMutation({
    mutationFn: (patch: { display_name: string; timezone: string }) =>
      api.patch<SettingsUpdateResponse>('/settings', patch),
    onSuccess: (response) => {
      applySettingsUpdate(queryClient, response);
      toast.success('Профиль обновлён', 'Приветствие и время будут считаться по новым настройкам.');
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!displayName.trim()) {
      setLocalError('Имя не должно быть пустым — оно используется в приветствии.');
      return;
    }
    if (!timezone) {
      setLocalError('Выберите часовой пояс.');
      return;
    }
    setLocalError(null);
    mutation.mutate({ display_name: displayName.trim(), timezone });
  };

  const currentTimezoneKnown = TIMEZONES.some((item) => item.value === timezone);

  return (
    <section id="profile" className="settings-section card" aria-labelledby="settings-profile-title">
      <div className="settings-section__head">
        <span className="settings-section__index" aria-hidden="true">
          01
        </span>
        <div>
          <h2 id="settings-profile-title" className="settings-section__title">
            Профиль
          </h2>
          <p className="settings-section__desc">
            Как SYNODA обращается к вам и в каком часовом поясе показывает время и даты.
          </p>
        </div>
      </div>
      <div className="settings-section__body">
        <div className="profile-summary">
          <span className="avatar avatar--lg" aria-hidden="true">
            {initialsOf(user?.display_name || '')}
          </span>
          <div className="profile-summary__copy">
            <strong>{user?.display_name || 'Без имени'}</strong>
            <span>{user?.email}</span>
          </div>
          <span className="profile-summary__tag">
            <UserRound size={13} aria-hidden="true" />
            Email для входа изменить нельзя
          </span>
        </div>

        <form className="form-stack" onSubmit={handleSubmit}>
          <div className="form-grid form-grid--two">
            <Field label="Отображаемое имя" required>
              <input
                className="input"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                maxLength={200}
                placeholder="Как к вам обращаться"
                autoComplete="name"
                required
              />
            </Field>
            <Field
              label="Часовой пояс"
              required
              hint="Используется для ленты, календаря, задач, сводок и тихих часов."
            >
              <select
                className={cn('input')}
                value={timezone}
                onChange={(event) => setTimezone(event.target.value)}
                required
              >
                {!currentTimezoneKnown && <option value={timezone}>{timezone} · текущий пояс</option>}
                {TIMEZONES.map((item) => (
                  <option key={item.value} value={item.value}>
                    {item.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <FormError message={localError} />
          <FormError message={mutation.isError ? getErrorMessage(mutation.error) : null} />
          <div className="settings-actions">
            <span className="settings-actions__hint">
              Часовой пояс определяет, что считается «сегодня» и «просрочено».
            </span>
            <Button variant="primary" type="submit" loading={mutation.isPending}>
              Сохранить профиль
            </Button>
          </div>
        </form>
      </div>
    </section>
  );
}
