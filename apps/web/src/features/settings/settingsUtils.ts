import type { QueryClient } from '@tanstack/react-query';
import type { MeResponse, SettingsUpdateResponse } from '../../lib/types';

export const TIMEZONES: Array<{ value: string; label: string }> = [
  { value: 'UTC', label: 'UTC · всемирное координированное время' },
  { value: 'Europe/Kaliningrad', label: 'Калининград (UTC+2)' },
  { value: 'Europe/Moscow', label: 'Москва (UTC+3)' },
  { value: 'Europe/Samara', label: 'Самара (UTC+4)' },
  { value: 'Asia/Yekaterinburg', label: 'Екатеринбург (UTC+5)' },
  { value: 'Asia/Omsk', label: 'Омск (UTC+6)' },
  { value: 'Asia/Novosibirsk', label: 'Новосибирск (UTC+7)' },
  { value: 'Asia/Krasnoyarsk', label: 'Красноярск (UTC+7)' },
  { value: 'Asia/Irkutsk', label: 'Иркутск (UTC+8)' },
  { value: 'Asia/Yakutsk', label: 'Якутск (UTC+9)' },
  { value: 'Asia/Vladivostok', label: 'Владивосток (UTC+10)' },
  { value: 'Asia/Magadan', label: 'Магадан (UTC+11)' },
  { value: 'Asia/Kamchatka', label: 'Камчатка (UTC+12)' },
  { value: 'Europe/Minsk', label: 'Минск (UTC+3)' },
  { value: 'Europe/Kyiv', label: 'Киев (UTC+2/3)' },
  { value: 'Asia/Almaty', label: 'Алматы (UTC+5)' },
  { value: 'Asia/Tashkent', label: 'Ташкент (UTC+5)' },
  { value: 'Asia/Bishkek', label: 'Бишкек (UTC+6)' },
  { value: 'Asia/Yerevan', label: 'Ереван (UTC+4)' },
  { value: 'Asia/Tbilisi', label: 'Тбилиси (UTC+4)' },
  { value: 'Asia/Baku', label: 'Баку (UTC+4)' },
  { value: 'Europe/Belgrade', label: 'Белград (UTC+1/2)' },
  { value: 'Europe/Istanbul', label: 'Стамбул (UTC+3)' },
  { value: 'Asia/Dubai', label: 'Дубай (UTC+4)' },
  { value: 'Asia/Bangkok', label: 'Бангкок (UTC+7)' },
  { value: 'Asia/Shanghai', label: 'Шанхай (UTC+8)' },
  { value: 'Asia/Tokyo', label: 'Токио (UTC+9)' },
  { value: 'Europe/London', label: 'Лондон (UTC+0/1)' },
  { value: 'Europe/Berlin', label: 'Берлин (UTC+1/2)' },
  { value: 'Europe/Paris', label: 'Париж (UTC+1/2)' },
  { value: 'America/New_York', label: 'Нью-Йорк (UTC−5/−4)' },
  { value: 'America/Chicago', label: 'Чикаго (UTC−6/−5)' },
  { value: 'America/Denver', label: 'Денвер (UTC−7/−6)' },
  { value: 'America/Los_Angeles', label: 'Лос-Анджелес (UTC−8/−7)' },
  { value: 'America/Toronto', label: 'Торонто (UTC−5/−4)' },
  { value: 'Australia/Sydney', label: 'Сидней (UTC+10/+11)' },
];

/**
 * Applies a PATCH /settings response to the auth cache immediately, then asks
 * React Query to refresh /me and workspace/settings-dependent data in the background.
 */
export function applySettingsUpdate(queryClient: QueryClient, response: SettingsUpdateResponse): void {
  queryClient.setQueryData<MeResponse | null>(['me'], (old) =>
    old
      ? {
          ...old,
          user: response.user,
          settings: response.settings,
          ai: response.ai ?? old.ai,
        }
      : old,
  );
  void queryClient.invalidateQueries({ queryKey: ['me'] });
  void queryClient.invalidateQueries({ queryKey: ['models'] });
  void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  void queryClient.invalidateQueries({ queryKey: ['weather'] });
}

export function formatNumber(value: number): string {
  try {
    return new Intl.NumberFormat('ru-RU').format(value);
  } catch {
    return String(value);
  }
}

export function formatCost(value: number | null | undefined, currency: string | null | undefined): string {
  if (value === null || value === undefined) return '—';
  const currencyLabel = currency || 'USD';
  const digits = Math.abs(value) >= 1 ? 2 : 4;
  return `${new Intl.NumberFormat('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: digits }).format(value)} ${currencyLabel}`;
}
