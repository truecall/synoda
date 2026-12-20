import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, LogOut, Settings } from 'lucide-react';
import { useDismissable } from '../lib/hooks';
import { cn } from '../components/ui';
import { useAuth } from './AuthProvider';

export function initialsOf(name: string | null | undefined): string {
  const text = (name ?? '').trim();
  if (!text) return 'S';
  const parts = text.split(/\s+/).filter(Boolean);
  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

/** Topbar user dropdown: settings link and logout. */
export function UserMenu() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  useDismissable(open, wrapRef, () => setOpen(false));

  if (!user) return null;

  const goSettings = () => {
    setOpen(false);
    navigate('/settings');
  };

  const handleLogout = async () => {
    if (busy) return;
    setBusy(true);
    setOpen(false);
    await logout();
    setBusy(false);
    navigate('/login', { replace: true });
  };

  return (
    <div className="user-menu-wrap" ref={wrapRef}>
      <button
        type="button"
        className="user-menu-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        aria-label="Меню профиля"
        title="Меню профиля"
      >
        <span className="avatar avatar--sm" aria-hidden="true">
          {initialsOf(user.display_name)}
        </span>
        <span className="user-menu-trigger__name">{user.display_name || user.email}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>

      {open && (
        <div className="popover user-menu" role="menu" aria-label="Профиль">
          <div className="user-menu__head">
            <span className="avatar" aria-hidden="true">
              {initialsOf(user.display_name)}
            </span>
            <div className="user-menu__identity">
              <div className="user-menu__name">{user.display_name || 'Без имени'}</div>
              <div className="user-menu__email">{user.email}</div>
            </div>
          </div>
          <div className="popover__divider" />
          <button type="button" role="menuitem" className="menu-item" onClick={goSettings}>
            <Settings size={16} aria-hidden="true" />
            <span>Настройки профиля</span>
          </button>
          <div className="popover__divider" />
          <button
            type="button"
            role="menuitem"
            className={cn('menu-item', 'menu-item--danger')}
            onClick={handleLogout}
            disabled={busy}
          >
            <LogOut size={16} aria-hidden="true" />
            <span>{busy ? 'Выходим…' : 'Выйти из аккаунта'}</span>
          </button>
        </div>
      )}
    </div>
  );
}
