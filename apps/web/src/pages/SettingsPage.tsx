import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Bell,
  CloudSun,
  Download,
  ShieldCheck,
  Sun,
  UserRound,
  type LucideIcon,
} from 'lucide-react';
import { useWorkspace } from '../app/WorkspaceProvider';
import { PageHeader, cn } from '../components/ui';
import { ProfileSection } from '../features/settings/ProfileSection';
import { AppearanceSection } from '../features/settings/AppearanceSection';
import { NotificationsSection } from '../features/settings/NotificationsSection';
import { WeatherSection } from '../features/settings/WeatherSection';
import { AiPrivacySection } from '../features/settings/AiPrivacySection';
import { DataSection } from '../features/settings/DataSection';
import { api } from '../lib/api';
import type { ModelsStatus } from '../lib/types';

const SECTIONS = [
  { id: 'profile', label: 'Профиль', icon: UserRound },
  { id: 'appearance', label: 'Оформление', icon: Sun },
  { id: 'notifications', label: 'Уведомления', icon: Bell },
  { id: 'weather', label: 'Погода', icon: CloudSun },
  { id: 'ai', label: 'ИИ и приватность', icon: ShieldCheck },
  { id: 'data', label: 'Данные', icon: Download },
] as const satisfies ReadonlyArray<{ id: string; label: string; icon: LucideIcon }>;

type SectionId = (typeof SECTIONS)[number]['id'];

function isSectionId(value: string): value is SectionId {
  return SECTIONS.some((section) => section.id === value);
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function scrollToSection(id: SectionId, behavior: ScrollBehavior) {
  window.setTimeout(() => {
    document.getElementById(id)?.scrollIntoView({ behavior, block: 'start' });
  }, 70);
}

export default function SettingsPage() {
  const { workspaceId, currentWorkspace } = useWorkspace();
  const location = useLocation();
  const navigate = useNavigate();
  const [active, setActive] = useState<SectionId>(() => {
    const fromHash = location.hash.replace(/^#/, '');
    return isSectionId(fromHash) ? fromHash : 'profile';
  });

  // Used here for the Telegram configuration status; the AI section shares this cache key.
  const modelsQuery = useQuery({
    queryKey: ['models', workspaceId],
    queryFn: () => api.get<ModelsStatus>('/settings/models', { workspace_id: workspaceId }),
    enabled: Boolean(workspaceId),
    staleTime: 60_000,
  });

  // Deep links such as /settings#ai (from the assistant banner) scroll to the section.
  useEffect(() => {
    const fromHash = location.hash.replace(/^#/, '');
    if (!isSectionId(fromHash)) return;
    setActive(fromHash);
    scrollToSection(fromHash, prefersReducedMotion() ? 'auto' : 'smooth');
  }, [location.hash, location.key]);

  const handleNav = (id: SectionId) => {
    setActive(id);
    navigate(
      { pathname: location.pathname, search: location.search, hash: `#${id}` },
      { replace: true, preventScrollReset: true },
    );
    const element = document.getElementById(id);
    element?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' });
  };

  const telegramConfigured = workspaceId && modelsQuery.data ? modelsQuery.data.telegram_configured : null;

  return (
    <div className="page settings-page">
      <PageHeader
        eyebrow={`${currentWorkspace?.name ?? 'Аккаунт'} · настройки`}
        title="Настройки"
        description="Профиль, ритм уведомлений, ИИ-маршруты и данные — в одном месте. Изменения сохраняются в вашем аккаунте и выбранном пространстве."
      />

      <div className="settings-shell">
        <aside className="settings-side">
          <nav className="settings-nav" aria-label="Разделы настроек">
            {SECTIONS.map((section, index) => {
              const Icon = section.icon;
              const activeNow = active === section.id;
              return (
                <button
                  key={section.id}
                  type="button"
                  className={cn('settings-nav__item', activeNow && 'is-active')}
                  aria-current={activeNow ? 'true' : undefined}
                  onClick={() => handleNav(section.id)}
                >
                  <span className="settings-nav__num" aria-hidden="true">
                    {String(index + 1).padStart(2, '0')}
                  </span>
                  <Icon size={16} aria-hidden="true" />
                  <span>{section.label}</span>
                </button>
              );
            })}
          </nav>
          <div className="settings-side__note">
            <span className="status-dot status-dot--green" aria-hidden="true" />
            <span>Изменения сохраняются на вашем сервере. Секреты не покидают backend.</span>
          </div>
        </aside>

        <div className="settings-content">
          <ProfileSection />
          <AppearanceSection />
          <NotificationsSection telegramConfigured={telegramConfigured} />
          <WeatherSection />
          <AiPrivacySection />
          <DataSection />
        </div>
      </div>
    </div>
  );
}
