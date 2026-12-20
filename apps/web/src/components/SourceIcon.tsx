import {
  Boxes,
  CalendarDays,
  FlaskConical,
  Inbox,
  ListTodo,
  Mail,
  Server,
  Send,
  Webhook,
  type LucideIcon,
} from 'lucide-react';
import { cn } from './ui';

const SOURCE_ICON: Record<string, LucideIcon> = {
  imap: Mail,
  bitrix24: ListTodo,
  ics: CalendarDays,
  webhook: Webhook,
  demo: FlaskConical,
  mcp: Server,
  telegram: Send,
  local: Inbox,
  email: Mail,
};

const SOURCE_TONE: Record<string, string> = {
  imap: 'clay',
  bitrix24: 'blue',
  ics: 'moss',
  webhook: 'violet',
  demo: 'amber',
  mcp: 'blue',
  telegram: 'clay',
  local: 'ink',
  email: 'clay',
};

export function sourceIconFor(type: string): LucideIcon {
  return SOURCE_ICON[type] ?? Boxes;
}

export function SourceIcon({
  type,
  size = 'md',
  className,
}: {
  type: string;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const Icon = sourceIconFor(type);
  const tone = SOURCE_TONE[type] ?? 'ink';
  return (
    <span className={cn('source-icon', `source-icon--${size}`, `source-icon--${tone}`, className)} aria-hidden="true">
      <Icon size={size === 'sm' ? 14 : size === 'lg' ? 24 : 18} strokeWidth={1.9} />
    </span>
  );
}
