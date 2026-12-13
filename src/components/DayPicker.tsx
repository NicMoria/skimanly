'use client';

import { Check, ChevronDown } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { DayOption } from '@/lib/format';
import { cx } from './ui';

/**
 * Small "Today ▾" chip with a popover of the next 7 days. Weather follows the chosen day; verdicts show only for days
 * the SLF bulletin covers (SkitourApp greys them for a later day).
 */
export default function DayPicker({
  days,
  value,
  onChange,
}: {
  days: DayOption[];
  value: number;
  onChange: (offset: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const current = days[value] ?? days[0];

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    // Capture phase + preventDefault: this Escape closes the menu only, not the open tour as well.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setOpen(false);
      if (wrapRef.current?.contains(document.activeElement)) buttonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        // "Today"/"Tomorrow" for the first two days: '/' is prerendered at build time and React does not patch
        // attributes on hydration, so a calendar date here would stay stuck on the build day.
        aria-label={`Day: ${current ? (current.offset < 2 ? current.label : current.long) : ''}. Change day`}
        className="glass flex h-12 items-center gap-1 rounded-full pl-4 pr-3 text-[15px] font-semibold text-slate-900"
      >
        {current?.label}
        <ChevronDown size={16} strokeWidth={2.4} className={cx('text-slate-500 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      {open ? (
        <div
          role="menu"
          aria-label="Choose day"
          className="glass-strong absolute right-0 top-[56px] z-20 max-h-[calc(100dvh-80px)] w-56 animate-pop-in overflow-y-auto overscroll-contain rounded-3xl py-1.5 shadow-float"
        >
          {days.map((d) => {
            const selected = d.offset === value;
            return (
              <button
                key={d.date}
                type="button"
                role="menuitemradio"
                aria-checked={selected}
                onClick={() => {
                  onChange(d.offset);
                  setOpen(false);
                }}
                className="flex h-11 w-full items-center gap-3 px-4 text-left text-[15px] hover:bg-slate-900/[0.04]"
              >
                <span className="w-4 shrink-0">{selected ? <Check size={16} strokeWidth={2.6} aria-hidden /> : null}</span>
                <span className={cx('flex-1', selected ? 'font-semibold text-slate-900' : 'text-slate-700')}>
                  {d.offset < 2 ? d.label : d.long.split(' ')[0]}
                </span>
                <span className="tabular text-[13px] text-slate-500">{d.long.split(' ').slice(1).join(' ')}</span>
              </button>
            );
          })}
          <p className="border-t border-slate-900/[0.06] px-4 pb-2 pt-2.5 text-[12px] leading-snug text-slate-500">
            Weather follows the day. Verdicts only for days the SLF bulletin covers.
          </p>
        </div>
      ) : null}
    </div>
  );
}
