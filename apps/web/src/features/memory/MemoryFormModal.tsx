import { useEffect, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Modal } from '../../components/Modal';
import {
  Button,
  Field,
  FormError,
  Segmented,
  Switch,
  cn,
} from '../../components/ui';
import { useToast } from '../../components/ToastProvider';
import { api, getErrorMessage } from '../../lib/api';
import {
  MEMORY_STATUSES,
  MEMORY_STATUS_LABEL,
  MEMORY_TYPES,
  MEMORY_TYPE_HELP,
  MEMORY_TYPE_LABEL,
} from '../../lib/labels';
import type { Memory, MemoryStatus, MemoryType } from '../../lib/types';

/**
 * Create/edit memory record. Memory is workspace-scoped; the type can only be
 * chosen on creation (the API does not update `type`).
 */
export function MemoryFormModal({
  open,
  memory,
  workspaceId,
  onClose,
}: {
  open: boolean;
  memory: Memory | null;
  workspaceId: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const editing = Boolean(memory);
  const [type, setType] = useState<MemoryType>('fact');
  const [key, setKey] = useState('');
  const [content, setContent] = useState('');
  const [confidence, setConfidence] = useState(0.9);
  const [includeInAi, setIncludeInAi] = useState(true);
  const [status, setStatus] = useState<MemoryStatus>('confirmed');
  const [localError, setLocalError] = useState<string | null>(null);
  const formId = `memory-form-${memory?.id ?? 'new'}`;

  useEffect(() => {
    if (!open) return;
    setType(memory?.type ?? 'fact');
    setKey(memory?.key ?? '');
    setContent(memory?.content ?? '');
    setConfidence(memory?.confidence ?? 0.9);
    setIncludeInAi(memory?.include_in_ai ?? true);
    setStatus(memory?.status ?? 'confirmed');
    setLocalError(null);
  }, [open, memory]);

  const saveMutation = useMutation({
    mutationFn: () => {
      const cleanKey = key.trim();
      const cleanContent = content.trim();
      if (memory) {
        return api.patch<{ memory: Memory }>(`/agent/memories/${memory.id}`, {
          key: cleanKey,
          content: cleanContent,
          confidence,
          include_in_ai: includeInAi,
          status,
        });
      }
      return api.post<{ memory: Memory }>('/agent/memories', {
        workspace_id: workspaceId,
        type,
        key: cleanKey,
        content: cleanContent,
        confidence,
      });
    },
    onSuccess: () => {
      void Promise.all([
        queryClient.invalidateQueries({ queryKey: ['memories', workspaceId] }),
        ...(memory
          ? [queryClient.invalidateQueries({ queryKey: ['memory-history', memory.id] })]
          : []),
      ]);
      toast.success(
        editing ? 'Запись памяти сохранена' : 'Запись добавлена в память',
        editing ? 'Предыдущая версия осталась в истории.' : 'Агент сможет учитывать её в ответах.',
      );
      onClose();
    },
  });

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!key.trim()) {
      setLocalError('Укажите ключ — короткое название записи, например «клиент: сроки».');
      return;
    }
    if (!content.trim()) {
      setLocalError('Добавьте содержание записи.');
      return;
    }
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
      setLocalError('Уверенность должна быть от 0 до 100%.');
      return;
    }
    setLocalError(null);
    saveMutation.mutate();
  };

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!saveMutation.isPending) onClose();
      }}
      title={editing ? 'Редактировать запись памяти' : 'Новая запись памяти'}
      description={
        editing
          ? 'Каждое сохранение создаёт новую версию — предыдущую можно посмотреть в истории.'
          : 'Запись будет принадлежать только этому рабочему пространству.'
      }
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saveMutation.isPending}>
            Отмена
          </Button>
          <Button variant="primary" type="submit" form={formId} loading={saveMutation.isPending}>
            {editing ? 'Сохранить изменения' : 'Добавить в память'}
          </Button>
        </>
      }
    >
      <form id={formId} className="form-stack" onSubmit={handleSubmit}>
        {editing && memory ? (
          <div className="memory-form__type-readonly">
            <span className="field__label">Тип записи</span>
            <span className="memory-form__type-pill">{MEMORY_TYPE_LABEL[memory.type]}</span>
            <span className="field__hint">Тип нельзя изменить после создания — можно создать новую запись.</span>
          </div>
        ) : (
          <div className="field">
            <span className="field__label">Тип записи</span>
            <Segmented<MemoryType>
              ariaLabel="Тип записи памяти"
              value={type}
              onChange={setType}
              options={MEMORY_TYPES.map((value) => ({ value, label: MEMORY_TYPE_LABEL[value], title: MEMORY_TYPE_HELP[value] }))}
            />
            <span className="field__hint">{MEMORY_TYPE_HELP[type]}.</span>
          </div>
        )}

        <Field label="Ключ" required hint="Короткое стабильное название: тема, клиент, проект или правило.">
          <input
            className="input"
            value={key}
            onChange={(event) => setKey(event.target.value)}
            placeholder="Например, клиент: сроки проекта"
            maxLength={200}
            required
            data-autofocus
          />
        </Field>

        <Field label="Содержание" required hint="Формулируйте как факт или договорённость, которую нужно помнить.">
          <textarea
            className={cn('input', 'textarea')}
            rows={5}
            value={content}
            onChange={(event) => setContent(event.target.value)}
            placeholder="Что именно должен знать ассистент?"
            maxLength={8000}
            required
          />
        </Field>

        <Field
          label="Уверенность"
          hint="Насколько запись точна и подтверждена. Используется агентом как ориентир."
        >
          <div className="confidence-control">
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={confidence}
              onChange={(event) => setConfidence(Number(event.target.value))}
              aria-label="Уверенность в записи, от 0 до 100 процентов"
            />
            <output className="confidence-control__value">{Math.round(confidence * 100)}%</output>
          </div>
        </Field>

        {editing ? (
          <div className="memory-form__state">
            <Field label="Статус записи">
              <select
                className="input"
                value={status}
                onChange={(event) => setStatus(event.target.value as MemoryStatus)}
              >
                {MEMORY_STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {MEMORY_STATUS_LABEL[value]}
                  </option>
                ))}
              </select>
            </Field>
            <Switch
              checked={includeInAi}
              onChange={setIncludeInAi}
              label="Учитывать в ответах ИИ"
              description="Если выключить, запись останется в памяти, но не попадёт в контекст модели."
            />
          </div>
        ) : (
          <p className="memory-form__hint-note">
            Новая запись создаётся как подтверждённая и включается в контекст ИИ. Это можно изменить сразу после
            создания.
          </p>
        )}

        <FormError message={saveMutation.isError ? getErrorMessage(saveMutation.error) : null} />
        <FormError message={localError} />
      </form>
    </Modal>
  );
}
