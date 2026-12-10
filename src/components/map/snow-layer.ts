import { STATION_MAX_AGE_H, dailySnowCurrent } from '@/lib/conditions';
import type { SnowStation } from '@/lib/types';
import { SNOW_DEPTH_COLORS } from './colors';

/**
 * The snow-depth map: SLF IMIS stations drawn as discs coloured by depth class, with their depth and 24 h new snow.
 * Measured points only. Nothing is interpolated between stations: a made-up surface would show snow the data doesn't
 * support. Pure: no MapLibre or React import.
 */

/** Depth classes (cm, lower bounds), light → dark. Their colours are SNOW_DEPTH_COLORS (same order). */
export const SNOW_DEPTH_STEPS: readonly { min: number; label: string }[] = [
  { min: 0, label: '0' },
  { min: 1, label: '1' },
  { min: 25, label: '25' },
  { min: 50, label: '50' },
  { min: 100, label: '100' },
  { min: 150, label: '150' },
  { min: 200, label: '200+' },
];

/** `cls` of a station without a current depth (grey disc, no numbers). */
export const SNOW_NO_CLASS = -1;

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Depth class (index into SNOW_DEPTH_STEPS) of a depth in cm, as the label shows it (rounded, never below 0). */
export function snowDepthClass(hsCm: number): number {
  const cm = Math.max(0, Math.round(hsCm));
  let cls = 0;
  for (let i = 0; i < SNOW_DEPTH_STEPS.length; i++) if (cm >= SNOW_DEPTH_STEPS[i].min) cls = i;
  return cls;
}

/**
 * Whether a station's measurement is current: at most STATION_MAX_AGE_H old (the age limit of the station flags and
 * the per-tour estimate). A missing or unreadable time counts as not current here: the map never shows a number as
 * "now" without knowing when it was measured.
 */
export function stationCurrent(s: Pick<SnowStation, 'time'>, now: number): boolean {
  if (!s.time) return false;
  const t = Date.parse(s.time);
  if (!Number.isFinite(t)) return false;
  return now - t <= STATION_MAX_AGE_H * 3600e3;
}

/**
 * A station's new snow in 24 h (cm), the figure the rest of the app uses (conditions.ts snowFlags,
 * ConditionsSections.stationNewSnowText): the higher of the measured depth change `hs24` and SLF's last daily value
 * (`hn`, 24 h to ≈07:00). SLF's daily value counts only while the report's daily data is current
 * (conditions.ts dailySnowCurrent), so old new snow is never shown as new. null = neither is known.
 */
export function stationNewSnow24(s: Pick<SnowStation, 'hs24' | 'hn'>, dailyCurrent: boolean): number | null {
  const hn = dailyCurrent && Array.isArray(s.hn) && s.hn.length ? s.hn[s.hn.length - 1] : null;
  const vals = [s.hs24, hn].filter(fin);
  return vals.length ? Math.max(...vals) : null;
}

/**
 * SLF's daily new snow as the map uses it: current (conditions.ts dailySnowCurrent) and its last date. lastDate null =
 * it didn't load (the report has no dailyDates) or wasn't passed; then, as when it is out of date, "+N" is the
 * measured change only and the legend says why.
 */
export function dailySnowState(
  dailyDates: readonly string[] | null | undefined,
  now: number,
): { current: boolean; lastDate: string | null } {
  const lastDate = Array.isArray(dailyDates) && dailyDates.length ? dailyDates[dailyDates.length - 1] : null;
  return { current: dailySnowCurrent(dailyDates, now), lastDate: typeof lastDate === 'string' ? lastDate : null };
}

/** What the map shows for one station. Numbers are rounded cm; all null when the measurement isn't current. */
export interface SnowStationView {
  current: boolean;
  /** Snow depth (cm), null when unknown or not current. */
  hs: number | null;
  /** New snow in 24 h (cm, may be negative: settling), null when unknown or not current. */
  n24: number | null;
  /** Depth class (index into SNOW_DEPTH_STEPS), SNOW_NO_CLASS without a current depth. */
  cls: number;
}

export function snowStationView(s: SnowStation, now: number, dailyCurrent: boolean): SnowStationView {
  const current = stationCurrent(s, now);
  const hs = current && fin(s.hs) ? Math.max(0, Math.round(s.hs)) : null;
  const n = current ? stationNewSnow24(s, dailyCurrent) : null;
  return { current, hs, n24: n == null ? null : Math.round(n), cls: hs == null ? SNOW_NO_CLASS : snowDepthClass(hs) };
}

/**
 * Station discs for the `snow` source. Properties: code, name, cls (depth class, -1 = grey), label (depth, '' when
 * grey), fresh (' +23' from 1 cm of new snow in 24 h, else ''), slope (1 = SNOW_SLOPE: measured on a slope, less
 * representative of the area; drawn as a ring, not a disc), sk (label priority: most new snow, then the deepest,
 * placed first; lower = first).
 */
export function snowToGeoJSON(
  stations: readonly SnowStation[] | null | undefined,
  opts: { now: number; dailyCurrent: boolean },
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features: GeoJSON.Feature<GeoJSON.Point>[] = [];
  for (const s of stations ?? []) {
    if (!s || typeof s.code !== 'string' || !fin(s.lat) || !fin(s.lon)) continue;
    const v = snowStationView(s, opts.now, opts.dailyCurrent);
    const fresh = v.hs != null && v.n24 != null && v.n24 >= 1 ? v.n24 : 0;
    features.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
      properties: {
        code: s.code,
        name: s.label || s.code,
        cls: v.cls,
        label: v.hs == null ? '' : String(v.hs),
        fresh: fresh ? ` +${fresh}` : '',
        slope: s.type === 'SNOW_SLOPE' ? 1 : 0,
        sk: v.hs == null ? 0 : -(fresh * 1000 + v.hs),
      },
    });
  }
  return { type: 'FeatureCollection', features };
}

/** Newest measurement time (ISO) of the stations, null if none has one. */
export function newestMeasurement(stations: readonly SnowStation[] | null | undefined): string | null {
  let best: string | null = null;
  let bestMs = -Infinity;
  for (const s of stations ?? []) {
    const t = s?.time ? Date.parse(s.time) : NaN;
    if (Number.isFinite(t) && t > bestMs) {
      bestMs = t;
      best = s.time;
    }
  }
  return best;
}

/** MapLibre colour expression for a feature's `cls` (grey for SNOW_NO_CLASS). */
export function snowClassColor(noData: string): unknown[] {
  const out: unknown[] = ['match', ['get', 'cls']];
  SNOW_DEPTH_COLORS.forEach((c, i) => out.push(i, c));
  out.push(noData);
  return out;
}
