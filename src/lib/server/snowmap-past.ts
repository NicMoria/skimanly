/**
 * Past snow map layers (server-only): `past24` = new snow on SLF's latest day, `past72` = SLF's last three days.
 *
 * SLF publishes, per warning region and 17:00–17:00 (Europe/Zurich) window, the new snow at two heights
 * (customData.CH.weather[].newSnow, kept server-side by ./bulletin). Each pixel of the snow grid gets its region's
 * numbers spread by the pixel's terrain height (spreadByHeight); past72 sums three consecutive windows per pixel.
 * A region that lacks any of the layer's windows is NO_VALUE there (grey on the map, "no SLF numbers"): never a
 * smaller sum, and never drawn like "under 1 cm".
 *
 * Display only: nothing here ever feeds rateTour / rateTrack or any verdict.
 */
import type { SnowMapGrid, SnowMapRegionValues } from '@/lib/types';
import {
  loadNewSnowIssue,
  loadPreviousNewSnowIssue,
  type NewSnowAt,
  type NewSnowIssue,
  type NewSnowWindow,
} from './bulletin';
import { MAX_VALUE, NO_DATA, NO_ELEV, NO_VALUE, loadSnowGrid, type SnowGrid } from './snowgrid';

export type PastLayerId = 'past24' | 'past72';

/** A window counts as past24 only if it ends no later than this after now (SLF's morning day ends 17:00 today). */
export const PAST_END_SLACK_MS = 10 * 3600_000;

export interface PastWindowChoice {
  /** Oldest first: one window for past24, three consecutive ones for past72. */
  windows: MergedNewSnowWindow[];
  /**
   * Part of the numbers are SLF's forecast: a window ends after the issue its numbers come from was published (the
   * 08:00 issue's day runs to 17:00, and stays its forecast after 17:00 until the 17:00 issue is in), or after now.
   */
  partForecast: boolean;
}

/** A merged window: SLF's numbers per region plus when the oldest issue that gave any of them was published. */
export interface MergedNewSnowWindow extends NewSnowWindow {
  /** ISO: the earliest publication time of the issues whose numbers this window uses. */
  publishedAt: string;
}

/**
 * Merge issues by period. A window counts only if it started before the issue it comes from was published (the
 * 17:00 issue's third window is a pure forecast and never counts as past). For the same period and region the newer
 * issue's numbers win; a region the newer issue leaves out keeps the older issue's numbers (and the window's
 * publishedAt becomes that older issue's time). Ascending by start.
 */
export function mergeNewSnowIssues(issues: readonly NewSnowIssue[]): MergedNewSnowWindow[] {
  const sorted = [...issues]
    .filter((i) => Number.isFinite(Date.parse(i.publicationTime)))
    .sort((a, b) => Date.parse(b.publicationTime) - Date.parse(a.publicationTime));
  const byPeriod = new Map<string, { s: number; e: number; pub: number; w: NewSnowWindow }>();
  for (const issue of sorted) {
    const pub = Date.parse(issue.publicationTime);
    for (const win of issue.windows) {
      const s = Date.parse(win.start);
      const e = Date.parse(win.end);
      if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s || s >= pub) continue;
      const key = `${s}/${e}`;
      let m = byPeriod.get(key);
      if (!m) {
        m = { s, e, pub: Infinity, w: { start: new Date(s).toISOString(), end: new Date(e).toISOString(), regions: {} } };
        byPeriod.set(key, m);
      }
      for (const [id, at] of Object.entries(win.regions)) {
        if (!m.w.regions[id] && at.length > 0) {
          m.w.regions[id] = at;
          m.pub = Math.min(m.pub, pub);
        }
      }
    }
  }
  return [...byPeriod.values()]
    .sort((a, b) => a.s - b.s || a.e - b.e)
    .map((m) => ({ ...m.w, publishedAt: new Date(Number.isFinite(m.pub) ? m.pub : m.s).toISOString() }));
}

/**
 * Whether any of the windows holds SLF forecast rather than past: it ends after the issue its numbers come from was
 * published, or after now.
 */
export function windowsPartForecast(windows: readonly MergedNewSnowWindow[], now: Date): boolean {
  return windows.some((w) => {
    const e = Date.parse(w.end);
    const pub = Date.parse(w.publishedAt);
    return !(e <= now.getTime()) || !(e <= pub);
  });
}

/**
 * Which of SLF's windows a past layer shows. past24 = the latest window that started before its issue was published
 * and ends ≤ now + 10 h; past72 = it and the two windows before it, consecutive (end of one = start of the next).
 * Null when the issues don't have them (then fetch the previous issue, or the layer is unavailable).
 */
export function choosePastWindows(
  layer: PastLayerId,
  issues: readonly NewSnowIssue[],
  now: Date,
): PastWindowChoice | null {
  const merged = mergeNewSnowIssues(issues).filter((w) => Object.keys(w.regions).length > 0);
  const limit = now.getTime() + PAST_END_SLACK_MS;
  let last: MergedNewSnowWindow | null = null;
  for (const w of merged) {
    const e = Date.parse(w.end);
    if (e > limit) continue;
    if (!last || e > Date.parse(last.end) || (e === Date.parse(last.end) && Date.parse(w.start) > Date.parse(last.start))) {
      last = w;
    }
  }
  if (!last) return null;
  if (layer === 'past24') return { windows: [last], partForecast: windowsPartForecast([last], now) };

  const chain = [last];
  while (chain.length < 3) {
    const start = Date.parse(chain[0].start);
    const before = merged.find((w) => Date.parse(w.end) === start);
    if (!before) return null;
    chain.unshift(before);
  }
  return { windows: chain, partForecast: windowsPartForecast(chain, now) };
}

/**
 * New snow (cm) at height `z` from SLF's numbers for one region and window, `at` = [[z1, v1], [z2, v2], …] ascending:
 * z ≥ top height → its value; between two heights → linear; below z1 → if v2 > v1, v1 lowered along the same
 * gradient down to 0 (max(0, v1 − (v2 − v1)/(z2 − z1)·(z1 − z))), else v1; one height only → that value everywhere.
 * NaN for an empty list.
 */
export function spreadByHeight(at: readonly (readonly [number, number])[], z: number): number {
  const n = at.length;
  if (n === 0) return NaN;
  if (n === 1) return at[0][1];
  const [z1, v1] = at[0];
  if (z < z1) {
    const [z2, v2] = at[1];
    if (v2 > v1 && z2 > z1) return Math.max(0, v1 - ((v2 - v1) / (z2 - z1)) * (z1 - z));
    return v1;
  }
  for (let i = 0; i < n - 1; i++) {
    const [za, va] = at[i];
    const [zb, vb] = at[i + 1];
    if (z < zb) return zb > za ? va + ((vb - va) * (z - za)) / (zb - za) : vb;
  }
  return at[n - 1][1];
}

/** The parts of the snow grid a past layer needs. */
export type PastGrid = { meta: Pick<SnowGrid['meta'], 'w' | 'h' | 'regions'> } & Pick<SnowGrid, 'region' | 'elev'>;

/**
 * Per-pixel values (w·h bytes, cm) from the grid's region and height of each pixel and, per window, SLF's numbers per
 * region. A pixel is NO_DATA (255) outside the regions, and NO_VALUE (254) inside them without a height or when its
 * region lacks any of the windows. The windows are summed per pixel, rounded to whole cm and capped at MAX_VALUE
 * (253: "253 cm or more").
 */
export function buildPastValues(grid: PastGrid, windows: readonly Readonly<Record<string, NewSnowAt>>[]): Uint8Array {
  const { w, h, regions } = grid.meta;
  const n = w * h;
  const out = new Uint8Array(n).fill(NO_DATA);
  for (let i = 0; i < n; i++) if (grid.region[i] !== NO_DATA) out[i] = NO_VALUE;
  if (windows.length === 0) return out;
  // Per grid region index: its numbers in every window, or null if one is missing.
  const perRegion: (NewSnowAt[] | null)[] = regions.map((id) => {
    const list: NewSnowAt[] = [];
    for (const win of windows) {
      const at = win[id];
      if (!at || at.length === 0) return null;
      list.push(at);
    }
    return list;
  });
  for (let i = 0; i < n; i++) {
    const r = grid.region[i];
    if (r === NO_DATA) continue;
    const z = grid.elev[i];
    if (z === NO_ELEV) continue;
    const ats = perRegion[r];
    if (!ats) continue;
    let sum = 0;
    for (const at of ats) sum += spreadByHeight(at, z);
    if (!Number.isFinite(sum)) continue;
    out[i] = Math.min(MAX_VALUE, Math.max(0, Math.round(sum)));
  }
  return out;
}

/**
 * SLF's numbers per region summed over the windows (for the tap card), only at heights present in every window.
 * Regions missing a window, or without a height common to all windows, are left out.
 */
export function sumRegionValues(
  windows: readonly NewSnowWindow[],
  names: Readonly<Record<string, string>>,
): Record<string, SnowMapRegionValues> {
  const out: Record<string, SnowMapRegionValues> = {};
  if (windows.length === 0) return out;
  const ids = new Set<string>();
  for (const win of windows) for (const id of Object.keys(win.regions)) ids.add(id);
  for (const id of [...ids].sort()) {
    const sums = new Map<number, number>();
    const counts = new Map<number, number>();
    let complete = true;
    for (const win of windows) {
      const at = win.regions[id];
      if (!at || at.length === 0) {
        complete = false;
        break;
      }
      for (const [z, cm] of at) {
        sums.set(z, (sums.get(z) ?? 0) + cm);
        counts.set(z, (counts.get(z) ?? 0) + 1);
      }
    }
    if (!complete) continue;
    const at: [number, number][] = [...sums.entries()]
      .filter(([z]) => counts.get(z) === windows.length)
      .sort((a, b) => a[0] - b[0])
      .map(([z, cm]) => [z, Math.round(cm)]);
    if (at.length === 0) continue;
    const v: SnowMapRegionValues = { at };
    if (names[id]) v.name = names[id];
    out[id] = v;
  }
  return out;
}

/** The layer response for chosen windows (pure). */
export function pastLayerGrid(
  layer: PastLayerId,
  grid: PastGrid & { meta: Pick<SnowGrid['meta'], 'bbox'> },
  choice: PastWindowChoice,
  names: Readonly<Record<string, string>>,
  fetchedAt: Date,
): SnowMapGrid {
  const values = buildPastValues(
    grid,
    choice.windows.map((w) => w.regions),
  );
  return {
    layer,
    w: grid.meta.w,
    h: grid.meta.h,
    bbox: grid.meta.bbox,
    values: Buffer.from(values.buffer, values.byteOffset, values.byteLength).toString('base64'),
    unitCm: 1,
    noValue: NO_VALUE,
    from: choice.windows[0].start,
    to: choice.windows[choice.windows.length - 1].end,
    partForecast: choice.partForecast,
    source: 'slf-bulletin',
    regions: sumRegionValues(choice.windows, names),
    fetchedAt: fetchedAt.toISOString(),
  };
}

/**
 * Build a past layer from the live SLF bulletin (the same fetch as /api/bulletin; the previous issue is fetched only
 * when the current one lacks a window). Throws when SLF's numbers for the layer's days are not available.
 */
export async function buildPastLayer(
  layer: 'past24' | 'past72',
  opts: { now?: Date; grid?: SnowGrid } = {},
): Promise<SnowMapGrid> {
  const now = opts.now ?? new Date();
  const current = await loadNewSnowIssue();
  const issues: NewSnowIssue[] = [current];
  let choice = choosePastWindows(layer, issues, now);
  if (!choice) {
    issues.push(await loadPreviousNewSnowIssue(current));
    choice = choosePastWindows(layer, issues, now);
  }
  if (!choice) {
    throw new Error(
      layer === 'past72'
        ? 'SLF new snow for the last 3 days is not available'
        : 'SLF new snow for the last day is not available',
    );
  }
  const grid = opts.grid ?? loadSnowGrid();
  // Names: the newest issue that has one.
  const names: Record<string, string> = {};
  for (const issue of issues) {
    for (const [id, name] of Object.entries(issue.regionNames)) if (!names[id]) names[id] = name;
  }
  const out = pastLayerGrid(layer, grid, choice, names, new Date());
  if (Object.keys(out.regions ?? {}).length === 0) throw new Error('SLF bulletin has no new snow numbers');
  return out;
}
