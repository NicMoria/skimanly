/**
 * The clock "Little snow at the start" judges the depth grid's age by (useDepthClock). No DOM here: React's useState
 * and useEffect are replaced by a tiny stand-in that keeps state between renders, re-renders after a render-phase
 * update and commits an effect only when its deps change, as React does.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Effect = () => void | (() => void);
const R = vi.hoisted(() => ({
  states: [] as unknown[],
  i: 0,
  effects: [] as { fn: Effect; deps: unknown[] }[],
  dirty: false,
}));

vi.mock('react', async (importOriginal) => {
  const React = await importOriginal<typeof import('react')>();
  return {
    ...React,
    useState: <T,>(init: T | (() => T)) => {
      const k = R.i++;
      if (!(k in R.states)) R.states[k] = typeof init === 'function' ? (init as () => T)() : init;
      const set = (v: T | ((p: T) => T)) => {
        const next = typeof v === 'function' ? (v as (p: T) => T)(R.states[k] as T) : v;
        if (!Object.is(next, R.states[k])) {
          R.states[k] = next;
          R.dirty = true;
        }
      };
      return [R.states[k], set];
    },
    useEffect: (fn: Effect, deps: unknown[]) => {
      R.effects.push({ fn, deps });
    },
  };
});

import { usableDepthGrid } from '@/lib/snow-start';
import { DEPTH_CLOCK_TICK_MS, useDepthClock } from '../depth-clock';

/** Mounts useDepthClock; render() returns its value after React would have committed. */
function mount() {
  R.states = [];
  const committed: { deps: unknown[]; cleanup: void | (() => void) }[] = [];
  let effectRuns = 0;
  let last: [object | null, string | null] = [null, null];
  const render = (grid: object | null, sel: string | null): number => {
    last = [grid, sel];
    let value = 0;
    for (let pass = 0; ; pass++) {
      if (pass > 5) throw new Error('render loop');
      R.i = 0;
      R.effects = [];
      R.dirty = false;
      value = useDepthClock(grid, sel);
      if (!R.dirty) break; // a render-phase update: React renders again before it commits
    }
    R.effects.forEach((e, k) => {
      const prev = committed[k];
      if (prev && prev.deps.length === e.deps.length && prev.deps.every((d, j) => Object.is(d, e.deps[j]))) return;
      if (prev?.cleanup) prev.cleanup();
      effectRuns++;
      committed[k] = { deps: e.deps, cleanup: e.fn() };
    });
    return value;
  };
  return {
    render,
    /** a state update from outside rendering (the tick): React renders again */
    flush: () => render(...last),
    get effectRuns() {
      return effectRuns;
    },
  };
}

// A grid analysed at 18:00Z and fetched at 23:00Z: 5 h old on arrival, out after 06:00Z.
const GRID = { layer: 'depth' as const, stations: 127, from: '2026-12-12T18:00:00Z', to: '2026-12-12T18:00:00Z' };
const T0 = Date.parse('2026-12-12T23:00:00Z');

describe('useDepthClock', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('hopping from tour to tour never restarts the tick, and a grid held all night drops out (regression)', () => {
    const h = mount();
    let t = h.render(GRID, 'st-1');
    expect(t).toBe(T0);
    expect(usableDepthGrid(GRID, t)).toBe(true);
    const runs = h.effectRuns;
    expect(vi.getTimerCount()).toBe(1);
    // another tour every 9 min for 13 h: before, each switch restarted a 10 min wait and the clock stayed at 23:00
    for (let k = 1; k <= (13 * 60) / 9; k++) {
      vi.advanceTimersByTime(9 * 60_000);
      t = h.render(GRID, k % 2 ? 'st-2' : 'st-3');
    }
    expect(h.effectRuns).toBe(runs); // the tick was never torn down and set up again
    expect(vi.getTimerCount()).toBe(1);
    expect(Date.now() - t).toBeLessThanOrEqual(DEPTH_CLOCK_TICK_MS);
    expect(usableDepthGrid(GRID, t)).toBe(false); // now over 12 h old
  });

  it('on one tour the clock moves on every 10 min', () => {
    const h = mount();
    expect(h.render(GRID, 'st-1')).toBe(T0);
    vi.advanceTimersByTime(DEPTH_CLOCK_TICK_MS - 1);
    expect(h.flush()).toBe(T0);
    vi.advanceTimersByTime(1);
    expect(h.flush()).toBe(T0 + DEPTH_CLOCK_TICK_MS);
    vi.advanceTimersByTime(7 * 3600e3);
    const t = h.flush();
    expect(Date.now() - t).toBeLessThan(DEPTH_CLOCK_TICK_MS);
    expect(usableDepthGrid(GRID, t)).toBe(false); // 18:00Z + 12 h is 06:00Z; it is now 06:00Z + a few min
  });

  it('a new grid or another tour sets it afresh; no tick while no tour is open', () => {
    const h = mount();
    h.render(null, null);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5 * 60_000);
    expect(h.render(GRID, 'st-1')).toBe(T0 + 5 * 60_000);
    expect(vi.getTimerCount()).toBe(1);
    vi.advanceTimersByTime(3 * 60_000);
    const next = { ...GRID };
    expect(h.render(next, 'st-1')).toBe(T0 + 8 * 60_000);
    vi.advanceTimersByTime(60_000);
    expect(h.render(next, 'st-2')).toBe(T0 + 9 * 60_000);
    h.render(null, null);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('SkitourApp judges the depth grid by it', () => {
    const src = readFileSync(join(__dirname, '..', 'SkitourApp.tsx'), 'utf8');
    expect(src).toMatch(/useDepthClock\(depthGrid, selectedId\)/);
    expect(src).toMatch(/usableDepthGrid\(depthGrid, Math\.max\(depthClock, now\)\)/);
  });
});
