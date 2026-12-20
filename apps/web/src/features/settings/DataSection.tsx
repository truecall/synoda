import { useEffect, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  LockKeyhole,
} from 'lucide-react';
import { useAuth } from '../../app/AuthProvider';
import { useWorkspace } from '../../app/WorkspaceProvider';
import { Modal } from '../../components/Modal';
import { Button, Field, FormError, cn } from '../../components/ui';
import { useToast } from '../../components/ToastProvider';
import { api, getErrorMessage } from '../../lib/api';
import type { SettingsUpdateResponse } from '../../lib/types';
import { applySettingsUpdate } from './settingsUtils';
import { useQueryClient } from '@tanstack/react-query';

export function DataSection() {
  const { me, updateCsrfToken, refreshMe } = useAuth();
  const { workspaceId, currentWorkspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [retention, setRetention] = useState(String(me?.settings.retention_days ?? 90));
  const [retentionError, setRetentionError] = useState<string | null>(null);

  const [passwordOpen, setPasswordOpen] = useState(false);
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordDone, setPasswordDone] = useState(false);

  useEffect(() => {
    if (me?.settings.retention_days !== undefined) {
      setRetention(String(me.settings.retention_days));
    }
  }, [me?.settings.retention_days]);

  const retentionMutation = useMutation({
    mutationFn: (days: number) =>
      api.patch<SettingsUpdateResponse>('/settings', { retention_days: days }),
    onSuccess: (response) => {
      applySettingsUpdate(queryClient, response);
      toast.success('Срок хранения сохранён');
    },
  });

  const changePasswordMutation = useMutation({
    mutationFn: (payload: { old_password: string; new_password: string }) =>
      api.post<{ ok: boolean; csrf_token: string }>('/auth/change-password', payload),
    onSuccess: async (response) => {
      // Backend rotates the session's CSRF token: store it before any other unsafe request.
      updateCsrfToken(response.csrf_token);
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordError(null);
      setPasswordDone(true);
      toast.success('Пароль изменён', 'Другие сессии завершены, токен безопасности обновлён.');
      try {
        await refreshMe();
      } catch {
        // The local CSRF token is already updated; a later /me refresh will catch up.
      }
    },
    onError: (error) => setPasswordError(getErrorMessage(error)),
  });

  const handleExport = async () => {
    if (!workspaceId || exporting) return;
    setExporting(true);
    setExportError(null);
    try {
      const { blob, filename } = await api.download('/export', { workspace_id: workspaceId });
      const fallbackName = `synoda-export-${new Date().toISOString().slice(0, 10)}.json`;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename ?? fallbackName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast.success('Экспорт готов', 'JSON-файл сохранён в загрузки браузера.');
    } catch (error) {
      setExportError(getErrorMessage(error));
    } finally {
      setExporting(false);
    }
  };

  const handleRetentionSubmit = (event: FormEvent) => {
    event.preventDefault();
    const days = Number(retention);
    if (!Number.isInteger(days) || days < 7 || days > 3650) {
      setRetentionError('Укажите целое число дней от 7 до 3650.');
      return;
    }
    setRetentionError(null);
    retentionMutation.mutate(days);
  };

  const openPasswordModal = () => {
    setOldPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordError(null);
    setPasswordDone(false);
    setPasswordOpen(true);
  };

  const closePasswordModal = () => {
    if (changePasswordMutation.isPending) return;
    setPasswordOpen(false);
    setOldPassword('');
    setNewPassword('');
    setConfirmPassword('');
    setPasswordError(null);
    setPasswordDone(false);
  };

  const handlePasswordSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!oldPassword) {
      setPasswordError('Введите текущий пароль.');
      return;
    }
    if (!newPassword) {
      setPasswordError('Введите новый пароль.');
      return;
    }
    if (newPassword.length < 12) {
      setPasswordError('Новый пароль должен содержать не менее 12 символов.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('Новые пароли не совпадают.');
      return;
    }
    if (newPassword === oldPassword) {
      setPasswordError('Новый пароль должен отличаться от текущего.');
      return;
    }
    setPasswordError(null);
    changePasswordMutation.mutate({ old_password: oldPassword, new_password: newPassword });
  };

  return (
    <section id="data" className="settings-section card" aria-labelledby="settings-data-title">
      <div className="settings-section__head">
        <span className="settings-section__index" aria-hidden="true">
          06
        </span>
        <div>
          <h2 id="settings-data-title" className="settings-section__title">
            Данные
          </h2>
          <p className="settings-section__desc">
            Экспорт, срок хранения и безопасность аккаунта. Экспорт относится к выбранному пространству.
          </p>
        </div>
      </div>
      <div className="settings-section__body form-stack">
        <div className="data-grid">
          <div className="data-block">
            <div className="data-block__head">
              <span className="data-block__icon" aria-hidden="true">
                <Download size={19} />
              </span>
              <h3 className="data-block__title">Экспортировать JSON</h3>
            </div>
            <p className="data-block__text">
              Скачайте события, задачи, календарь, память, наблюдения, историю действий и диалогов пространства
              «{currentWorkspace?.name ?? '—'}» одним файлом.
            </p>
            <Button
              variant="secondary"
              onClick={() => void handleExport()}
              loading={exporting}
              disabled={!workspaceId}
              leftIcon={<Download size={16} aria-hidden="true" />}
            >
              {exporting ? 'Готовим файл…' : 'Экспортировать JSON'}
            </Button>
            {!workspaceId && (
              <p className="settings-inline-hint">Экспорт станет доступен после выбора или создания пространства.</p>
            )}
            <FormError message={exportError} />
          </div>

          <div className="data-block">
            <div className="data-block__head">
              <h3 className="data-block__title">Срок хранения</h3>
            </div>
            <form className="data-block__form" onSubmit={handleRetentionSubmit}>
              <Field
                label="Срок хранения локальных данных"
                hint="От 7 до 3650 дней. Используется правилами очистки на сервере."
                error={retentionError}
              >
                <div className="input-affix">
                  <input
                    className={cn('input')}
                    type="number"
                    min={7}
                    max={3650}
                    step={1}
                    value={retention}
                    onChange={(event) => setRetention(event.target.value)}
                    aria-label="Срок хранения локальных данных в днях"
                  />
                  <span>дней</span>
                </div>
              </Field>
              <Button variant="secondary" type="submit" loading={retentionMutation.isPending}>
                Сохранить срок
              </Button>
              <FormError message={retentionMutation.isError ? getErrorMessage(retentionMutation.error) : null} />
            </form>
          </div>
        </div>

        <div className="data-security">
          <span className="data-security__icon" aria-hidden="true">
            <LockKeyhole size={20} />
          </span>
          <div className="data-security__copy">
            <h3 className="data-block__title">Пароль и безопасность</h3>
            <p>
              Смена пароля завершает другие активные сессии. Токен безопасности текущей сессии обновляется
              автоматически, повторный вход не требуется.
            </p>
          </div>
          <Button
            variant="secondary"
            onClick={openPasswordModal}
            leftIcon={<LockKeyhole size={16} aria-hidden="true" />}
          >
            Изменить пароль
          </Button>
        </div>

        <p className="settings-export-warning">
          <AlertTriangle size={15} aria-hidden="true" />
          JSON-экспорт содержит содержимое событий, переписки и памяти. Храните файл в безопасном месте и не
          пересылайте его по незащищённым каналам.
        </p>
      </div>

      <Modal
        open={passwordOpen}
        onClose={closePasswordModal}
        title="Изменить пароль"
        description="После смены пароля другие активные сессии будут завершены."
        size="md"
        footer={
          passwordDone ? (
            <Button variant="primary" onClick={closePasswordModal}>
              Готово
            </Button>
          ) : (
            <>
              <Button variant="secondary" onClick={closePasswordModal} disabled={changePasswordMutation.isPending}>
                Отмена
              </Button>
              <Button
                variant="primary"
                type="submit"
                form="change-password-form"
                loading={changePasswordMutation.isPending}
              >
                Изменить пароль
              </Button>
            </>
          )
        }
      >
        {passwordDone ? (
          <div className="password-success" role="status">
            <span className="password-success__icon" aria-hidden="true">
              <CheckCircle2 size={26} />
            </span>
            <h3>Пароль изменён</h3>
            <p>
              Другие активные сессии завершены. Токен безопасности текущей сессии обновлён, данные профиля
              перезагружены — можно продолжать работу.
            </p>
          </div>
        ) : (
          <form id="change-password-form" className="form-stack" onSubmit={handlePasswordSubmit}>
            <Field label="Текущий пароль" required>
              <input
                className="input"
                type="password"
                value={oldPassword}
                onChange={(event) => setOldPassword(event.target.value)}
                autoComplete="current-password"
                required
                data-autofocus
              />
            </Field>
            <Field label="Новый пароль" required hint="Не менее 12 символов. Не используйте простые комбинации.">
              <input
                className="input"
                type="password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                autoComplete="new-password"
                minLength={12}
                required
              />
            </Field>
            <Field
              label="Повторите новый пароль"
              required
              error={
                confirmPassword && confirmPassword !== newPassword ? 'Пароли пока не совпадают.' : null
              }
            >
              <input
                className="input"
                type="password"
                value={confirmPassword}
                onChange={(event) => setConfirmPassword(event.target.value)}
                autoComplete="new-password"
                required
              />
            </Field>
            <FormError message={passwordError} />
          </form>
        )}
      </Modal>
    </section>
  );
}
