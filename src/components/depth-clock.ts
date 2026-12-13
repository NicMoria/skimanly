'use client';

import { useEffect, useState } from 'react';

/** While a tour is open the clock moves on at least this often (ms). */
export const DEPTH_CLOCK_TICK_MS = 10 * 60_000;

/**
 * The time (ms) the snow map's depth grid is judged by for "Little snow at the start" (`usableDepthGrid`), instead of
 * the app's `now` (that moves only when the bulletin runs out or the page comes back): a grid fetched hours after `now`
 * was set would look as if from the future and be dropped, and one held for hours would still look fresh.
 *
 * Set afresh while rendering when a grid arrives or another tour opens, and every DEPTH_CLOCK_TICK_MS while a tour is
 * open. The tick is keyed on whether a tour is open, not on which one: hopping from tour to tour never restarts it, so
 * a grid held all night drops out once it is 12 h old.
 */
export function useDepthClock(grid: object | null | undefined, selectedId: string | null | undefined): number {
  const sel = selectedId || null;
  const [clock, setClock] = useState(() => ({ grid, sel, t: Date.now() }));
  let { t } = clock;
  if (clock.grid !== grid || clock.sel !== sel) {
    t = Date.now();
    setClock({ grid, sel, t });
  }
  const tourOpen = sel != null;
  useEffect(() => {
    if (!tourOpen) return;
    const id = setInterval(() => setClock((c) => ({ ...c, t: Date.now() })), DEPTH_CLOCK_TICK_MS);
    return () => clearInterval(id);
  }, [tourOpen]);
  return t;
}
