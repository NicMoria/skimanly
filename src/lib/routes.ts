/**
 * Tour helpers that work on the index alone: routes to the same summit and snow near a tour.
 */
import { distanceKm } from './format';
import type { SnowReport, SnowStation, TourIndexEntry } from './types';

// ─────────────────────────── routes to the same summit ───────────────────────────

/** "Piz Palü / Ostgipfel" → "piz palu" (accents, case and the part after "/" ignored). */
export function summitKey(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split('/')[0]
    .replace(/\s+/g, ' ')
    .trim();
}

/** Summits of different routes to the same goal are the same point in the source data; allow for small offsets. */
const SAME_SUMMIT_KM = 0.5;

const SAC_ORDER = ['L', 'WS', 'ZS', 'S', 'SS', 'AS', 'EX'];

/** SAC grade → sortable number ("WS-" < "WS" < "WS+" < "ZS-"); unknown grades sort last. */
export function difficultyRank(d: string | null | undefined): number {
  const m = /^(L|WS|ZS|SS|S|AS|EX)([+-]?)$/.exec((d ?? '').trim().toUpperCase());
  if (!m) return 99;
  return SAC_ORDER.indexOf(m[1]) * 3 + (m[2] === '-' ? 0 : m[2] === '+' ? 2 : 1);
}

/**
 * All routes to the summit of `entry` (same summit name, summit within 500 m), `entry` included,
 * easiest first. Routes that merely share a high point but lead elsewhere (e.g. hut descents from the
 * Jungfraujoch) have different names and are not grouped.
 */
export function sameSummitRoutes(tours: readonly TourIndexEntry[], entry: TourIndexEntry, max = 8): TourIndexEntry[] {
  const key = summitKey(entry.n);
  if (!key) return [entry];
  const group = tours.filter(
    (t) =>
      t.id === entry.id ||
      (summitKey(t.n) === key && distanceKm(t.lat, t.lon, entry.lat, entry.lon) <= SAME_SUMMIT_KM),
  );
  group.sort((a, b) => difficultyRank(a.d) - difficultyRank(b.d) || a.g - b.g || a.id.localeCompare(b.id));
  if (group.length <= max) return group;
  const out = group.slice(0, max);
  if (!out.some((t) => t.id === entry.id)) out[max - 1] = entry;
  return out;
}

// ─────────────────────────── snow near a tour ───────────────────────────

const SNOW_RADIUS_KM = 25;
/** Same age limit as the station flags (conditions.ts STATION_MAX_AGE_H). */
const SNOW_MAX_AGE_MS = 36 * 3600_000;
/** A day counts as "it snowed" from this mean new snow (cm). */
export const LAST_SNOW_MIN_CM = 5;

export interface TourSnow {
  hs: number; // cm, mean of the best 2 stations
  stations: SnowStation[]; // up to 3, best first; the estimates use the best 2
  hn1: number | null; // new snow (cm) on the last day of dailyDates (24 h to ≈07:00)
  hn3: number | null; // sum of the last 3 days (null if any day is null)
  hn7: number | null; // sum of all days (null if any day is null)
  hnMax3: number | null; // highest 3-day sum of any station (≤ 3; nulls skipped): for warnings
  lastDate: string | null; // last dailyDates entry
  lastSnowDate: string | null; // latest date with a mean ≥ 5 cm, null if none
  elMin: number; // elevations of the best 2 stations (m)
  elMax: number;
  /** Mean new snow per day (cm) of the best 2 stations, aligned with dailyDates; null where both are null. */
  hnDays?: (number | null)[];
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** A station's new snow per day, aligned with `n` daily dates; null when it has none or the lengths differ. */
function stationHn(s: SnowStation, n: number): (number | null)[] | null {
  if (!Array.isArray(s.hn) || s.hn.length !== n || n === 0) return null;
  return s.hn.map((v) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : null));
}

/** Mean new snow per day over `stations` (non-null values only); null where every station is null. */
export function dailyMeans(stations: readonly SnowStation[], n: number): (number | null)[] {
  const series = stations.map((s) => stationHn(s, n)).filter((h): h is (number | null)[] => h != null);
  return Array.from({ length: n }, (_, i) => {
    const vals = series.map((h) => h[i]).filter((v): v is number => v != null);
    return vals.length ? r1(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
  });
}

/** Sum of the last `k` values; null if fewer than `k` or any is null. */
function sumLast(vals: readonly (number | null)[], k: number): number | null {
  if (vals.length < k) return null;
  let sum = 0;
  for (const v of vals.slice(-k)) {
    if (v == null) return null;
    sum += v;
  }
  return r1(sum);
}

/**
 * Snow at a tour from the nearest SLF IMIS flat-field stations: stations within 25 km of the route (start–summit
 * midpoint) with a snow depth no older than 36 h, ranked by distance plus elevation difference to the route's mean
 * elevation (100 m ≈ 1 km). Slope stations are skipped. Depth and new snow are the mean of the best 2; hnMax3 is the
 * highest of up to 3 stations. null = no usable station.
 */
export function estimateSnow(
  tour: Pick<TourIndexEntry, 'lat' | 'lon' | 'slat' | 'slon' | 'lo' | 'hi'>,
  report: Pick<SnowReport, 'stations' | 'dailyDates'>,
  now: number = Date.now(),
): TourSnow | null {
  const lat = (tour.lat + tour.slat) / 2;
  const lon = (tour.lon + tour.slon) / 2;
  const el = (tour.lo + tour.hi) / 2;
  const ranked: { s: SnowStation; score: number }[] = [];
  for (const s of report.stations ?? []) {
    if (!s || s.type === 'SNOW_SLOPE') continue;
    if (s.hs == null || !Number.isFinite(s.hs) || s.hs < 0) continue;
    if (s.time) {
      const t = Date.parse(s.time);
      if (Number.isFinite(t) && now - t > SNOW_MAX_AGE_MS) continue;
    }
    const d = distanceKm(lat, lon, s.lat, s.lon);
    if (!(d <= SNOW_RADIUS_KM)) continue;
    ranked.push({ s, score: d + Math.abs(s.elevation - el) / 100 });
  }
  if (!ranked.length) return null;
  ranked.sort((a, b) => a.score - b.score);
  const stations = ranked.slice(0, 3).map((r) => r.s);
  const best = stations.slice(0, 2);
  const hs = Math.round(best.reduce((sum, s) => sum + (s.hs as number), 0) / best.length);
  const els = best.map((s) => s.elevation);

  const dates = Array.isArray(report.dailyDates) ? report.dailyDates : [];
  const n = dates.length;
  const days = dailyMeans(best, n);
  let lastSnowDate: string | null = null;
  for (let i = n - 1; i >= 0; i--) {
    const v = days[i];
    if (v != null && v >= LAST_SNOW_MIN_CM) {
      lastSnowDate = dates[i];
      break;
    }
  }
  let hnMax3: number | null = null;
  for (const s of stations) {
    const h = stationHn(s, n)?.slice(-3).filter((v): v is number => v != null);
    if (!h?.length) continue;
    const sum = r1(h.reduce((a, b) => a + b, 0));
    if (hnMax3 == null || sum > hnMax3) hnMax3 = sum;
  }

  return {
    hs,
    stations,
    hn1: n ? days[n - 1] : null,
    hn3: sumLast(days, 3),
    hn7: n ? sumLast(days, n) : null,
    hnMax3,
    lastDate: n ? dates[n - 1] : null,
    lastSnowDate,
    elMin: Math.min(...els),
    elMax: Math.max(...els),
    hnDays: days,
  };
}

export interface SnowEstimate {
  hs: number; // cm
  stations: SnowStation[]; // the stations the estimate is based on (1–2)
}

/** Snow depth only (see estimateSnow): the mean of the best 2 stations. null = no usable station. */
export function estimateSnowDepth(
  tour: Pick<TourIndexEntry, 'lat' | 'lon' | 'slat' | 'slon' | 'lo' | 'hi'>,
  stations: readonly SnowStation[],
  now: number = Date.now(),
): SnowEstimate | null {
  const e = estimateSnow(tour, { stations: stations as SnowStation[] }, now);
  return e ? { hs: e.hs, stations: e.stations.slice(0, 2) } : null;
}

/** Snow filter steps (minimum depth in cm). */
export const SNOW_STEPS = [30, 60, 100] as const;
export type SnowStep = (typeof SNOW_STEPS)[number];

/** Fresh-snow filter steps (minimum new snow in cm). */
export const FRESH_STEPS = [10, 20, 40] as const;
export type FreshStep = (typeof FRESH_STEPS)[number];
