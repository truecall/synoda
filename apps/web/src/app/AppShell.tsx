import { Suspense, useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import {
  CalendarDays,
  Home,
  Inbox,
  LayoutGrid,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import { Drawer } from '../components/Modal';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { Logo } from '../components/Logo';
import { Spinner, cn } from '../components/ui';
import { GlobalSearch } from '../features/search/GlobalSearch';
import { SidebarNav } from './SidebarNav';
import { Topbar } from './Topbar';
import { pageMeta } from './pageMeta';
import { useWorkspace } from './WorkspaceProvider';
import { useWorkspaceStream } from './useWorkspaceStream';

const BOTTOM_NAV: Array<{ to: string; label: string; icon: LucideIcon; end?: boolean }> = [
  { to: '/', label: 'Главная', icon: Home, end: true },
  { to: '/inbox', label: 'Входящие', icon: Inbox },
  { to: '/calendar', label: 'Календарь', icon: CalendarDays },
  { to: '/assistant', label: 'Агент', icon: Sparkles },
];

const PRIMARY_BOTTOM_PATHS = ['/', '/inbox', '/calendar', '/assistant'];

function PageLoading() {
  return (
    <div className="page-loading" role="status" aria-label="Загружаем раздел">
      <Spinner size={28} />
    </div>
  );
}

export default function AppShell() {
  const location = useLocation();
  const queryClient = useQueryClient();
  const { workspaceId } = useWorkspace();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const meta = pageMeta(location.pathname);

  // Every workspace-scoped change stream lives for the active workspace only.
  useWorkspaceStream(workspaceId, queryClient);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen((value) => !value);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    setDrawerOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, [location.pathname]);

  useEffect(() => {
    document.title = `${meta.title} — SYNODA`;
  }, [meta.title]);

  const moreActive = !PRIMARY_BOTTOM_PATHS.includes(location.pathname);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Перейти к содержимому
      </a>

      <aside className="sidebar" aria-label="Боковая панель">
        <SidebarNav />
      </aside>

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        title="Навигация"
        side="left"
        headerContent={<Logo size={30} />}
        className="mobile-nav-drawer"
        bodyClassName="mobile-nav-drawer__body"
      >
        <div className="sidebar-mobile-inner">
          <SidebarNav inDrawer showBrand={false} onNavigate={() => setDrawerOpen(false)} />
        </div>
      </Drawer>

      <div className="app-frame">
        <Topbar onOpenMenu={() => setDrawerOpen(true)} onOpenSearch={() => setSearchOpen(true)} />
        <main id="main-content" className="main-content" tabIndex={-1}>
          <ErrorBoundary resetKey={location.pathname}>
            <Suspense fallback={<PageLoading />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>

      <nav className="bottom-nav" aria-label="Мобильная навигация">
        {BOTTOM_NAV.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => cn('bottom-nav__item', isActive && 'is-active')}
            >
              <Icon size={21} strokeWidth={1.9} aria-hidden="true" />
              <span>{item.label}</span>
            </NavLink>
          );
        })}
        <button
          type="button"
          className={cn('bottom-nav__item', (drawerOpen || moreActive) && 'is-active')}
          onClick={() => setDrawerOpen(true)}
          aria-label="Открыть остальные разделы"
          aria-expanded={drawerOpen}
        >
          <LayoutGrid size={21} strokeWidth={1.9} aria-hidden="true" />
          <span>Ещё</span>
        </button>
      </nav>

      <GlobalSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}
