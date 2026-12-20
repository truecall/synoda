import { useState } from 'react';
import { Layers, Plus } from 'lucide-react';
import { Button, EmptyState, PageHeader } from '../../components/ui';
import { WorkspaceCreateModal } from './WorkspaceCreateModal';

/** Shown by workspace-scoped pages when the account has no workspace yet. */
export function NoWorkspaceState({ title = 'Рабочее пространство' }: { title?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="page">
      <PageHeader
        eyebrow="Пространство"
        title={title}
        description="Всё содержимое SYNODA живёт внутри рабочего пространства."
      />
      <div className="card no-workspace">
        <EmptyState
          icon={Layers}
          title="Пока нет ни одного пространства"
          description="Создайте «Работу» или «Личное» — затем подключите почту, календарь или другой источник. Это займёт меньше минуты."
          action={
            <Button
              variant="primary"
              leftIcon={<Plus size={17} aria-hidden="true" />}
              onClick={() => setOpen(true)}
            >
              Создать пространство
            </Button>
          }
        />
      </div>
      <WorkspaceCreateModal open={open} onClose={() => setOpen(false)} />
    </div>
  );
}
