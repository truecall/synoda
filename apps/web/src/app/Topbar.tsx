import { useLocation } from 'react-router-dom';
import { Briefcase, Layers, Menu, Search, UserRound } from 'lucide-react';
import { ThemeQuickToggle } from '../components/ThemeQuickToggle';
import { NotificationsBell } from '../features/notifications/NotificationsBell';
import { pageMeta } from './pageMeta';
import { UserMenu } from './UserMenu';
import { useWorkspace } from './WorkspaceProvider';

export function Topbar({
  onOpenMenu,
  onOpenSearch,
}: {
  onOpenMenu: () => void;
  onOpenSearch: () => void;
}) {
  const location = useLocation();
  const meta = pageMeta(location.pathname);
  const { currentWorkspace } = useWorkspace();
  const WorkspaceIcon = currentWorkspace?.kind === 'personal' ? UserRound : currentWorkspace ? Briefcase : Layers;

  return (
    <header className="topbar">
      <button
        type="button"
        className="icon-btn topbar__menu"
        onClick={onOpenMenu}
        aria-label="Открыть навигацию"
        title="Открыть навигацию"
      >
        <Menu size={20} aria-hidden="true" />
      </button>

      <div className="topbar__titles">
        <span className="topbar__section">
          SYNODA <span aria-hidden="true">/</span> {meta.section}
        </span>
        <span className="topbar__title">{meta.title}</span>
      </div>

      <div className="topbar__spacer" />

      <div
        className="topbar__ws-pill"
        title={currentWorkspace ? `Текущее пространство: ${currentWorkspace.name}` : 'Пространство не выбрано'}
      >
        <WorkspaceIcon size={14} aria-hidden="true" />
        <span className="topbar__ws-name">{currentWorkspace?.name ?? 'Нет пространства'}</span>
      </div>

      <button
        type="button"
        className="search-trigger"
        onClick={onOpenSearch}
        aria-label="Открыть поиск по пространству"
        title="Поиск по пространству (Ctrl+K)"
      >
        <Search size={16} aria-hidden="true" />
        <span className="search-trigger__text">Найти в пространстве…</span>
        <kbd>Ctrl K</kbd>
      </button>

      <ThemeQuickToggle className="topbar__theme" />
      <NotificationsBell />
      <UserMenu />
    </header>
  );
}
