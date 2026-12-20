import type {
  ButtonHTMLAttributes,
  CSSProperties,
  ReactNode,
} from 'react';
import {
  AlertTriangle,
  Inbox,
  LoaderCircle,
  RefreshCw,
  type LucideIcon,
} from 'lucide-react';

export function cn(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
type ButtonSize = 'sm' | 'md' | 'lg' | 'icon' | 'icon-sm';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  leftIcon?: ReactNode;
  rightIcon?: ReactNode;
  block?: boolean;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  leftIcon,
  rightIcon,
  block = false,
  className,
  children,
  disabled,
  type = 'button',
  ...rest
}: ButtonProps) {
  const iconSize = size === 'sm' ? 15 : 17;
  const iconOnly = size === 'icon' || size === 'icon-sm';
  return (
    <button
      type={type}
      className={cn('btn', `btn--${variant}`, `btn--${size}`, block && 'btn--block', className)}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? (
        <LoaderCircle className="btn__spinner" size={iconSize} aria-hidden="true" />
      ) : (
        leftIcon
      )}
      {!iconOnly && <span className="btn__label">{children}</span>}
      {!loading && rightIcon}
    </button>
  );
}

export type BadgeTone =
  | 'neutral'
  | 'ink'
  | 'green'
  | 'amber'
  | 'red'
  | 'blue'
  | 'violet'
  | 'outline';

export function Badge({
  children,
  tone = 'neutral',
  icon,
  className,
  title,
}: {
  children: ReactNode;
  tone?: BadgeTone;
  icon?: ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span className={cn('badge', `badge--${tone}`, className)} title={title}>
      {icon}
      <span>{children}</span>
    </span>
  );
}

export function Spinner({ size = 20, label = 'Загрузка' }: { size?: number; label?: string }) {
  return (
    <span className="spinner" role="status" aria-label={label}>
      <LoaderCircle size={size} aria-hidden="true" />
    </span>
  );
}

export function Skeleton({
  width,
  height,
  radius,
  className,
  style,
}: {
  width?: string | number;
  height?: string | number;
  radius?: string | number;
  className?: string;
  style?: CSSProperties;
}) {
  const mergedStyle: CSSProperties = {
    width,
    height,
    borderRadius: radius,
    ...style,
  };
  return <span className={cn('skeleton', className)} style={mergedStyle} aria-hidden="true" />;
}

export function EmptyState({
  icon: Icon = Inbox,
  title,
  description,
  action,
  compact = false,
  className,
}: {
  icon?: LucideIcon;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <div className={cn('empty-state', compact && 'empty-state--compact', className)}>
      <span className="empty-state__icon" aria-hidden="true">
        <Icon size={compact ? 22 : 28} strokeWidth={1.6} />
      </span>
      <h3 className="empty-state__title">{title}</h3>
      {description && <div className="empty-state__description">{description}</div>}
      {action && <div className="empty-state__action">{action}</div>}
    </div>
  );
}

export function ErrorState({
  title = 'Не удалось загрузить данные',
  message,
  onRetry,
  retryLabel = 'Повторить',
  compact = false,
}: {
  title?: string;
  message?: string;
  onRetry?: () => void;
  retryLabel?: string;
  compact?: boolean;
}) {
  return (
    <div className={cn('error-state', compact && 'error-state--compact')} role="alert">
      <span className="error-state__icon" aria-hidden="true">
        <AlertTriangle size={compact ? 18 : 22} />
      </span>
      <div className="error-state__body">
        <h3 className="error-state__title">{title}</h3>
        {message && <p className="error-state__message">{message}</p>}
      </div>
      {onRetry && (
        <Button
          variant="secondary"
          size="sm"
          onClick={onRetry}
          leftIcon={<RefreshCw size={14} aria-hidden="true" />}
        >
          {retryLabel}
        </Button>
      )}
    </div>
  );
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  className,
}: {
  eyebrow?: ReactNode;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn('page-header', className)}>
      <div className="page-header__text">
        {eyebrow && <div className="eyebrow page-header__eyebrow">{eyebrow}</div>}
        <h1 className="page-header__title">{title}</h1>
        {description && <p className="page-header__description">{description}</p>}
      </div>
      {actions && <div className="page-header__actions">{actions}</div>}
    </header>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
  count?: number;
  title?: string;
  disabled?: boolean;
}

export function Segmented<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  className,
}: {
  options: Array<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  className?: string;
}) {
  return (
    <div className={cn('segmented', `segmented--${size}`, className)} role="group" aria-label={ariaLabel}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            className={cn('segmented__item', active && 'is-active')}
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            title={option.title}
            disabled={option.disabled}
          >
            {option.icon}
            <span>{option.label}</span>
            {option.count !== undefined && <span className="segmented__count">{option.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

export interface TabOption<T extends string> {
  value: T;
  label: string;
  count?: number;
}

export function Tabs<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className,
}: {
  options: Array<TabOption<T>>;
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <div className={cn('tabs', className)} role="tablist" aria-label={ariaLabel}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            className={cn('tab', active && 'is-active')}
            onClick={() => onChange(option.value)}
            onKeyDown={(event) => {
              const index = options.findIndex((item) => item.value === option.value);
              if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
              event.preventDefault();
              const nextIndex =
                event.key === 'ArrowRight'
                  ? (index + 1) % options.length
                  : (index - 1 + options.length) % options.length;
              const next = options[nextIndex];
              if (next) onChange(next.value);
            }}
          >
            <span>{option.label}</span>
            {option.count !== undefined && <span className="tab__count">{option.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  description,
  disabled = false,
  hideLabel = false,
  ariaLabel,
  className,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  hideLabel?: boolean;
  ariaLabel?: string;
  className?: string;
}) {
  return (
    <label className={cn('switch-row', disabled && 'is-disabled', className)}>
      <input
        type="checkbox"
        role="switch"
        className="switch-input"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        disabled={disabled}
        aria-label={hideLabel ? ariaLabel : undefined}
      />
      <span className="switch-track" aria-hidden="true">
        <span className="switch-thumb" />
      </span>
      {!hideLabel && (
        <span className="switch-copy">
          {label && <span className="switch-label">{label}</span>}
          {description && <span className="switch-description">{description}</span>}
        </span>
      )}
    </label>
  );
}

export function Field({
  label,
  hint,
  error,
  required = false,
  optional = false,
  children,
  className,
}: {
  label: ReactNode;
  hint?: ReactNode;
  error?: string | null;
  required?: boolean;
  optional?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={cn('field', error && 'field--error', className)}>
      <span className="field__label">
        {label}
        {required && (
          <span className="field__required" aria-hidden="true">
            *
          </span>
        )}
        {optional && <span className="field__optional">необязательно</span>}
      </span>
      {children}
      {hint && <span className="field__hint">{hint}</span>}
      {error && (
        <span className="field__error" role="alert">
          {error}
        </span>
      )}
    </label>
  );
}

export function FormError({ message }: { message?: string | null }) {
  if (!message) return null;
  return (
    <div className="form-error" role="alert">
      <AlertTriangle size={16} aria-hidden="true" />
      <span>{message}</span>
    </div>
  );
}
