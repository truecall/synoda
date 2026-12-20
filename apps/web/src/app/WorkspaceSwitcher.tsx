import { useRef, useState } from 'react';
import { Briefcase, Check, ChevronDown, Layers, Plus, UserRound } from 'lucide-react';
import { useDismissable } from '../lib/hooks';
import { cn } from '../components/ui';
import { WorkspaceCreateModal } from '../features/workspaces/WorkspaceCreateModal';
import { useWorkspace } from './WorkspaceProvider';

/** Sidebar workspace switcher with a small popover. The active id lives in WorkspaceProvider. */
export function WorkspaceSwitcher({
  onNavigate,
  flow = false,
}: {
  onNavigate?: () => void;
  flow?: boolean;
}) {
  const { workspaces, workspaceId, currentWorkspace, selectWorkspace } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  useDismissable(open, wrapRef, () => setOpen(false));

  const CurrentIcon =
    currentWorkspace?.kind === 'personal' ? UserRound : currentWorkspace ? Briefcase : Layers;

  const choose = (id: string) => {
    selectWorkspace(id);
    setOpen(false);
    onNavigate?.();
  };

  return (
    <div ref={wrapRef} className={cn('ws-switcher-wrap', flow && 'ws-switcher-wrap--flow')}>
      <button
        type="button"
        className="ws-switcher"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        title="Сменить рабочее пространство"
      >
        <span className={cn('ws-tile', currentWorkspace ? `ws-tile--${currentWorkspace.kind}` : 'ws-tile--none')}>
          <CurrentIcon size={17} aria-hidden="true" />
        </span>
        <span className="ws-switcher__copy">
          <span className="ws-switcher__label">Пространство</span>
          <span className="ws-switcher__name">{currentWorkspace?.name ?? 'Не выбрано'}</span>
        </span>
        <ChevronDown size={16} className={cn('ws-switcher__chevron', open && 'is-open')} aria-hidden="true" />
      </button>

      {open && (
        <div className="popover ws-menu" role="menu" aria-label="Рабочие пространства">
          <div className="ws-menu__title">Рабочие пространства</div>
          {workspaces.length === 0 && (
            <div className="ws-menu__empty">Пока нет ни одного пространства.</div>
          )}
          <div className="ws-menu__list">
            {workspaces.map((workspace) => {
              const active = workspace.id === workspaceId;
              const Icon = workspace.kind === 'personal' ? UserRound : Briefcase;
              return (
                <button
                  key={workspace.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={active}
                  className={cn('ws-option', active && 'is-active')}
                  onClick={() => choose(workspace.id)}
                >
                  <span className={cn('ws-tile ws-tile--sm', `ws-tile--${workspace.kind}`)}>
                    <Icon size={14} aria-hidden="true" />
                  </span>
                  <span className="ws-option__copy">
                    <span className="ws-option__name">{workspace.name}</span>
                    <span className="ws-option__kind">
                      {workspace.kind === 'work' ? 'Работа' : 'Личное'}
                    </span>
                  </span>
                  {active && <Check size={16} aria-hidden="true" />}
                </button>
              );
            })}
          </div>
          <div className="ws-menu__foot">
            <button
              type="button"
              role="menuitem"
              className="ws-menu__create"
              onClick={() => {
                setOpen(false);
                setCreateOpen(true);
              }}
            >
              <Plus size={16} aria-hidden="true" />
              <span>Новое пространство</span>
            </button>
          </div>
        </div>
      )}

      <WorkspaceCreateModal open={createOpen} onClose={() => setCreateOpen(false)} />
    </div>
  );
}
