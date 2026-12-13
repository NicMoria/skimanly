'use client';

import { ChevronRight } from 'lucide-react';
import type { RiskClass } from '@/lib/types';
import { RiskMark } from './ui';

/**
 * One tappable row that opens another route: its own /api/ratings mark (grey 'unknown' when missing, never green by
 * default), a name and a quiet meta line. Shared by a section's "Routes this section joins" and the "Start higher"
 * rows of the little-snow card. The whole row is one 44 px+ button; its accessible name is `ariaLabel`.
 */
export function RouteRow({
  cls,
  name,
  meta,
  ariaLabel,
  onClick,
}: {
  cls: RiskClass;
  name: string;
  meta: string;
  ariaLabel: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={ariaLabel}
      className="flex min-h-[44px] w-full items-center gap-3 rounded-xl py-1.5 text-left transition-colors hover:bg-slate-900/[0.03] active:bg-slate-900/[0.06]"
    >
      <RiskMark cls={cls} size={20} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium leading-snug text-slate-900">{name}</span>
        {meta ? <span className="block truncate text-[13px] leading-snug text-slate-500">{meta}</span> : null}
      </span>
      <ChevronRight size={18} className="shrink-0 text-slate-400" aria-hidden />
    </button>
  );
}
