'use client';

import {
  CircleCheck,
  CircleQuestionMark,
  LoaderCircle,
  OctagonX,
  RefreshCw,
  TriangleExclamationPoint,
  type LucideIcon,
} from 'lucide-react';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { fmtM } from '@/lib/format';
import { DANGER_COLORS, DANGER_LABEL, RISK_COLORS, RISK_LABEL, formatLevel } from '@/lib/risk';
import type { DangerLevel, DangerSubdivision, RiskClass } from '@/lib/types';

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

/** Darker text tone for each verdict, readable on white and on the verdict's own light tint. */
export const RISK_INK: Record<RiskClass, string> = {
  green: '#15803d',
  orange: '#b45309',
  red: '#be123c',
  unknown: '#475569',
};

export const RISK_ICON: Record<RiskClass, LucideIcon> = {
  green: CircleCheck,
  orange: TriangleExclamationPoint,
  red: OctagonX,
  unknown: CircleQuestionMark,
};

export function riskColor(cls: RiskClass): string {
  return (RISK_COLORS as Record<string, string>)[cls] ?? '#94a3b8';
}

export function riskLabel(cls: RiskClass): string {
  return (RISK_LABEL as Record<string, string>)[cls] ?? 'No rating';
}

/** The verdict in words; with `upTo` the height it holds for, and that the top is Not today. */
export function verdictText(cls: RiskClass, upTo?: number | null): string {
  return upTo == null ? riskLabel(cls) : `${riskLabel(cls)} up to ${fmtM(upTo)}, ${riskLabel('red')} above`;
}

export function dangerColor(level: number): string {
  return (DANGER_COLORS as Record<number, string>)[level] ?? '#cbd5e1';
}

export function dangerLabel(level: number): string {
  return (DANGER_LABEL as Record<number, string>)[level] ?? 'No bulletin';
}

/** Small round marker with the verdict icon; never colour-only (icon shape differs per class). */
export function RiskMark({
  cls,
  size = 28,
  className,
  title,
  upTo,
}: {
  cls: RiskClass;
  size?: number;
  className?: string;
  title?: string;
  /** Be careful only up to this height (m), the top is Not today: a red ring, and the height in the name. */
  upTo?: number | null;
}) {
  const Icon = RISK_ICON[cls];
  return (
    <span
      className={cx('inline-flex shrink-0 items-center justify-center rounded-full', className)}
      style={{
        width: size,
        height: size,
        background: riskColor(cls),
        ...(upTo != null ? { boxShadow: `0 0 0 ${size >= 26 ? 2.5 : 2}px ${riskColor('red')}` } : {}),
      }}
      role="img"
      aria-label={title ?? verdictText(cls, upTo)}
    >
      <Icon size={Math.round(size * 0.58)} strokeWidth={2.4} color="#fff" aria-hidden />
    </span>
  );
}

/** "Up to 2535 m" next to a tour that is Be careful only up to there. */
export function UpToTag({ m, className }: { m: number; className?: string }) {
  return (
    <span className={cx('tabular font-semibold', className)} style={{ color: RISK_INK.orange }}>
      Up to {fmtM(m)}
    </span>
  );
}

/** EAWS danger level square: colour + number (+ subdivision). */
export function DangerBadge({
  level,
  sub,
  size = 'md',
  className,
}: {
  level: DangerLevel | 0;
  sub?: DangerSubdivision;
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}) {
  const dims = size === 'lg' ? 'h-11 min-w-[44px] text-lg' : size === 'sm' ? 'h-6 min-w-[24px] text-xs' : 'h-8 min-w-[32px] text-sm';
  if (!level) {
    return (
      <span
        className={cx('inline-flex items-center justify-center rounded-lg bg-slate-200 px-1 font-semibold text-slate-500', dims, className)}
        aria-label="No danger level"
      >
        –
      </span>
    );
  }
  const dark = level >= 4;
  return (
    <span
      className={cx(
        'tabular inline-flex items-center justify-center rounded-lg px-1 font-bold ring-1 ring-inset ring-black/10',
        dark ? 'text-white' : 'text-slate-900',
        dims,
        className,
      )}
      style={{ background: dangerColor(level) }}
      aria-label={`Danger level ${formatLevel(level, sub)}, ${dangerLabel(level)}`}
    >
      {formatLevel(level, sub)}
    </span>
  );
}

export const IconButton = forwardRef<
  HTMLButtonElement,
  ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean; children: ReactNode }
>(function IconButton({ label, active, className, children, ...rest }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      className={cx(
        'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full transition-colors duration-150',
        active ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-900/5 active:bg-slate-900/10',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
});

export function Chip({
  active,
  onClick,
  children,
  label,
  className,
  paused = false,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  label?: string;
  className?: string;
  /**
   * Shown but not usable for now (e.g. "Favourable only" on a day without verdicts): faded, aria-disabled (still
   * focusable, unlike `disabled`), and a tap does nothing. Pass `active` false meanwhile: a paused filter is not in
   * effect, so it must neither look nor be announced as pressed (the caller keeps the setting).
   */
  paused?: boolean;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      aria-label={label}
      aria-disabled={paused || undefined}
      onClick={paused ? undefined : onClick}
      className={cx(
        // 36 px pill, 44 px hit area (the ::before reaches 4 px above and below; the row leaves room for it).
        "relative inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-[13px] font-medium transition-colors duration-150 before:absolute before:inset-x-0 before:-inset-y-1 before:content-['']",
        active
          ? 'bg-slate-900 text-white'
          : paused
            ? 'bg-slate-900/[0.05] text-slate-700'
            : 'bg-slate-900/[0.05] text-slate-700 hover:bg-slate-900/[0.08] active:bg-slate-900/[0.12]',
        paused && 'cursor-default opacity-40',
        className,
      )}
    >
      {children}
    </button>
  );
}

/** Static info chip (difficulty, gain, distance…). */
export function Tag({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
  return (
    <span
      title={title}
      className={cx(
        'tabular inline-flex h-7 items-center gap-1 whitespace-nowrap rounded-full bg-slate-900/[0.05] px-2.5 text-[13px] font-medium text-slate-700',
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Spinner({ size = 16, className }: { size?: number; className?: string }) {
  return <LoaderCircle size={size} className={cx('animate-spin text-slate-400', className)} aria-hidden />;
}

export function Section({
  title,
  aside,
  children,
  className,
  id,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
  className?: string;
  id?: string;
}) {
  return (
    <section className={cx('border-t border-slate-900/[0.06] px-5 py-5', className)} aria-labelledby={id}>
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h3 id={id} className="text-[17px] font-semibold tracking-[-0.01em] text-slate-900">
          {title}
        </h3>
        {aside ? <div className="text-[13px] text-slate-500">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** Calm inline notice for missing live data. */
export function Quiet({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-2xl bg-slate-900/[0.04] px-4 py-3 text-[14px] text-slate-600">
      <span>{children}</span>
      {action}
    </div>
  );
}

/** Retry control: compact on screen, 44 px tall to tap (the negative margin keeps the line height). */
export function RetryButton({ onClick, small, label = 'Retry' }: { onClick: () => void; small?: boolean; label?: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx(
        '-my-3 inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 font-medium text-sky-700 hover:bg-sky-50 active:bg-sky-100',
        small ? '-ml-1 text-[13px]' : 'text-[14px]',
      )}
    >
      <RefreshCw size={small ? 13 : 14} aria-hidden /> {label}
    </button>
  );
}

/** What the user must know about the live data on screen (outdated bulletin, day not covered…). */
export interface LiveNote {
  text: string;
  /** Offer a Retry (the data could not be refreshed). */
  retry?: boolean;
  /** A refresh is running. */
  busy?: boolean;
}

export function LiveNoteLine({ note, onRetry, className }: { note: LiveNote; onRetry?: () => void; className?: string }) {
  return (
    <p className={cx('flex flex-wrap items-center gap-x-1.5 text-[13px] leading-snug text-amber-800', className)} role="status">
      <span>{note.text}</span>
      {note.busy ? <Spinner size={13} className="text-amber-700" /> : note.retry && onRetry ? <RetryButton small onClick={onRetry} /> : null}
    </p>
  );
}

export function SkeletonLine({ className }: { className?: string }) {
  const rounded = className && /\brounded-/.test(className) ? '' : 'rounded-full';
  return <div className={cx('animate-shimmer bg-slate-200/80', rounded, className)} aria-hidden />;
}

/** Severity dot + text, used for reasons and condition flags. */
export function FlagLine({ severity, text }: { severity: RiskClass; text: string }) {
  const Icon = RISK_ICON[severity];
  return (
    <li className="flex gap-2.5 text-[14px] leading-snug text-slate-700">
      <Icon size={16} strokeWidth={2.2} className="mt-[2px] shrink-0" style={{ color: riskColor(severity) }} aria-label={riskLabel(severity)} />
      <span>{text}</span>
    </li>
  );
}
