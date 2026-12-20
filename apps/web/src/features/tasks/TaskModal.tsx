import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Modal } from '../../components/Modal';
import { Button, Field, FormError, cn } from '../../components/ui';
import { useToast } from '../../components/ToastProvider';
import { api, getErrorMessage } from '../../lib/api';
import { isoToLocalInput, localInputToIso } from '../../lib/dates';
import { PRIORITY_LABEL, PRIORITY_ORDER } from '../../lib/labels';
import type { Priority, Task } from '../../lib/types';

/**
 * Create/edit modal for local tasks. The datetime-local value is interpreted in
 * the user's profile timezone and sent to the API as an ISO UTC instant.
 */
export function TaskModal({
  open,
  task,
  workspaceId,
  timeZone,
  onClose,
}: {
  open: boolean;
  task: Task | null;
  workspaceId: string;
  timeZone: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [dueLocal, setDueLocal] = useState('');
  const [priority, setPriority] = useState<Priority>('normal');
  const [localError, setLocalError] = useState<string | null>(null);
  const editing = Boolean(task);
  const formId = `task-form-${task?.id ?? 'new'}`;

  useEffect(() => {
    if (!open) return;
    setTitle(task?.title ?? '');
    setDescription(task?.description ?? '');
    setDueLocal(isoToLocalInput(task?.due_at, timeZone));
    setPriority(task?.priority ?? 'normal');
    setLocalError(null);
  }, [open, task, timeZone]);

  const saveMutation = useMutation({
    mutationFn: async (payload: {
      title: string;
      description: string;
      due_at?: string | null;
      priority: Priority;
    }) => {
      if (task) {
        return api.patch<{ task: Task }>(`/tasks/${task.id}`, payload);
      }
      return api.post<{ task: Task }>('/tasks', { workspace_id: workspaceId, ...payload });
    },
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['tasks', workspaceId] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard', workspaceId] }),
        queryClient.invalidateQueries({ queryKey: ['search', workspaceId] }),
      ]);
      toast.success(task ? 'Задача сохранена' : 'Задача создана', task ? undefined : 'Она уже в списке открытых задач.');
      onClose();
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setLocalError('Назовите задачу — коротко и по делу.');
      return;
    }
    let dueIso: string | null | undefined;
    if (dueLocal.trim()) {
      const parsed = localInputToIso(dueLocal, timeZone);
      if (!parsed) {
        setLocalError('Не удалось разобрать дату и время. Проверьте формат.');
        return;
      }
      dueIso = parsed;
    } else {
      // Editing can clear a due date; creating simply omits it.
      dueIso = task ? null : undefined;
    }
    setLocalError(null);
    saveMutation.mutate({
      title: cleanTitle,
      description: description.trim(),
      ...(dueIso !== undefined ? { due_at: dueIso } : {}),
      priority,
    });
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!saveMutation.isPending) onClose();
      }}
      title={editing ? 'Редактировать задачу' : 'Новая задача'}
      description={
        editing
          ? 'Изменения вступят в силу сразу после сохранения.'
          : 'Локальная задача SYNODA. Срок можно не указывать.'
      }
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saveMutation.isPending}>
            Отмена
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={saveMutation.isPending}>
            {editing ? 'Сохранить задачу' : 'Создать задачу'}
          </Button>
        </>
      }
    >
      <form id={formId} className="form-stack" onSubmit={handleSubmit}>
        <Field label="Название" required error={localError && !title.trim() ? localError : null}>
          <input
            className="input"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Что нужно сделать?"
            maxLength={1000}
            required
            data-autofocus
          />
        </Field>
        <Field label="Описание" optional>
          <textarea
            className={cn('input', 'textarea')}
            rows={3}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="Контекст, ссылки, детали…"
            maxLength={20000}
          />
        </Field>
        <div className="form-grid form-grid--two">
          <Field
            label="Срок"
            optional
            hint={`Время в вашем часовом поясе · ${timeZone}`}
            error={localError && title.trim() ? localError : null}
          >
            <input
              className="input"
              type="datetime-local"
              value={dueLocal}
              onChange={(event) => setDueLocal(event.target.value)}
            />
          </Field>
          <Field label="Приоритет">
            <select
              className="input"
              value={priority}
              onChange={(event) => setPriority(event.target.value as Priority)}
            >
              {PRIORITY_ORDER.map((value) => (
                <option key={value} value={value}>
                  {PRIORITY_LABEL[value]}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <FormError message={saveMutation.isError ? getErrorMessage(saveMutation.error) : null} />
      </form>
    </Modal>
  );
}
