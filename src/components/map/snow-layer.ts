import { STATION_MAX_AGE_H, dailySnowCurrent } from '@/lib/conditions';
import type { SnowMapLayerId, SnowStation } from '@/lib/types';

/**
 * The SLF IMIS stations on the snow map: discs coloured by class, with their measured numbers. On the depth layer
 * they show depth and 24 h new snow ("52 +23", depth colours); on the last-24-h layer their 24 h new snow ("+23",
 * new-snow colours); on the other layers they are hidden (a station's 24 h figure would not match a 72 h or forecast
 * map). The map behind them (the snow map grid, snowmap-image.ts) is an estimate; the discs are measurements.
 * Pure: no MapLibre or React import.
 */

/**
 * Depth classes (cm, lower bounds), light → dark. Their colours are SNOW_DEPTH_COLORS (same order); stations are drawn
 * in those colours as the raster shows them (snowmap-image.ts STATION_FILL), 0 cm white.
 */
export const SNOW_DEPTH_STEPS: readonly { min: number; label: string }[] = [
  { min: 0, label: '0' },
  { min: 1, label: '1' },
  { min: 25, label: '25' },
  { min: 50, label: '50' },
  { min: 100, label: '100' },
  { min: 150, label: '150' },
  { min: 200, label: '200+' },
];

/**
 * New-snow classes (cm, lower bounds) of the new-snow layers and of the stations on the last-24-h layer. Class 0
 * (under 1 cm) has no colour on the map (a white disc for a station); classes 1–7 are NEW_SNOW_COLORS[cls − 1] (stations:
 * as the raster shows them, snowmap-image.ts STATION_FILL).
 */
export const NEW_SNOW_STEPS: readonly { min: number; label: string }[] = [
  { min: 0, label: '0' },
  { min: 1, label: '1' },
  { min: 5, label: '5' },
  { min: 10, label: '10' },
  { min: 20, label: '20' },
  { min: 30, label: '30' },
  { min: 50, label: '50' },
  { min: 80, label: '80+' },
];

/** `cls` of a station without a current depth (grey disc, no numbers). */
export const SNOW_NO_CLASS = -1;

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function stepClass(steps: readonly { min: number }[], value: number): number {
  const cm = Math.max(0, Math.round(value));
  let cls = 0;
  for (let i = 0; i < steps.length; i++) if (cm >= steps[i].min) cls = i;
  return cls;
}

/** Depth class (index into SNOW_DEPTH_STEPS) of a depth in cm, as the label shows it (rounded, never below 0). */
export function snowDepthClass(hsCm: number): number {
  return stepClass(SNOW_DEPTH_STEPS, hsCm);
}

/** New-snow class (index into NEW_SNOW_STEPS) of new snow in cm (rounded; settling, below 0, counts as 0). */
export function newSnowClass(cm: number): number {
  return stepClass(NEW_SNOW_STEPS, cm);
}

/**
 * What the stations show on a snow map layer: `depth` (depth discs, "52 +23"), `new24` (24 h new snow, "+23") or
 * `off` (hidden: their 24 h figure doesn't match a 72 h or a forecast map).
 */
export type SnowStationMode = 'depth' | 'new24' | 'off';

export function snowStationMode(layer: SnowMapLayerId): SnowStationMode {
  if (layer === 'depth') return 'depth';
  if (layer === 'past24') return 'new24';
  return 'off';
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
 * Station discs for the `snow` source. Properties: code, name, cls (class, -1 = grey), m (0 = depth classes, 1 =
 * new-snow classes), label, fresh, slope (1 = SNOW_SLOPE: measured on a slope, less representative of the area;
 * drawn as a ring, not a disc), sk (label priority, lower = placed first).
 *  mode `depth` (default): cls = depth class; label = depth ('' when grey); fresh = ' +23' from 1 cm of new snow in
 *    24 h, else ''; most new snow, then the deepest, placed first.
 *  mode `new24`: cls = new-snow class of the 24 h new snow (-1 = grey: not current or unknown); label = '+23', or '0'
 *    under 1 cm; fresh = ''; most new snow placed first.
 *  mode `off`: no features.
 */
export function snowToGeoJSON(
  stations: readonly SnowStation[] | null | undefined,
  opts: { now: number; dailyCurrent: boolean; mode?: SnowStationMode },
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const mode = opts.mode ?? 'depth';
  const features: GeoJSON.Feature<GeoJSON.Point>[] = [];
  if (mode === 'off') return { type: 'FeatureCollection', features };
  for (const s of stations ?? []) {
    if (!s || typeof s.code !== 'string' || !fin(s.lat) || !fin(s.lon)) continue;
    const v = snowStationView(s, opts.now, opts.dailyCurrent);
    const base = {
      code: s.code,
      name: s.label || s.code,
      slope: s.type === 'SNOW_SLOPE' ? 1 : 0,
    };
    let properties: Record<string, unknown>;
    if (mode === 'new24') {
      const n = v.current && v.n24 != null ? Math.max(0, v.n24) : null;
      properties = {
        ...base,
        cls: n == null ? SNOW_NO_CLASS : newSnowClass(n),
        m: 1,
        label: n == null ? '' : n >= 1 ? `+${n}` : '0',
        fresh: '',
        sk: n == null ? 0 : -n,
      };
    } else {
      const fresh = v.hs != null && v.n24 != null && v.n24 >= 1 ? v.n24 : 0;
      properties = {
        ...base,
        cls: v.cls,
        m: 0,
        label: v.hs == null ? '' : String(v.hs),
        fresh: fresh ? ` +${fresh}` : '',
        sk: v.hs == null ? 0 : -(fresh * 1000 + v.hs),
      };
    }
    features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [s.lon, s.lat] }, properties });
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

/**
 * The colours of the station discs. Pass the class colours as the snow map raster shows them (snowmap-image.ts
 * layerSwatches: each class at the raster's opacity over white), so a disc matches its own class in the legend and on
 * the raster, never a higher one.
 */
export interface StationPalette {
  /** No current value: a grey disc. */
  noData: string;
  /** 0 cm of depth / under 1 cm of new snow: no colour on the raster either. */
  zero: string;
  /** Depth class (SNOW_DEPTH_STEPS index) → colour; index 0 is unused (`zero`). */
  depth: readonly string[];
  /** New-snow class (NEW_SNOW_STEPS index) → colour; index 0 is unused (`zero`). */
  newSnow: readonly string[];
}

function classMatch(steps: number, colors: readonly string[], zero: string, noData: string): unknown[] {
  const out: unknown[] = ['match', ['get', 'cls'], 0, zero];
  for (let i = 1; i < steps; i++) out.push(i, colors[i]);
  out.push(noData);
  return out;
}

/** MapLibre colour expression for a feature's depth `cls`: `zero` at 0 cm, grey for SNOW_NO_CLASS. */
export function snowClassColor(p: Pick<StationPalette, 'noData' | 'zero' | 'depth'>): unknown[] {
  return classMatch(SNOW_DEPTH_STEPS.length, p.depth, p.zero, p.noData);
}

/** MapLibre colour expression for a feature's new-snow `cls`: `zero` under 1 cm, grey for SNOW_NO_CLASS. */
export function newSnowClassColor(p: Pick<StationPalette, 'noData' | 'zero' | 'newSnow'>): unknown[] {
  return classMatch(NEW_SNOW_STEPS.length, p.newSnow, p.zero, p.noData);
}

/** A station's colour in either view: new-snow classes when its `m` is 1, depth classes otherwise. */
export function stationClassColor(p: StationPalette): unknown[] {
  return ['case', ['==', ['get', 'm'], 1], newSnowClassColor(p), snowClassColor(p)];
}

/** One station's colour, as stationClassColor draws it (`m` 1: new-snow classes), for the card and legend swatches. */
export function stationColor(p: StationPalette, m: 0 | 1, cls: number): string {
  const n = m === 1 ? NEW_SNOW_STEPS.length : SNOW_DEPTH_STEPS.length;
  if (!Number.isInteger(cls) || cls < 0 || cls >= n) return p.noData;
  return cls === 0 ? p.zero : (m === 1 ? p.newSnow : p.depth)[cls];
}
