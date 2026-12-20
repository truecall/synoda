import { useQuery } from '@tanstack/react-query';
import { NavLink } from 'react-router-dom';
import {
  Brain,
  CalendarDays,
  ClipboardCheck,
  Eye,
  Home,
  Inbox,
  ListTodo,
  Plug,
  Settings,
  Sparkles,
  type LucideIcon,
} from 'lucide-react';
import { api } from '../lib/api';
import type { ActionsResponse } from '../lib/types';
import { cn } from '../components/ui';
import { Logo } from '../components/Logo';
import { useWorkspace } from './WorkspaceProvider';
import { WorkspaceSwitcher } from './WorkspaceSwitcher';

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  badgeKey?: 'approvals';
}

const NAV_GROUPS: Array<{ title: string; items: NavItem[] }> = [
  {
    title: 'Пространство',
    items: [
      { to: '/', label: 'Главная', icon: Home, end: true },
      { to: '/inbox', label: 'Входящие', icon: Inbox },
      { to: '/calendar', label: 'Календарь', icon: CalendarDays },
      { to: '/tasks', label: 'Задачи', icon: ListTodo },
    ],
  },
  {
    title: 'Интеллект',
    items: [
      { to: '/assistant', label: 'Ассистент', icon: Sparkles },
      { to: '/approvals', label: 'Согласования', icon: ClipboardCheck, badgeKey: 'approvals' },
      { to: '/observations', label: 'Наблюдения', icon: Eye },
      { to: '/memory', label: 'Память', icon: Brain },
    ],
  },
  {
    title: 'Система',
    items: [
      { to: '/integrations', label: 'Интеграции', icon: Plug },
      { to: '/settings', label: 'Настройки', icon: Settings },
    ],
  },
];

export function SidebarNav({
  onNavigate,
  inDrawer = false,
  showBrand = true,
}: {
  onNavigate?: () => void;
  inDrawer?: boolean;
  showBrand?: boolean;
}) {
  const { workspaceId } = useWorkspace();
  const pendingQuery = useQuery({
    queryKey: ['actions', workspaceId, 'pending-count'],
    queryFn: () =>
      api.get<ActionsResponse>('/agent/actions', { workspace_id: workspaceId, state: 'pending' }),
    enabled: Boolean(workspaceId),
    select: (data) => data.pending_count,
    staleTime: 30_000,
  });
  const pendingCount = pendingQuery.data ?? 0;

  return (
    <nav className={cn('sidebar-nav', inDrawer && 'sidebar-nav--drawer')} aria-label="Основная навигация">
      {showBrand && (
        <div className="sidebar-brand">
          <NavLink to="/" className="brand-link" onClick={onNavigate} aria-label="SYNODA — на главную">
            <Logo size={36} />
          </NavLink>
        </div>
      )}

      <WorkspaceSwitcher onNavigate={onNavigate} flow={inDrawer} />

      <div className="sidebar-groups">
        {NAV_GROUPS.map((group) => (
          <div className="sidebar-group" key={group.title}>
            <div className="sidebar-group__title">{group.title}</div>
            <div className="sidebar-group__items">
              {group.items.map((item) => {
                const Icon = item.icon;
                const count = item.badgeKey === 'approvals' ? pendingCount : 0;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    onClick={onNavigate}
                    className={({ isActive }) => cn('nav-item', isActive && 'is-active')}
                  >
                    <Icon size={18} strokeWidth={1.9} aria-hidden="true" />
                    <span className="nav-item__label">{item.label}</span>
                    {count > 0 && (
                      <span className="nav-item__badge" aria-label={`${count} ожидают подтверждения`}>
                        {count > 99 ? '99+' : count}
                      </span>
                    )}
                  </NavLink>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <div className="sidebar-foot">
        <div className="sidebar-foot__line">
          <span className="status-dot status-dot--green" aria-hidden="true" />
          <span>Локальный контур</span>
        </div>
        <div className="sidebar-foot__meta">self-hosted · ваши данные у вас</div>
      </div>
    </nav>
  );
}
