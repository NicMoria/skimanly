'use client';

import { TriangleAlert } from 'lucide-react';
import { useId, useRef, type KeyboardEvent } from 'react';
import { FRESH_STEPS, SNOW_STEPS, type FreshStep, type SnowStep } from '@/lib/routes';
import Modal from './Modal';
import { newSnowOffText } from './TourListPanel';
import { RetryButton, Spinner, cx } from './ui';

export interface SnowFilterValue {
  depth: 0 | SnowStep; // minimum snow depth (cm), 0 = any
  fresh: 0 | FreshStep; // minimum new snow in 3 days (cm), 0 = any
}

/** Status of the SLF snow data behind the filters. `noNewSnow`: stations loaded, SLF's daily new snow didn't. */
export type SnowDataStatus = 'idle' | 'loading' | 'ok' | 'error' | 'noNewSnow';

const DEPTH_OPTIONS: { value: 0 | SnowStep; label: string; aria: string }[] = [
  { value: 0, label: 'Any', aria: 'Any snow depth' },
  ...SNOW_STEPS.map((cm) => ({ value: cm, label: `${cm}+ cm`, aria: `At least ${cm} cm deep` })),
];

const FRESH_OPTIONS: { value: 0 | FreshStep; label: string; aria: string }[] = [
  { value: 0, label: 'Any', aria: 'Any new snow' },
  ...FRESH_STEPS.map((cm) => ({ value: cm, label: `${cm}+ cm`, aria: `At least ${cm} cm new` })),
];

/** Row of 44 px segments as a radio group: arrow keys move the choice, one tab stop. */
function Segmented<T extends number>({
  options,
  value,
  onChange,
  labelId,
  hintId,
}: {
  options: { value: T; label: string; aria: string }[];
  value: T;
  onChange: (v: T) => void;
  labelId: string;
  hintId: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const at = Math.max(0, options.findIndex((o) => o.value === value));
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const n = options.length;
    const next =
      e.key === 'ArrowRight' || e.key === 'ArrowDown'
        ? (at + 1) % n
        : e.key === 'ArrowLeft' || e.key === 'ArrowUp'
          ? (at - 1 + n) % n
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? n - 1
              : -1;
    if (next < 0) return;
    e.preventDefault();
    onChange(options[next].value);
    refs.current[next]?.focus();
  };
  return (
    <div
      role="radiogroup"
      aria-labelledby={labelId}
      aria-describedby={hintId}
      className="grid gap-1 rounded-2xl bg-slate-900/[0.05] p-1"
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((o, i) => {
        const on = i === at;
        return (
          <button
            key={o.value}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={o.aria}
            tabIndex={on ? 0 : -1}
            onClick={() => onChange(o.value)}
            onKeyDown={onKey}
            className={cx(
              'tabular h-11 min-w-0 whitespace-nowrap rounded-xl px-1 text-[14px] font-medium transition-colors duration-150',
              on ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-900/[0.06] active:bg-slate-900/[0.1]',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

/** Snow filters for the tour list: depth and new snow at the nearest SLF stations. They apply as you tap. */
export default function SnowFilterSheet({
  open,
  onClose,
  value,
  onChange,
  status,
  newSnowStale,
  onRetry,
}: {
  open: boolean;
  onClose: () => void;
  value: SnowFilterValue;
  onChange: (v: SnowFilterValue) => void;
  status: SnowDataStatus;
  /** 'noNewSnow' because SLF's daily new snow is out of date (dailySnowCurrent), not because it didn't load. */
  newSnowStale: boolean;
  onRetry: () => void;
}) {
  const uid = useId();
  const any = value.depth > 0 || value.fresh > 0;
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Snow"
      footer={
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => onChange({ depth: 0, fresh: 0 })}
            disabled={!any}
            className="h-11 flex-1 rounded-full bg-slate-900/[0.05] text-[15px] font-medium text-slate-800 hover:bg-slate-900/[0.08] disabled:opacity-40"
          >
            Clear
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-11 flex-1 rounded-full bg-slate-900 text-[15px] font-semibold text-white hover:bg-slate-800"
          >
            Done
          </button>
        </div>
      }
    >
      <div className="space-y-5 pt-1">
        <div>
          <h3 id={`${uid}-depth`} className="mb-2 text-[15px] font-semibold text-slate-900">
            Snow depth
          </h3>
          <Segmented
            options={DEPTH_OPTIONS}
            value={value.depth}
            onChange={(depth) => onChange({ ...value, depth })}
            labelId={`${uid}-depth`}
            hintId={`${uid}-depth-hint`}
          />
          <p id={`${uid}-depth-hint`} className="mt-1.5 px-1 text-[13px] leading-snug text-slate-500">
            Measured at the nearest SLF stations.
          </p>
        </div>

        <div>
          <h3 id={`${uid}-fresh`} className="mb-2 text-[15px] font-semibold text-slate-900">
            New snow, last 3 days
          </h3>
          <Segmented
            options={FRESH_OPTIONS}
            value={value.fresh}
            onChange={(fresh) => onChange({ ...value, fresh })}
            labelId={`${uid}-fresh`}
            hintId={`${uid}-fresh-hint`}
          />
          <p id={`${uid}-fresh-hint`} className="mt-1.5 px-1 text-[13px] leading-snug text-slate-500">
            From SLF’s snow model at those stations.
          </p>
        </div>

        <p className="flex gap-2.5 rounded-2xl bg-slate-900/[0.04] p-3.5 text-[14px] leading-snug text-slate-700">
          <TriangleAlert size={17} strokeWidth={2.2} className="mt-[1px] shrink-0 text-amber-600" aria-hidden />
          <span>Fresh snow often means higher avalanche danger. Snow filters never change a tour’s verdict.</span>
        </p>

        {/* Always in the DOM, so screen readers hear the change from loading to failed. */}
        <p className="flex flex-wrap items-center gap-x-1.5 px-1 text-[13px] leading-snug text-slate-500 empty:hidden" role="status">
          {status === 'loading' ? (
            <>
              <Spinner size={13} />
              <span>Loading snow data from SLF…</span>
            </>
          ) : status === 'error' ? (
            <>
              <span>Snow data didn’t load, so snow filters are off.</span>
              <RetryButton small onClick={onRetry} />
            </>
          ) : status === 'noNewSnow' ? (
            // No Retry: the stations did load, and the report is cached for a while; it refreshes by itself.
            <span>{newSnowOffText(newSnowStale, false)}</span>
          ) : null}
        </p>
      </div>
    </Modal>
  );
}
