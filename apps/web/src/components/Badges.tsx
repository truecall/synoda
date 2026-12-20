import {
  ArrowDown,
  ArrowUp,
  Ban,
  CheckCircle2,
  CircleHelp,
  Clock3,
  KeyRound,
  LoaderCircle,
  Minus,
  OctagonAlert,
  Pause,
  ShieldAlert,
  TimerOff,
  TriangleAlert,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import {
  ACTION_STATE_LABEL,
  INTEGRATION_STATUS_LABEL,
  MEMORY_STATUS_LABEL,
  MEMORY_TYPE_LABEL,
  OBSERVATION_STATUS_LABEL,
  PRIORITY_HINT,
  PRIORITY_LABEL,
} from '../lib/labels';
import type {
  ActionState,
  IntegrationStatus,
  MemoryStatus,
  MemoryType,
  Priority,
} from '../lib/types';
import { Badge, type BadgeTone } from './ui';

const PRIORITY_ICON: Record<Priority, LucideIcon> = {
  critical: OctagonAlert,
  high: ArrowUp,
  normal: Minus,
  low: ArrowDown,
};

export function PriorityBadge({ priority, compact = false }: { priority: Priority | string; compact?: boolean }) {
  const known = (['critical', 'high', 'normal', 'low'] as string[]).includes(priority);
  const value: Priority = known ? (priority as Priority) : 'normal';
  const Icon = PRIORITY_ICON[value];
  return (
    <span
      className={`priority-badge priority-badge--${value}${compact ? ' priority-badge--compact' : ''}`}
      title={PRIORITY_HINT[value]}
    >
      <Icon size={12} strokeWidth={2.5} aria-hidden="true" />
      <span>{known ? PRIORITY_LABEL[value] : priority}</span>
    </span>
  );
}

function statusBadge(tone: BadgeTone, icon: LucideIcon, label: string, className?: string) {
  const Icon = icon;
  return (
    <Badge tone={tone} icon={<Icon size={12} aria-hidden="true" />} className={className}>
      {label}
    </Badge>
  );
}

const INTEGRATION_TONE: Record<IntegrationStatus, BadgeTone> = {
  active: 'green',
  paused: 'neutral',
  degraded: 'amber',
  auth_required: 'red',
  disabled: 'neutral',
};

const INTEGRATION_ICON: Record<IntegrationStatus, LucideIcon> = {
  active: CheckCircle2,
  paused: Pause,
  degraded: TriangleAlert,
  auth_required: KeyRound,
  disabled: Ban,
};

export function IntegrationStatusBadge({ status }: { status: IntegrationStatus | string }) {
  const known = status in INTEGRATION_STATUS_LABEL;
  const value = (known ? status : 'disabled') as IntegrationStatus;
  return statusBadge(
    INTEGRATION_TONE[value],
    INTEGRATION_ICON[value],
    known ? INTEGRATION_STATUS_LABEL[value] : status,
  );
}

const ACTION_TONE: Record<ActionState, BadgeTone> = {
  awaiting_approval: 'amber',
  executing: 'blue',
  succeeded: 'green',
  failed: 'red',
  unknown: 'violet',
  rejected: 'neutral',
  expired: 'neutral',
};

const ACTION_ICON: Record<ActionState, LucideIcon> = {
  awaiting_approval: Clock3,
  executing: LoaderCircle,
  succeeded: CheckCircle2,
  failed: XCircle,
  unknown: CircleHelp,
  rejected: Ban,
  expired: TimerOff,
};

export function ActionStateBadge({ state }: { state: ActionState | string }) {
  const known = state in ACTION_STATE_LABEL;
  const value = (known ? state : 'unknown') as ActionState;
  return statusBadge(ACTION_TONE[value], ACTION_ICON[value], known ? ACTION_STATE_LABEL[value] : state);
}

export function RiskBadge({ risk = 'R2' }: { risk?: string }) {
  return (
    <Badge tone="red" icon={<ShieldAlert size={12} aria-hidden="true" />} title="Действие с внешним эффектом требует подтверждения">
      {risk} · риск
    </Badge>
  );
}

export function ObservationStatusBadge({ status }: { status: string }) {
  const tone: BadgeTone = status === 'active' ? 'green' : status === 'paused' ? 'amber' : 'neutral';
  const Icon: LucideIcon = status === 'active' ? CheckCircle2 : status === 'paused' ? Pause : TimerOff;
  return statusBadge(tone, Icon, OBSERVATION_STATUS_LABEL[status] ?? status);
}

const MEMORY_STATUS_TONE: Record<MemoryStatus, BadgeTone> = {
  proposed: 'amber',
  confirmed: 'green',
  disputed: 'red',
  retired: 'neutral',
};

export function MemoryStatusBadge({ status }: { status: MemoryStatus | string }) {
  const known = status in MEMORY_STATUS_LABEL;
  const value = (known ? status : 'proposed') as MemoryStatus;
  const Icon: LucideIcon =
    value === 'confirmed'
      ? CheckCircle2
      : value === 'disputed'
        ? TriangleAlert
        : value === 'retired'
          ? Ban
          : Clock3;
  return statusBadge(MEMORY_STATUS_TONE[value], Icon, known ? MEMORY_STATUS_LABEL[value] : status);
}

export function MemoryTypeBadge({ type }: { type: MemoryType | string }) {
  const label = MEMORY_TYPE_LABEL[type as MemoryType] ?? type;
  return <Badge tone="outline">{label}</Badge>;
}
