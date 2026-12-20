import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Briefcase, UserRound } from 'lucide-react';
import {
  Button,
  Field,
  FormError,
  Segmented,
  Switch,
  cn,
} from '../../components/ui';
import { Modal } from '../../components/Modal';
import { useToast } from '../../components/ToastProvider';
import { api, getErrorMessage } from '../../lib/api';
import type { MeResponse, Workspace, WorkspaceKind } from '../../lib/types';
import { useWorkspace } from '../../app/WorkspaceProvider';

export function WorkspaceCreateModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { selectWorkspace } = useWorkspace();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<WorkspaceKind>('work');
  const [description, setDescription] = useState('');
  const [allowExternal, setAllowExternal] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setName('');
      setKind('work');
      setDescription('');
      setAllowExternal(false);
      setLocalError(null);
    }
  }, [open]);

  const createMutation = useMutation({
    mutationFn: () =>
      api.post<{ workspace: Workspace }>('/workspaces', {
        name: name.trim(),
        kind,
        description: description.trim() || undefined,
        allow_external_ai: allowExternal,
      }),
    onSuccess: (response) => {
      const created = response.workspace;
      queryClient.setQueryData<MeResponse | null>(['me'], (old) =>
        old && !old.workspaces.some((workspace) => workspace.id === created.id)
          ? { ...old, workspaces: [...old.workspaces, created] }
          : old,
      );
      selectWorkspace(created.id);
      void queryClient.invalidateQueries({ queryKey: ['me'] });
      toast.success('Пространство создано', `«${created.name}» готово к работе. Подключите первый источник.`);
      onClose();
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) {
      setLocalError('Дайте пространству название — например, «Работа» или «Личное».');
      return;
    }
    setLocalError(null);
    createMutation.mutate();
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!createMutation.isPending) onClose();
      }}
      title="Новое пространство"
      description="Пространство изолирует источники, задачи, память и правила работы ассистента."
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={createMutation.isPending}>
            Отмена
          </Button>
          <Button variant="primary" type="submit" form="workspace-create-form" loading={createMutation.isPending}>
            Создать пространство
          </Button>
        </>
      }
    >
      <form id="workspace-create-form" className="form-stack" onSubmit={handleSubmit}>
        <Field label="Название" required>
          <input
            className="input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            maxLength={200}
            placeholder="Например, «Работа»"
            data-autofocus
            required
          />
        </Field>
        <div className="field">
          <span className="field__label">Тип пространства</span>
          <Segmented
            ariaLabel="Тип пространства"
            value={kind}
            onChange={(value) => setKind(value)}
            options={[
              { value: 'work', label: 'Работа', icon: <Briefcase size={15} aria-hidden="true" /> },
              { value: 'personal', label: 'Личное', icon: <UserRound size={15} aria-hidden="true" /> },
            ]}
          />
        </div>
        <Field label="Описание" optional hint="Коротко о том, что здесь будет храниться.">
          <textarea
            className={cn('input', 'textarea')}
            rows={3}
            maxLength={1000}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Проекты, команда, источники…"
          />
        </Field>
        <Switch
          checked={allowExternal}
          onChange={setAllowExternal}
          label="Разрешить внешние ИИ-модели"
          description="По умолчанию пространство использует только локальные маршруты. Это можно изменить позже."
        />
        <FormError
          message={localError ?? (createMutation.isError ? getErrorMessage(createMutation.error) : null)}
        />
      </form>
    </Modal>
  );
}
