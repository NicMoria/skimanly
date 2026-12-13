import { STATION_MAX_AGE_H, dailySnowCurrent } from '@/lib/conditions';
import { distanceKm } from '@/lib/format';
import type { SnowMapLayerId, SnowStation } from '@/lib/types';

/**
 * The snow map's classes (depth and new snow) and the SLF IMIS stations next to it. The map itself (the snow map grid,
 * snowmap-image.ts) is an estimate and draws no stations; a tap on it opens a spot card that, on the depth and
 * last-24-h layers, names the nearest current flat-field station and what it measured (nearestStation), so a
 * measurement is always one tap from the estimate. On the other layers there is no such row: a station's 24 h figure
 * would not match a 72 h or forecast map. Pure: no MapLibre or React import.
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

/**
 * New-snow classes (cm, lower bounds) of the new-snow layers. Class 0 (under 1 cm) has no colour on the map; classes
 * 1–7 are NEW_SNOW_COLORS[cls − 1].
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

/** `cls` of a station without a current depth (no numbers). */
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
 * What the spot card's station row shows on a snow map layer: `depth` (the nearest station's depth), `new24` (its 24 h
 * new snow) or `off` (no row: a station's 24 h figure doesn't match a 72 h or a forecast map).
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
 * it didn't load (the report has no dailyDates) or wasn't passed; then, as when it is out of date, a station's 24 h new
 * snow is the measured change only and the station row says so.
 */
export function dailySnowState(
  dailyDates: readonly string[] | null | undefined,
  now: number,
): { current: boolean; lastDate: string | null } {
  const lastDate = Array.isArray(dailyDates) && dailyDates.length ? dailyDates[dailyDates.length - 1] : null;
  return { current: dailySnowCurrent(dailyDates, now), lastDate: typeof lastDate === 'string' ? lastDate : null };
}

/** One station's numbers as the map would show them. Rounded cm; all null when the measurement isn't current. */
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

/** The spot card's station row only names a station this close to the tapped spot (km). */
export const STATION_ROW_KM = 25;

/** The nearest station's measurement for the spot card. */
export interface NearestStation {
  station: SnowStation;
  /** Distance from the tapped spot (km). */
  km: number;
  /** Depth (cm) on the depth layer, 24 h new snow (cm, stationNewSnow24; may be negative: settling) on last 24 h. */
  value: number;
}

/**
 * The station the spot card names at lon/lat on a layer: the nearest one within STATION_ROW_KM with a current
 * (stationCurrent), flat-field (not SNOW_SLOPE: less representative) measurement of the layer's figure — depth `hs`
 * on depth, stationNewSnow24 on last 24 h (SLF's daily value only while `dailyCurrent`). On a tie, the lower code.
 * null on the layers without a station row (snowStationMode 'off'), while there are no stations, or none in reach.
 */
export function nearestStation(
  stations: readonly SnowStation[] | null | undefined,
  lon: number,
  lat: number,
  layer: SnowMapLayerId,
  now: number,
  dailyCurrent: boolean,
): NearestStation | null {
  const mode = snowStationMode(layer);
  if (mode === 'off' || !fin(lon) || !fin(lat)) return null;
  let best: NearestStation | null = null;
  for (const s of stations ?? []) {
    if (!s || typeof s.code !== 'string' || s.type === 'SNOW_SLOPE' || !fin(s.lat) || !fin(s.lon)) continue;
    if (!stationCurrent(s, now)) continue;
    const value = mode === 'depth' ? s.hs : stationNewSnow24(s, dailyCurrent);
    if (!fin(value)) continue;
    const km = distanceKm(lat, lon, s.lat, s.lon);
    if (!(km <= STATION_ROW_KM)) continue;
    if (!best || km < best.km || (km === best.km && s.code < best.station.code)) best = { station: s, km, value };
  }
  return best;
}
