import { useState, type ReactNode } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import { useTheme } from '../../app/ThemeProvider';
import { Segmented } from '../../components/ui';
import { useToast } from '../../components/ToastProvider';
import { getErrorMessage } from '../../lib/api';
import type { ThemePreference } from '../../lib/types';

const THEME_OPTIONS: Array<{
  value: ThemePreference;
  label: string;
  icon: ReactNode;
  title: string;
}> = [
  {
    value: 'system',
    label: 'Системная',
    icon: <Monitor size={15} aria-hidden="true" />,
    title: 'Следовать теме устройства',
  },
  {
    value: 'light',
    label: 'Светлая',
    icon: <Sun size={15} aria-hidden="true" />,
    title: 'Тёплая бумажная тема',
  },
  {
    value: 'dark',
    label: 'Тёмная',
    icon: <Moon size={15} aria-hidden="true" />,
    title: 'Глубокая лесная тема',
  },
];

export function AppearanceSection() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const toast = useToast();
  const [busy, setBusy] = useState<ThemePreference | null>(null);

  const handleChange = async (next: ThemePreference) => {
    if (next === theme || busy) return;
    setBusy(next);
    try {
      await setTheme(next);
      toast.success(
        'Оформление обновлено',
        next === 'system'
          ? `Тема следует настройкам устройства — сейчас ${resolvedTheme === 'dark' ? 'тёмная' : 'светлая'}.`
          : next === 'dark'
            ? 'Включена тёмная тема.'
            : 'Включена светлая тема.',
      );
    } catch (error) {
      toast.error('Не удалось сохранить тему', getErrorMessage(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section id="appearance" className="settings-section card" aria-labelledby="settings-appearance-title">
      <div className="settings-section__head">
        <span className="settings-section__index" aria-hidden="true">
          02
        </span>
        <div>
          <h2 id="settings-appearance-title" className="settings-section__title">
            Оформление
          </h2>
          <p className="settings-section__desc">
            Тема применяется сразу и сохраняется в профиле. На экране входа используется последний выбранный
            вариант.
          </p>
        </div>
      </div>
      <div className="settings-section__body">
        <div className="appearance-row">
          <div className="appearance-row__copy">
            <div className="appearance-row__label">Тема интерфейса</div>
            <p>
              Сейчас активна <strong>{resolvedTheme === 'dark' ? 'тёмная' : 'светлая'}</strong> тема
              {theme === 'system' ? ' — по настройкам устройства.' : '.'}
            </p>
          </div>
          <Segmented<ThemePreference>
            ariaLabel="Тема интерфейса"
            value={theme}
            onChange={(next) => void handleChange(next)}
            options={THEME_OPTIONS.map((option) => ({
              ...option,
              disabled: busy !== null && busy !== option.value,
            }))}
          />
        </div>
        <div className="theme-preview-row" aria-hidden="true">
          <div className="theme-preview theme-preview--paper">
            <span className="theme-preview__sun" />
            <span className="theme-preview__line theme-preview__line--wide" />
            <span className="theme-preview__line" />
            <span className="theme-preview__line theme-preview__line--short" />
          </div>
          <div className="theme-preview theme-preview--ink">
            <span className="theme-preview__sun" />
            <span className="theme-preview__line theme-preview__line--wide" />
            <span className="theme-preview__line" />
            <span className="theme-preview__line theme-preview__line--short" />
          </div>
          <div className="appearance-note">
            <Monitor size={15} aria-hidden="true" />
            <span>
              «Системная» автоматически переключается между светлой и тёмной вслед за настройками устройства
              или операционной системы.
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
