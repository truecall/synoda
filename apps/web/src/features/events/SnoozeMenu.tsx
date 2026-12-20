import { useRef, useState } from 'react';
import { Clock3, MoreHorizontal } from 'lucide-react';
import { useAuth } from '../../app/AuthProvider';
import { getSnoozeOptions, safeTimeZone } from '../../lib/dates';
import { useDismissable } from '../../lib/hooks';
import { cn } from '../../components/ui';

/**
 * Small popover menu with computed snooze timestamps. Reused on inbox cards and
 * in the event drawer (variant="icon" on cards, variant="button" in the drawer).
 */
export function SnoozeMenu({
  onSelect,
  disabled = false,
  variant = 'icon',
  placement = 'down',
  className,
}: {
  onSelect: (untilIso: string) => void;
  disabled?: boolean;
  variant?: 'icon' | 'button';
  placement?: 'down' | 'up';
  className?: string;
}) {
  const { user } = useAuth();
  const tz = safeTimeZone(user?.timezone);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  useDismissable(open, wrapRef, () => setOpen(false));
  const options = getSnoozeOptions(new Date(), tz);

  return (
    <div className={cn('snooze-wrap', className)} ref={wrapRef}>
      {variant === 'icon' ? (
        <button
          type="button"
          className="icon-btn icon-btn--sm event-card__action"
          onClick={() => setOpen((value) => !value)}
          aria-label="Отложить событие"
          title="Отложить"
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
        >
          <Clock3 size={16} aria-hidden="true" />
        </button>
      ) : (
        <button
          type="button"
          className="btn btn--secondary btn--md"
          onClick={() => setOpen((value) => !value)}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          title="Отложить событие"
        >
          <Clock3 size={16} aria-hidden="true" />
          <span className="btn__label">Отложить</span>
          <MoreHorizontal size={15} aria-hidden="true" />
        </button>
      )}
      {open && (
        <div
          className={cn('popover snooze-menu', placement === 'up' && 'snooze-menu--up')}
          role="menu"
          aria-label="Когда напомнить"
        >
          <div className="snooze-menu__title">Напомнить позже</div>
          {options.map((option) => (
            <button
              key={option.id}
              type="button"
              role="menuitem"
              className="menu-item snooze-menu__item"
              disabled={option.disabled}
              onClick={() => {
                setOpen(false);
                onSelect(option.until);
              }}
            >
              <span>{option.label}</span>
              <span className="snooze-menu__hint">{option.hint}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
