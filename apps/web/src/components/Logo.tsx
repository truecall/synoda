import { cn } from './ui';

export function LogoMark({
  size = 40,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      className={cn('logo-mark', className)}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      role="img"
      aria-label="SYNODA"
      focusable="false"
    >
      <circle cx="24" cy="24" r="23" fill="#173f35" />
      <circle cx="24" cy="24" r="23" fill="none" stroke="#d7bf8e" strokeOpacity="0.35" strokeWidth="1" />
      <circle cx="24" cy="24" r="18.2" fill="none" stroke="#f2e8d2" strokeOpacity="0.5" strokeWidth="0.9" />
      {[0, 90, 180, 270].map((angle) => (
        <line
          key={angle}
          x1="24"
          y1="3.9"
          x2="24"
          y2="7"
          stroke="#f2e8d2"
          strokeWidth="1.2"
          strokeLinecap="round"
          transform={`rotate(${angle} 24 24)`}
        />
      ))}
      {[45, 135, 225, 315].map((angle) => (
        <line
          key={angle}
          x1="24"
          y1="4.6"
          x2="24"
          y2="6.8"
          stroke="#d7bf8e"
          strokeOpacity="0.75"
          strokeWidth="0.9"
          strokeLinecap="round"
          transform={`rotate(${angle} 24 24)`}
        />
      ))}
      <path
        d="M24 13.2 33.6 32.2 14.4 32.2Z"
        fill="none"
        stroke="#d7bf8e"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <path d="M24 17.2 27.6 24 24 30.8 20.4 24Z" fill="#f2e8d2" />
      <path d="M24 17.2 27.6 24 24 24Z" fill="#d7bf8e" />
      <circle cx="24" cy="24" r="1.25" fill="#173f35" />
      <circle cx="24" cy="13.2" r="2.25" fill="#d7bf8e" />
      <circle cx="33.6" cy="32.2" r="2.05" fill="#f2e8d2" />
      <circle cx="14.4" cy="32.2" r="2.05" fill="#f2e8d2" />
    </svg>
  );
}

export function Logo({
  size = 34,
  className,
  showTagline = false,
}: {
  size?: number;
  className?: string;
  showTagline?: boolean;
}) {
  return (
    <span className={cn('logo', className)}>
      <LogoMark size={size} />
      <span className="logo__text">
        <span className="logo__word">SYNODA</span>
        {showTagline && <span className="logo__tagline">Личный командный центр</span>}
      </span>
    </span>
  );
}
