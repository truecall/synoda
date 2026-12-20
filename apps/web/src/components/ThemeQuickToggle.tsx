import { useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../app/ThemeProvider';
import { getErrorMessage } from '../lib/api';
import { cn } from './ui';
import { useToast } from './ToastProvider';

/** One-tap switch between light and dark. The preference is persisted via /settings when signed in. */
export function ThemeQuickToggle({ className }: { className?: string }) {
  const { resolvedTheme, setTheme } = useTheme();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const dark = resolvedTheme === 'dark';
  const label = dark ? 'Включить светлую тему' : 'Включить тёмную тему';
  const Icon = dark ? Sun : Moon;

  const handleClick = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await setTheme(dark ? 'light' : 'dark');
    } catch (error) {
      toast.error('Не удалось сохранить тему', getErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className={cn('icon-btn', className)}
      onClick={handleClick}
      disabled={busy}
      aria-label={label}
      title={label}
    >
      <Icon size={18} aria-hidden="true" />
    </button>
  );
}
