import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CloudSun, MapPin } from 'lucide-react';
import { useAuth } from '../../app/AuthProvider';
import { Button, Field, FormError, Switch } from '../../components/ui';
import { useToast } from '../../components/ToastProvider';
import { api, getErrorMessage } from '../../lib/api';
import type { SettingsUpdateResponse } from '../../lib/types';
import { applySettingsUpdate } from './settingsUtils';

export function WeatherSection() {
  const { me } = useAuth();
  const settings = me?.settings;
  const queryClient = useQueryClient();
  const toast = useToast();
  const [enabled, setEnabled] = useState(settings?.weather_enabled ?? false);
  const [city, setCity] = useState(settings?.weather_city ?? '');
  const [latitude, setLatitude] = useState(
    settings?.weather_latitude !== null && settings?.weather_latitude !== undefined
      ? String(settings.weather_latitude)
      : '',
  );
  const [longitude, setLongitude] = useState(
    settings?.weather_longitude !== null && settings?.weather_longitude !== undefined
      ? String(settings.weather_longitude)
      : '',
  );
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (!settings) return;
    setEnabled(settings.weather_enabled);
    setCity(settings.weather_city);
    setLatitude(
      settings.weather_latitude !== null && settings.weather_latitude !== undefined
        ? String(settings.weather_latitude)
        : '',
    );
    setLongitude(
      settings.weather_longitude !== null && settings.weather_longitude !== undefined
        ? String(settings.weather_longitude)
        : '',
    );
  }, [
    settings?.weather_enabled,
    settings?.weather_city,
    settings?.weather_latitude,
    settings?.weather_longitude,
  ]);

  const mutation = useMutation({
    mutationFn: (patch: Record<string, unknown>) =>
      api.patch<SettingsUpdateResponse>('/settings', patch),
    onSuccess: (response) => {
      applySettingsUpdate(queryClient, response);
      toast.success('Настройки погоды сохранены');
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const latTrim = latitude.trim().replace(',', '.');
    const lonTrim = longitude.trim().replace(',', '.');
    let error: string | null = null;
    let latValue: number | null = null;
    let lonValue: number | null = null;

    if ((latTrim === '') !== (lonTrim === '')) {
      error = 'Широта и долгота должны быть указаны вместе — или обе оставлены пустыми.';
    } else if (latTrim !== '' && lonTrim !== '') {
      latValue = Number(latTrim);
      lonValue = Number(lonTrim);
      if (!Number.isFinite(latValue) || latValue < -90 || latValue > 90) {
        error = 'Широта должна быть числом от −90 до 90.';
      } else if (!Number.isFinite(lonValue) || lonValue < -180 || lonValue > 180) {
        error = 'Долгота должна быть числом от −180 до 180.';
      }
    }
    if (!error && enabled && (latValue === null || lonValue === null)) {
      error = 'Для включения погоды укажите широту и долготу — например, 56.8389 и 60.6057 для Екатеринбурга.';
    }
    setLocalError(error);
    if (error) return;
    mutation.mutate({
      weather_enabled: enabled,
      weather_city: city.trim(),
      weather_latitude: latValue,
      weather_longitude: lonValue,
    });
  };

  return (
    <section id="weather" className="settings-section card" aria-labelledby="settings-weather-title">
      <div className="settings-section__head">
        <span className="settings-section__index" aria-hidden="true">
          04
        </span>
        <div>
          <h2 id="settings-weather-title" className="settings-section__title">
            Погода
          </h2>
          <p className="settings-section__desc">
            Необязательный погодный блок на главной. Координаты вы задаёте вручную — браузер не запрашивает
            геолокацию.
          </p>
        </div>
      </div>
      <div className="settings-section__body">
        <form className="form-stack" onSubmit={handleSubmit}>
          <div className="weather-toggle-row">
            <span className="weather-toggle-row__icon" aria-hidden="true">
              <CloudSun size={22} />
            </span>
            <Switch
              checked={enabled}
              onChange={setEnabled}
              label="Показывать погоду на главной"
              description="Если выключено или координаты не заданы, погодный блок не появляется. Прогноз получает backend, а не браузер."
            />
          </div>

          <div className="form-grid form-grid--weather">
            <Field label="Город" optional hint="Подпись для блока погоды. Например, «Екатеринбург».">
              <input
                className="input"
                value={city}
                onChange={(event) => setCity(event.target.value)}
                placeholder="Екатеринбург"
                maxLength={120}
                autoComplete="address-level2"
              />
            </Field>
            <Field label="Широта" optional hint="От −90 до 90.">
              <input
                className="input"
                type="number"
                inputMode="decimal"
                step="any"
                min={-90}
                max={90}
                value={latitude}
                onChange={(event) => setLatitude(event.target.value)}
                placeholder="56.8389"
                aria-label="Широта"
              />
            </Field>
            <Field label="Долгота" optional hint="От −180 до 180.">
              <input
                className="input"
                type="number"
                inputMode="decimal"
                step="any"
                min={-180}
                max={180}
                value={longitude}
                onChange={(event) => setLongitude(event.target.value)}
                placeholder="60.6057"
                aria-label="Долгота"
              />
            </Field>
          </div>

          <div className="weather-example">
            <MapPin size={15} aria-hidden="true" />
            <span>
              Пример для Екатеринбурга: широта <code>56.8389</code>, долгота <code>60.6057</code>. Координаты
              можно уточнить в любом картографическом сервисе.
            </span>
          </div>

          <FormError message={localError} />
          <FormError message={mutation.isError ? getErrorMessage(mutation.error) : null} />
          <div className="settings-actions">
            <span className="settings-actions__hint">
              Изменения появятся на главной после сохранения.
            </span>
            <Button variant="primary" type="submit" loading={mutation.isPending}>
              Сохранить погоду
            </Button>
          </div>
        </form>
      </div>
    </section>
  );
}
