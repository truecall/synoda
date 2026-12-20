import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  MessageSquare,
  Plus,
  Send,
  Sparkles,
} from 'lucide-react';
import { useAuth } from '../app/AuthProvider';
import { useWorkspace } from '../app/WorkspaceProvider';
import { NoWorkspaceState } from '../features/workspaces/NoWorkspaceState';
import { EventDrawer } from '../features/events/EventDrawer';
import { LogoMark } from '../components/Logo';
import { Button, EmptyState, ErrorState, Skeleton, cn } from '../components/ui';
import { useToast } from '../components/ToastProvider';
import { ApiError, api, getErrorMessage } from '../lib/api';
import { parseCitations, remainingSourceRefs } from '../lib/citations';
import { formatRelative, safeTimeZone } from '../lib/dates';
import type {
  AIThread,
  AIThreadWithCount,
  AIMessage,
  ModelsStatus,
  SendMessageResponse,
  ThreadDetail,
} from '../lib/types';

const PROMPTS = [
  'Что требует моего внимания сегодня?',
  'Сделай короткую сводку по входящим',
  'Какие задачи просрочены?',
  'Подготовь черновик ответа на важное письмо',
];

interface ChatBanner {
  title: string;
  message: string;
  settingsLink: boolean;
}

function describeAssistantError(error: unknown): ChatBanner {
  const message = getErrorMessage(error);
  const code = error instanceof ApiError ? error.code : null;
  const status = error instanceof ApiError ? error.status : null;
  if (code === 'AI_NOT_CONFIGURED' || status === 503) {
    return {
      title: 'ИИ-маршрут не настроен или недоступен',
      message:
        message ||
        'Проверьте маршрут и провайдера в разделе «Настройки → ИИ и приватность» — подключение можно исправить прямо в интерфейсе.',
      settingsLink: true,
    };
  }
  if (code === 'AI_PRIVACY_BLOCKED' || (status === 403 && message.toLowerCase().includes('внешн'))) {
    return {
      title: 'Внешняя модель запрещена для этого пространства',
      message: message || 'Разрешите внешний ИИ в настройках пространства или используйте локальный маршрут.',
      settingsLink: true,
    };
  }
  if (code === 'AI_DAILY_BUDGET_EXCEEDED' || (status === 429 && code !== 'RATE_LIMITED')) {
    return {
      title: 'Дневной лимит токенов исчерпан',
      message: message || 'Лимит обновится завтра. Пока можно читать историю и менять настройки.',
      settingsLink: true,
    };
  }
  return {
    title: 'Не удалось отправить сообщение',
    message,
    settingsLink: false,
  };
}

function modelChipInfo(models: ModelsStatus | undefined): { label: string; tone: string; title: string } | null {
  if (!models) return null;
  if (!models.ai.enabled || !models.ai.configured) {
    return {
      label: 'Модель не настроена',
      tone: 'off',
      title: 'Добавьте провайдера в разделе «Настройки → ИИ и приватность»',
    };
  }
  if (!models.workspace.allowed_for_workspace) {
    return { label: 'Внешний ИИ закрыт', tone: 'off', title: 'Для этого пространства внешняя модель запрещена' };
  }
  const activeRoute =
    [models.primary, models.fallback].find(
      (route) => route.configured && (route.is_local || models.workspace.allow_external_ai),
    ) ??
    (models.primary.configured ? models.primary : models.fallback.configured ? models.fallback : null);
  const location = activeRoute?.is_local || activeRoute?.location === 'local' ? 'локально' : 'внешний';
  const source = activeRoute?.source ?? models.source ?? models.ai.source;
  const sourceLabel = source === 'env' ? 'переменные окружения' : 'сохранённые провайдеры';
  return {
    label: `${activeRoute?.model ?? models.ai.model ?? 'Модель'} · ${location}`,
    tone: 'on',
    title: `Провайдер: ${activeRoute?.label ?? models.ai.provider_label ?? '—'} · ${location} · источник: ${sourceLabel}`,
  };
}

function setupBanner(models: ModelsStatus): ChatBanner | null {
  if (!models.ai.enabled || !models.ai.configured) {
    return {
      title: 'ИИ-провайдер не настроен',
      message:
        'Добавьте провайдера модели в разделе «Настройки → ИИ и приватность» — теперь это можно сделать прямо в интерфейсе, без доступа к серверу. История диалогов доступна для чтения.',
      settingsLink: true,
    };
  }
  if (!models.workspace.allowed_for_workspace) {
    return {
      title: 'Внешняя модель закрыта для этого пространства',
      message:
        'Включите «Разрешить внешние ИИ-модели» в настройках пространства или используйте локальный маршрут. История диалогов доступна.',
      settingsLink: true,
    };
  }
  return null;
}

function pluralMessages(count: number): string {
  const mod10 = count % 10;
  const mod100 = count % 100;
  if (mod10 === 1 && mod100 !== 11) return 'сообщение';
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return 'сообщения';
  return 'сообщений';
}

function assistantSourceCount(thread: AIThreadWithCount): string {
  return `${thread.message_count} ${pluralMessages(thread.message_count)}`;
}

function MessageBubble({
  message,
  timeZone,
  onOpenEvent,
}: {
  message: AIMessage;
  timeZone: string;
  onOpenEvent: (eventId: string) => void;
}) {
  const isAssistant = message.role === 'assistant';
  const allowedRefs = useMemo(
    () => new Set(message.source_refs.map((ref) => ref.toLowerCase())),
    [message.source_refs],
  );
  const segments = useMemo(
    () => (isAssistant ? parseCitations(message.content) : []),
    [isAssistant, message.content],
  );
  const leftoverRefs = useMemo(
    () => (isAssistant ? remainingSourceRefs(message.content, message.source_refs) : []),
    [isAssistant, message.content, message.source_refs],
  );
  const createdLabel = formatRelative(message.created_at, timeZone);

  return (
    <div className={cn('msg-row', isAssistant ? 'msg-row--assistant' : 'msg-row--user')}>
      {isAssistant && (
        <span className="msg-avatar" aria-hidden="true">
          <LogoMark size={28} />
        </span>
      )}
      <div className="msg-stack">
        <div className={cn('msg-bubble', isAssistant ? 'msg-bubble--assistant' : 'msg-bubble--user')}>
          {isAssistant ? (
            segments.map((segment, index) =>
              segment.type === 'text' ? (
                <span key={`text-${index}`}>{segment.text}</span>
              ) : allowedRefs.has(segment.eventId) ? (
                <button
                  key={`cite-${index}-${segment.eventId}`}
                  type="button"
                  className="citation-pill"
                  onClick={() => onOpenEvent(segment.eventId)}
                  title="Открыть событие-источник"
                >
                  <BookOpen size={12} aria-hidden="true" />
                  <span>Источник</span>
                </button>
              ) : (
                <span
                  key={`cite-${index}-${segment.eventId}`}
                  className="citation-pill citation-pill--unavailable"
                  title="Этот источник недоступен в сообщении"
                >
                  <BookOpen size={12} aria-hidden="true" />
                  <span>Источник</span>
                </span>
              ),
            )
          ) : (
            message.content
          )}
        </div>

        {isAssistant && leftoverRefs.length > 0 && (
          <div className="msg-sources" aria-label="Источники ответа">
            <span className="msg-sources__label">
              <BookOpen size={12} aria-hidden="true" />
              Источники
            </span>
            {leftoverRefs.map((ref, index) => (
              <button
                key={ref}
                type="button"
                className="citation-pill"
                onClick={() => onOpenEvent(ref)}
                title="Открыть событие-источник"
              >
                <span>Источник{leftoverRefs.length > 1 ? ` ${index + 1}` : ''}</span>
              </button>
            ))}
          </div>
        )}

        <span className="msg-time" title={message.created_at}>
          {isAssistant ? 'SYNODA · ' : ''}
          {createdLabel}
        </span>
      </div>
      {!isAssistant && (
        <span className="msg-avatar msg-avatar--user" aria-hidden="true">
          Вы
        </span>
      )}
    </div>
  );
}

function TypingIndicator() {
  return (
    <div className="msg-row msg-row--assistant" role="status" aria-live="polite">
      <span className="msg-avatar" aria-hidden="true">
        <LogoMark size={28} />
      </span>
      <div className="typing-indicator">
        <span>SYNODA думает</span>
        <span className="typing-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      </div>
    </div>
  );
}

function ThreadSkeleton() {
  return (
    <div className="thread-skeleton" aria-label="Загружаем диалоги">
      {[0, 1, 2, 3].map((key) => (
        <div className="thread-skeleton__row" key={key}>
          <Skeleton width="72%" height={14} />
          <Skeleton width="46%" height={11} style={{ marginTop: 9 }} />
        </div>
      ))}
    </div>
  );
}

function ChatSkeleton() {
  return (
    <div className="assistant-messages assistant-messages--loading" aria-label="Загружаем сообщения">
      <div className="msg-row msg-row--assistant">
        <Skeleton width={28} height={28} radius={99} />
        <Skeleton width="64%" height={72} radius={16} />
      </div>
      <div className="msg-row msg-row--user">
        <Skeleton width="46%" height={48} radius={16} />
        <Skeleton width={28} height={28} radius={99} />
      </div>
      <div className="msg-row msg-row--assistant">
        <Skeleton width={28} height={28} radius={99} />
        <Skeleton width="74%" height={108} radius={16} />
      </div>
    </div>
  );
}

export default function AssistantPage() {
  const { user } = useAuth();
  const { workspaceId, currentWorkspace } = useWorkspace();
  const queryClient = useQueryClient();
  const toast = useToast();
  const tz = safeTimeZone(user?.timezone);
  const [searchParams, setSearchParams] = useSearchParams();
  const threadParam = searchParams.get('thread');
  const [composer, setComposer] = useState('');
  const [mobileView, setMobileView] = useState<'threads' | 'chat'>(() =>
    searchParams.get('thread') ? 'chat' : 'threads',
  );
  const [pendingSubmission, setPendingSubmission] = useState<{ threadId: string; content: string } | null>(null);
  const [failure, setFailure] = useState<{
    threadId: string;
    content: string;
    detail: string;
  } | null>(null);
  const [banner, setBanner] = useState<ChatBanner | null>(null);
  const [openEventId, setOpenEventId] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const pendingPromptRef = useRef<string | null>(null);
  const lastWorkspaceRef = useRef<string | null>(workspaceId);

  const setThreadParam = (threadId: string | null) => {
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (threadId) next.set('thread', threadId);
        else next.delete('thread');
        return next;
      },
      { replace: true },
    );
  };

  const threadsQuery = useQuery({
    queryKey: ['threads', workspaceId],
    queryFn: () => api.get<{ items: AIThreadWithCount[] }>('/agent/threads', { workspace_id: workspaceId }),
    enabled: Boolean(workspaceId),
  });
  const threads = threadsQuery.data?.items ?? [];
  const selectedThreadId = threadParam ?? threads[0]?.id ?? null;
  const activeThread = threads.find((thread) => thread.id === selectedThreadId) ?? null;

  const threadQuery = useQuery({
    queryKey: ['thread', selectedThreadId],
    queryFn: () => api.get<ThreadDetail>(`/agent/threads/${selectedThreadId}`),
    enabled: Boolean(selectedThreadId),
    staleTime: 10_000,
  });
  const messages = threadQuery.data?.messages ?? [];

  const modelsQuery = useQuery({
    queryKey: ['models', workspaceId],
    queryFn: () => api.get<ModelsStatus>('/settings/models', { workspace_id: workspaceId }),
    enabled: Boolean(workspaceId),
    staleTime: 60_000,
  });
  const modelChip = modelChipInfo(modelsQuery.data);

  // Reset conversation-scoped state only when the workspace actually changes.
  useEffect(() => {
    if (lastWorkspaceRef.current === workspaceId) return;
    lastWorkspaceRef.current = workspaceId;
    setThreadParam(null);
    setMobileView('threads');
    setComposer('');
    setPendingSubmission(null);
    setFailure(null);
    setBanner(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspaceId]);

  // Auto-grow the textarea up to a comfortable maximum.
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 168)}px`;
  }, [composer, selectedThreadId]);

  // Keep the newest message / typing indicator in view.
  useEffect(() => {
    const container = messagesRef.current;
    if (!container) return;
    container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
  }, [selectedThreadId, messages.length, pendingSubmission?.content, failure?.detail, threadQuery.isPending]);

  const createThreadMutation = useMutation({
    mutationFn: () => api.post<{ thread: AIThread }>('/agent/threads', { workspace_id: workspaceId }),
    onSuccess: (response) => {
      const prompt = pendingPromptRef.current;
      pendingPromptRef.current = null;
      setBanner(null);
      setFailure(null);
      setPendingSubmission(null);
      setThreadParam(response.thread.id);
      setMobileView('chat');
      setComposer(prompt ?? '');
      void queryClient.invalidateQueries({ queryKey: ['threads', workspaceId] });
      window.setTimeout(() => textareaRef.current?.focus(), 80);
    },
    onError: (error) => {
      pendingPromptRef.current = null;
      toast.error('Не удалось создать диалог', getErrorMessage(error));
    },
  });

  const sendMutation = useMutation({
    mutationFn: ({ threadId, content }: { threadId: string; content: string }) =>
      api.post<SendMessageResponse>(`/agent/threads/${threadId}/messages`, { content }),
    onSuccess: async (result, variables) => {
      setBanner(null);
      const failed = result.run.state === 'failed' || Boolean(result.error) || !result.message;
      if (failed) {
        setFailure({
          threadId: variables.threadId,
          content: variables.content,
          detail:
            result.error ||
            result.run.error ||
            'Модель не вернула ответ. Проверьте настройки ИИ и попробуйте ещё раз.',
        });
      } else {
        setFailure(null);
      }
      try {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['thread', variables.threadId] }),
          queryClient.invalidateQueries({ queryKey: ['threads', workspaceId] }),
          queryClient.invalidateQueries({ queryKey: ['usage', workspaceId] }),
          queryClient.invalidateQueries({ queryKey: ['dashboard', workspaceId] }),
        ]);
      } catch {
        // The history will catch up on the next refetch or SSE event.
      }
      setPendingSubmission(null);
    },
    onError: (error, variables) => {
      setBanner(describeAssistantError(error));
      setPendingSubmission(null);
      setFailure(null);
      setComposer((current) => current || variables.content);
      void queryClient.invalidateQueries({ queryKey: ['thread', variables.threadId] });
    },
  });

  // If the URL has an explicit thread, make sure the mobile layout opens the chat.
  useEffect(() => {
    if (threadParam) setMobileView('chat');
  }, [threadParam]);

  if (!workspaceId) return <NoWorkspaceState title="Ассистент" />;

  const sending = sendMutation.isPending;
  const creating = createThreadMutation.isPending;
  const isPendingHere = pendingSubmission?.threadId === selectedThreadId ? pendingSubmission : null;
  const failureHere = failure?.threadId === selectedThreadId ? failure : null;
  const lastMessage = messages[messages.length - 1];
  const pendingAlreadyInHistory =
    Boolean(isPendingHere) && lastMessage?.role === 'user' && lastMessage.content === isPendingHere?.content;
  const hasUserMessages = messages.some((message) => message.role === 'user');
  const showSuggestions =
    Boolean(selectedThreadId) && !threadQuery.isPending && !threadQuery.isError && !hasUserMessages && !isPendingHere;
  const infoBanner = banner ?? (modelsQuery.data ? setupBanner(modelsQuery.data) : null);
  const threadError = threadQuery.isError && selectedThreadId ? threadQuery.error : null;

  const startThread = (prompt?: string) => {
    if (creating) return;
    pendingPromptRef.current = prompt ?? null;
    createThreadMutation.mutate();
  };

  const selectThread = (threadId: string) => {
    if (sending) return;
    setThreadParam(threadId);
    setMobileView('chat');
    setComposer('');
    setBanner(null);
    setFailure(null);
    setPendingSubmission(null);
  };

  const submitMessage = () => {
    if (!selectedThreadId || sending || creating) return;
    const content = composer.trim();
    if (!content) return;
    setBanner(null);
    setFailure(null);
    setPendingSubmission({ threadId: selectedThreadId, content });
    setComposer('');
    sendMutation.mutate({ threadId: selectedThreadId, content });
  };

  const retryFailure = () => {
    if (!failureHere || sending) return;
    setBanner(null);
    setFailure(null);
    setPendingSubmission({ threadId: failureHere.threadId, content: failureHere.content });
    sendMutation.mutate({ threadId: failureHere.threadId, content: failureHere.content });
  };

  const applyPrompt = (prompt: string) => {
    setComposer(prompt);
    window.setTimeout(() => textareaRef.current?.focus(), 30);
  };

  return (
    <div className="page assistant-page">
      <div className="assistant-heading">
        <div>
          <div className="eyebrow">
            {currentWorkspace?.name ?? 'Пространство'} · интеллект
          </div>
          <h1 className="page-header__title">Ассистент</h1>
          <p className="page-header__description">
            Знает контекст пространства, опирается на источники и ничего не отправляет без вашего согласия.
          </p>
        </div>
        {modelChip && (
          <span
            className={cn('model-chip', `model-chip--${modelChip.tone}`)}
            title={modelChip.title}
          >
            <span className="status-dot" aria-hidden="true" />
            <span className="model-chip__label">{modelChip.label}</span>
          </span>
        )}
      </div>

      <div className={cn('assistant-layout card', mobileView === 'chat' && 'is-mobile-chat')}>
        <aside className="assistant-threads" aria-label="Диалоги">
          <div className="assistant-threads__top">
            <div>
              <div className="eyebrow">История</div>
              <h2 className="assistant-pane-title">Диалоги</h2>
            </div>
            <Button
              variant="primary"
              size="sm"
              leftIcon={<Plus size={15} aria-hidden="true" />}
              loading={creating}
              onClick={() => startThread()}
            >
              Новый диалог
            </Button>
          </div>

          {threadsQuery.isPending && <ThreadSkeleton />}

          {threadsQuery.isError && (
            <ErrorState
              compact
              title="Диалоги недоступны"
              message={getErrorMessage(threadsQuery.error)}
              onRetry={() => void threadsQuery.refetch()}
            />
          )}

          {!threadsQuery.isPending && !threadsQuery.isError && threads.length === 0 && (
            <EmptyState
              compact
              icon={MessageSquare}
              title="Диалогов пока нет"
              description="Начните первый разговор — SYNODA ответит с опорой на события, задачи и память пространства."
              action={
                <Button
                  variant="primary"
                  size="sm"
                  leftIcon={<Plus size={15} aria-hidden="true" />}
                  loading={creating}
                  onClick={() => startThread()}
                >
                  Начать диалог
                </Button>
              }
            />
          )}

          {!threadsQuery.isPending && !threadsQuery.isError && threads.length > 0 && (
            <div className="thread-list">
              {threads.map((thread) => {
                const active = thread.id === selectedThreadId;
                return (
                  <button
                    key={thread.id}
                    type="button"
                    className={cn('thread-item', active && 'is-active')}
                    onClick={() => selectThread(thread.id)}
                    disabled={sending}
                    aria-current={active ? 'true' : undefined}
                    title={thread.title}
                  >
                    <span className="thread-item__title">{thread.title || 'Без названия'}</span>
                    <span className="thread-item__meta">
                      {assistantSourceCount(thread)} · {formatRelative(thread.updated_at, tz)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </aside>

        <section className="assistant-chat" aria-label="Диалог с ассистентом">
          <header className="assistant-chat__head">
            <button
              type="button"
              className="icon-btn assistant-back"
              onClick={() => setMobileView('threads')}
              aria-label="К списку диалогов"
              title="К диалогам"
            >
              <ArrowLeft size={19} aria-hidden="true" />
            </button>
            <div className="assistant-chat__title-wrap">
              <div className="eyebrow">SYNODA · ассистент</div>
              <h2 className="assistant-chat__title">
                {activeThread?.title ?? (selectedThreadId ? 'Диалог' : 'Новый разговор')}
              </h2>
            </div>
            {modelChip && (
              <span
                className={cn('model-chip model-chip--compact', `model-chip--${modelChip.tone}`)}
                title={modelChip.title}
              >
                <span className="status-dot" aria-hidden="true" />
                <span className="model-chip__label">{modelChip.label}</span>
              </span>
            )}
          </header>

          {infoBanner && (
            <div className="assistant-banner" role="alert">
              <AlertTriangle size={18} aria-hidden="true" />
              <div className="assistant-banner__copy">
                <div className="assistant-banner__title">{infoBanner.title}</div>
                <p className="assistant-banner__text">{infoBanner.message}</p>
              </div>
              {infoBanner.settingsLink && (
                <Link to="/settings#ai" className="assistant-banner__link">
                  <span>Настройки ИИ</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </Link>
              )}
            </div>
          )}

          {!selectedThreadId ? (
            <div className="assistant-empty-chat">
              <span className="assistant-empty-chat__mark" aria-hidden="true">
                <LogoMark size={56} />
              </span>
              <div className="eyebrow">Тихий старт</div>
              <h2 className="assistant-empty-chat__title">Спросите. SYNODA поможет разобраться.</h2>
              <p className="assistant-empty-chat__text">
                Ассистент видит события, задачи и календарь выбранного пространства. Он объяснит, что происходит,
                найдёт нужное и подготовит черновик — но решение останется за вами.
              </p>
              <Button
                variant="primary"
                size="lg"
                loading={creating}
                onClick={() => startThread()}
                leftIcon={<Sparkles size={18} aria-hidden="true" />}
              >
                Начать диалог
              </Button>
              <div className="assistant-prompts assistant-prompts--empty">
                <span className="assistant-prompts__label">Или начните с вопроса</span>
                <div className="assistant-prompts__list">
                  {PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      className="prompt-chip"
                      disabled={creating}
                      onClick={() => startThread(prompt)}
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ) : threadError ? (
            <div className="assistant-chat__state">
              <ErrorState
                title="Не удалось открыть диалог"
                message={getErrorMessage(threadError)}
                onRetry={() => void threadQuery.refetch()}
              />
              <Button
                variant="secondary"
                onClick={() => {
                  setThreadParam(null);
                  setMobileView('threads');
                }}
              >
                К списку диалогов
              </Button>
            </div>
          ) : threadQuery.isPending ? (
            <ChatSkeleton />
          ) : (
            <div className="assistant-messages" ref={messagesRef} aria-live="polite" aria-label="Сообщения диалога">
              {messages.length === 0 && (
                <div className="assistant-chat__empty-history">
                  <p>В этом диалоге пока нет сообщений. Задайте первый вопрос.</p>
                </div>
              )}
              {messages.map((message) => (
                <MessageBubble
                  key={message.id}
                  message={message}
                  timeZone={tz}
                  onOpenEvent={setOpenEventId}
                />
              ))}
              {isPendingHere && !pendingAlreadyInHistory && (
                <div className="msg-row msg-row--user">
                  <div className="msg-stack">
                    <div className="msg-bubble msg-bubble--user">{isPendingHere.content}</div>
                    <span className="msg-time">отправляется…</span>
                  </div>
                  <span className="msg-avatar msg-avatar--user" aria-hidden="true">
                    Вы
                  </span>
                </div>
              )}
              {isPendingHere && <TypingIndicator />}
              {failureHere && !isPendingHere && (
                <div className="msg-error-card" role="alert">
                  <span className="msg-error-card__icon" aria-hidden="true">
                    <AlertTriangle size={19} />
                  </span>
                  <div className="msg-error-card__copy">
                    <div className="msg-error-card__title">Ассистент не завершил ответ</div>
                    <p className="msg-error-card__detail">{failureHere.detail}</p>
                    <p className="msg-error-card__hint">
                      Проверьте настройки ИИ и попробуйте снова — история диалога сохранена.
                    </p>
                    <div className="msg-error-card__actions">
                      <Button variant="secondary" size="sm" onClick={retryFailure} loading={sending}>
                        Повторить запрос
                      </Button>
                      <Link to="/settings#ai" className="text-link">
                        <span>Настройки ИИ</span>
                        <ArrowUpRight size={14} aria-hidden="true" />
                      </Link>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {selectedThreadId && !threadError && !threadQuery.isPending && (
            <div className="assistant-composer-wrap">
              {showSuggestions && (
                <div className="assistant-prompts" aria-label="Подсказки для начала разговора">
                  <span className="assistant-prompts__label">Попробуйте спросить</span>
                  <div className="assistant-prompts__list">
                    {PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        className="prompt-chip"
                        disabled={sending}
                        onClick={() => applyPrompt(prompt)}
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <form
                className="assistant-composer"
                onSubmit={(event) => {
                  event.preventDefault();
                  submitMessage();
                }}
              >
                <textarea
                  ref={textareaRef}
                  className="assistant-composer__input"
                  rows={1}
                  value={composer}
                  onChange={(event) => setComposer(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                      event.preventDefault();
                      submitMessage();
                    }
                  }}
                  placeholder={sending ? 'SYNODA думает…' : 'Спросите о событиях, задачах или планах…'}
                  aria-label="Сообщение ассистенту"
                  maxLength={8000}
                  disabled={sending || creating}
                />
                <button
                  type="submit"
                  className="assistant-composer__send"
                  disabled={!composer.trim() || sending || creating}
                  aria-label="Отправить сообщение"
                  title="Отправить (Enter)"
                >
                  <Send size={18} aria-hidden="true" />
                </button>
              </form>
              <div className="assistant-composer__hint">
                <span>
                  <kbd>Enter</kbd> — отправить · <kbd>Shift</kbd> + <kbd>Enter</kbd> — новая строка
                </span>
                <span>Ответы могут содержать неточности — проверяйте источники.</span>
              </div>
            </div>
          )}
        </section>
      </div>

      <EventDrawer eventId={openEventId} onClose={() => setOpenEventId(null)} />
    </div>
  );
}
