'use client';

import { useEffect, useRef } from 'react';
import type { TourDetail } from '@/lib/types';
import { fmtKm, fmtM } from '@/lib/format';
import { clampTurn, minTurnIndex } from '@/lib/trim';

/**
 * Where you turn around: a slider under the profile (which has a draggable handle for the same point). The slider
 * is the precise, keyboard- and screen-reader-friendly way. Your route always starts at the tour's start: the
 * part below a later start is still travelled (up or down), so it is never left out of the rating.
 */
export default function RouteEditor({
  detail,
  turn,
  onTurn,
  onDone,
}: {
  detail: TourDetail;
  /** sample index where you turn, null = the top */
  turn: number | null;
  onTurn: (turn: number | null) => void;
  onDone: () => void;
}) {
  const n = detail.d.length;
  const i1 = turn ?? n - 1;
  const min = minTurnIndex(detail.d);
  const atTop = i1 >= n - 1;
  // The button that opened the editor is gone: keyboard and screen-reader focus moves to the slider.
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => inputRef.current?.focus({ preventScroll: true }), []);

  return (
    <div className="px-1 pb-1 pt-2">
      <label className="block pt-1">
        <span className="flex items-baseline justify-between text-[14px]">
          <span className="font-medium text-slate-900">Turn around</span>
          <span className="tabular text-slate-600">
            {atTop ? `At the top · ${fmtM(detail.el[n - 1])}` : `${fmtM(detail.el[i1])} · ${fmtKm(detail.d[i1] / 1000)}`}
          </span>
        </span>
        <input
          ref={inputRef}
          type="range"
          min={min}
          max={Math.max(min, n - 1)}
          step={1}
          value={Math.max(min, Math.min(n - 1, i1))}
          disabled={n - 1 <= min}
          aria-valuetext={
            atTop
              ? 'At the top'
              : `${Math.round(detail.el[i1])} metres, ${(detail.d[i1] / 1000).toFixed(1)} kilometres from the start`
          }
          onChange={(e) => {
            const v = clampTurn(detail.d, Number(e.currentTarget.value));
            onTurn(v >= n - 1 ? null : v);
          }}
          className="block h-11 w-full cursor-pointer accent-slate-900 disabled:opacity-40"
          data-sheet-nodrag=""
        />
      </label>
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          onClick={() => onTurn(null)}
          disabled={turn == null}
          className="h-11 rounded-full px-4 text-[15px] font-medium text-slate-700 disabled:opacity-40"
        >
          Full tour
        </button>
        <button
          type="button"
          onClick={onDone}
          className="ml-auto h-11 rounded-full bg-slate-900 px-5 text-[15px] font-semibold text-white"
        >
          Done
        </button>
      </div>
    </div>
  );
}
