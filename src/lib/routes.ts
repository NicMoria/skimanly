/**
 * Tour helpers that work on the index alone: routes to the same summit and snow depth near a tour.
 */
import { distanceKm } from './format';
import type { SnowStation, TourIndexEntry } from './types';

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

// ─────────────────────────── snow depth near a tour ───────────────────────────

const SNOW_RADIUS_KM = 25;
const SNOW_MAX_AGE_MS = 48 * 3600_000;

export interface SnowEstimate {
  hs: number; // cm
  stations: SnowStation[]; // the stations the estimate is based on (1–2)
}

/**
 * Snow depth for a tour from the nearest SLF IMIS stations: stations within 25 km of the route
 * (start–summit midpoint) with a current reading, ranked by distance plus elevation difference to the
 * route's mean elevation (100 m ≈ 1 km). The two best are averaged. null = no usable station.
 */
export function estimateSnowDepth(
  tour: Pick<TourIndexEntry, 'lat' | 'lon' | 'slat' | 'slon' | 'lo' | 'hi'>,
  stations: readonly SnowStation[],
  now: number = Date.now(),
): SnowEstimate | null {
  const lat = (tour.lat + tour.slat) / 2;
  const lon = (tour.lon + tour.slon) / 2;
  const el = (tour.lo + tour.hi) / 2;
  const ranked: { s: SnowStation; score: number }[] = [];
  for (const s of stations) {
    if (s.hs == null || !Number.isFinite(s.hs) || s.hs < 0) continue;
    if (s.time) {
      const t = Date.parse(s.time);
      if (Number.isFinite(t) && now - t > SNOW_MAX_AGE_MS) continue;
    }
    const d = distanceKm(lat, lon, s.lat, s.lon);
    if (d > SNOW_RADIUS_KM) continue;
    ranked.push({ s, score: d + Math.abs(s.elevation - el) / 100 });
  }
  if (!ranked.length) return null;
  ranked.sort((a, b) => a.score - b.score);
  const best = ranked.slice(0, 2).map((r) => r.s);
  const hs = Math.round(best.reduce((sum, s) => sum + (s.hs as number), 0) / best.length);
  return { hs, stations: best };
}

/** Snow filter steps (minimum depth in cm). */
export const SNOW_STEPS = [30, 60, 100] as const;
export type SnowStep = (typeof SNOW_STEPS)[number];
