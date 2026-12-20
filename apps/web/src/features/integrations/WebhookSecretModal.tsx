import { useState } from 'react';
import { Check, Copy, KeyRound, Link2, ShieldAlert } from 'lucide-react';
import { Modal } from '../../components/Modal';
import { Button } from '../../components/ui';
import { useToast } from '../../components/ToastProvider';

async function copyToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const ok = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!ok) throw new Error('Clipboard is unavailable');
}

export interface WebhookSecretData {
  title: string;
  url: string | null;
  secret: string;
}

/**
 * One-time webhook credentials panel. The secret is only held in component
 * state for this view and is discarded when the dialog closes.
 */
export function WebhookSecretModal({
  data,
  onClose,
}: {
  data: WebhookSecretData | null;
  onClose: () => void;
}) {
  const toast = useToast();
  const [copied, setCopied] = useState<'url' | 'secret' | null>(null);

  const handleCopy = async (kind: 'url' | 'secret', value: string) => {
    try {
      await copyToClipboard(value);
      setCopied(kind);
      window.setTimeout(() => setCopied((current) => (current === kind ? null : current)), 1800);
    } catch {
      toast.error('Не удалось скопировать', 'Выделите значение и скопируйте его вручную.');
    }
  };

  return (
    <Modal
      open={Boolean(data)}
      onClose={onClose}
      title={data?.title ?? 'Webhook'}
      description="Сохраните данные для отправки событий. Они понадобятся отправителю."
      size="lg"
      closeOnOverlay={false}
      hideCloseButton
      footer={
        <Button
          variant="primary"
          onClick={() => {
            setCopied(null);
            onClose();
          }}
          leftIcon={<Check size={17} aria-hidden="true" />}
        >
          Я сохранил(а) секрет — закрыть
        </Button>
      }
    >
      {data && (
        <div className="secret-panel">
          <div className="secret-warning" role="alert">
            <ShieldAlert size={19} aria-hidden="true" />
            <div>
              <div className="secret-warning__title">Секрет показывается один раз</div>
              <p>
                Скопируйте его прямо сейчас. После закрытия этого окна восстановить секрет будет нельзя — его
                можно только ротировать, выпустив новый.
              </p>
            </div>
          </div>

          {data.url && (
            <div className="secret-field">
              <div className="secret-field__label">
                <Link2 size={14} aria-hidden="true" />
                URL для отправки событий
              </div>
              <div className="secret-field__value">
                <code>{data.url}</code>
                <button
                  type="button"
                  className="icon-btn icon-btn--sm secret-field__copy"
                  onClick={() => void handleCopy('url', data.url ?? '')}
                  aria-label="Скопировать URL webhook"
                  title="Копировать URL"
                >
                  {copied === 'url' ? (
                    <Check size={16} aria-hidden="true" />
                  ) : (
                    <Copy size={16} aria-hidden="true" />
                  )}
                </button>
              </div>
              <div className="secret-field__hint">Адрес, на который отправитель шлёт HTTP-запросы.</div>
            </div>
          )}

          <div className="secret-field">
            <div className="secret-field__label">
              <KeyRound size={14} aria-hidden="true" />
              Секрет webhook
            </div>
            <div className="secret-field__value secret-field__value--secret">
              <code>{data.secret}</code>
              <button
                type="button"
                className="icon-btn icon-btn--sm secret-field__copy"
                onClick={() => void handleCopy('secret', data.secret)}
                aria-label="Скопировать секрет webhook"
                title="Копировать секрет"
              >
                {copied === 'secret' ? (
                  <Check size={16} aria-hidden="true" />
                ) : (
                  <Copy size={16} aria-hidden="true" />
                )}
              </button>
            </div>
            <div className="secret-field__hint">
              Используйте секрет для проверки подписи входящих запросов. Он больше не будет показан в интерфейсе.
            </div>
          </div>

          {!data.url && (
            <p className="secret-panel__no-url">
              URL webhook появится в карточке интеграции — он станет доступен после обновления данных.
            </p>
          )}
        </div>
      )}
    </Modal>
  );
}
