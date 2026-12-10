/**
 * Condition flags from live weather (Open-Meteo, downscaled to the summit) and SLF IMIS snow stations.
 * Pure and isomorphic. Flags are short, concrete sentences; severity uses the RiskClass palette.
 */
import { addDays, zurichDate } from './format';
import { DAILY_MAX_LAG_DAYS } from './powder';
import type { ConditionFlag, DayWeather, SnowStation, WeatherForecast } from './types';

// ─────────────────────────── thresholds ───────────────────────────

export const NEW_SNOW_ORANGE_CM = 20;
export const NEW_SNOW_RED_CM = 40;
export const GUST_ORANGE_KMH = 60;
export const GUST_RED_KMH = 90;
export const VERY_COLD_C = -20;
/** Rain (mm, water not falling as snow) that counts as "rain on snow". */
export const RAIN_MM = 2;
/** Mean daytime cloud cover (%) from which visibility is flagged. */
export const CLOUD_PCT = 90;
export const STATION_NEW_SNOW_ORANGE_CM = 20;
export const STATION_NEW_SNOW_RED_CM = 40;
export const STATION_GUST_ORANGE_KMH = 60;
export const THIN_SNOW_CM = 30;
/** Station measurements older than this are ignored. */
export const STATION_MAX_AGE_H = 36;

const FOG_CODES = new Set([45, 48]);
const HEAVY_SNOW_CODES = new Set([75, 86]);
const THUNDER_CODES = new Set([95, 96, 99]);

// ─────────────────────────── WMO weather codes ───────────────────────────

const WMO: Record<number, string> = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Rime fog',
  51: 'Light drizzle',
  53: 'Drizzle',
  55: 'Dense drizzle',
  56: 'Freezing drizzle',
  57: 'Freezing drizzle',
  61: 'Light rain',
  63: 'Rain',
  65: 'Heavy rain',
  66: 'Freezing rain',
  67: 'Heavy freezing rain',
  71: 'Light snow',
  73: 'Snow',
  75: 'Heavy snow',
  77: 'Snow grains',
  80: 'Light showers',
  81: 'Showers',
  82: 'Heavy showers',
  85: 'Snow showers',
  86: 'Heavy snow showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm with hail',
  99: 'Thunderstorm with hail',
};

/** WMO weather code → short English label. */
export function weatherLabel(code: number): string {
  return WMO[code] ?? (Number.isFinite(code) ? 'Unsettled' : 'Unknown');
}

// ─────────────────────────── helpers ───────────────────────────

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const r0 = (v: number) => Math.round(v);
const r10 = (v: number) => Math.round(v / 10) * 10;
const r50 = (v: number) => Math.round(v / 50) * 50;
/** Unicode minus for negative temperatures. */
const temp = (v: number) => `${r0(v) < 0 ? '−' : ''}${Math.abs(r0(v))} °C`;

/** Indices of the hourly entries belonging to `date` (YYYY-MM-DD) between fromH and toH (local hours). */
function hoursOf(hourly: WeatherForecast['hourly'] | undefined, date: string, fromH = 0, toH = 23): number[] {
  if (!hourly?.time?.length || !date) return [];
  const out: number[] = [];
  for (let i = 0; i < hourly.time.length; i++) {
    const t = hourly.time[i];
    if (typeof t !== 'string' || !t.startsWith(date)) continue;
    const h = parseInt(t.slice(11, 13), 10);
    if (Number.isFinite(h) && h >= fromH && h <= toH) out.push(i);
  }
  return out;
}

function maxOf(arr: readonly number[] | undefined, idx: number[]): number | null {
  if (!arr) return null;
  let m: number | null = null;
  for (const i of idx) {
    const v = arr[i];
    if (fin(v) && (m == null || v > m)) m = v;
  }
  return m;
}

function meanOf(arr: readonly number[] | undefined, idx: number[]): number | null {
  if (!arr) return null;
  let s = 0;
  let n = 0;
  for (const i of idx) {
    const v = arr[i];
    if (fin(v)) {
      s += v;
      n++;
    }
  }
  return n ? s / n : null;
}

const RANK = { red: 3, orange: 2, unknown: 1, green: 0 } as const;
function sortFlags(flags: ConditionFlag[]): ConditionFlag[] {
  return flags
    .map((f, i) => ({ f, i }))
    .sort((a, b) => RANK[b.f.severity] - RANK[a.f.severity] || a.i - b.i)
    .map((x) => x.f);
}

// ─────────────────────────── new snow from the forecast ───────────────────────────

/** Open-Meteo's fixed snow ratio: cm of snow per mm of water. */
const MODEL_CM_PER_MM = 0.7;

/**
 * New snow (cm) for a forecast day. Open-Meteo's snowfall uses a fixed 0.7 cm per mm of water, which under-reads cold
 * new snow 1.4–4× against SLF; this takes the water back and applies a temperature-dependent density (Hedstrom &
 * Pomeroy 1998: ρ = 67.92 + 51.25·e^(T/2.59) kg/m³, T = mean of tMin/tMax clamped to −20…2 °C). Never below the
 * model's own figure.
 */
export function forecastNewSnowCm(day: DayWeather): number {
  const snow = fin(day?.snowfallCm) ? Math.max(0, day.snowfallCm) : 0;
  if (snow === 0) return 0;
  const ts = [day.tMin, day.tMax].filter(fin);
  if (!ts.length) return snow;
  const t = Math.min(2, Math.max(-20, ts.reduce((a, b) => a + b, 0) / ts.length));
  const rho = 67.92 + 51.25 * Math.exp(t / 2.59);
  const water = snow / MODEL_CM_PER_MM;
  return Math.max(snow, (water * 100) / rho);
}

// ─────────────────────────── weather flags ───────────────────────────

/**
 * Flags for one forecast day at a tour (el = summit, lo/hi = track min/max elevation).
 * `hourly` (optional) refines visibility and wind using daytime hours (07–16 h).
 * Returns one green "good conditions" flag when nothing is flagged.
 */
export function weatherFlags(
  day: DayWeather,
  tour: { el: number; lo: number; hi: number },
  hourly?: WeatherForecast['hourly'],
): ConditionFlag[] {
  const flags: ConditionFlag[] = [];
  if (!day) return flags;
  const daytime = hoursOf(hourly, day.date, 7, 16);

  // New snow (temperature-dependent density; the rain split below keeps Open-Meteo's own snowfall)
  const snowRaw = fin(day.snowfallCm) ? day.snowfallCm : 0;
  const snow = forecastNewSnowCm(day);
  if (snow >= NEW_SNOW_RED_CM) {
    flags.push({ severity: 'red', text: `Heavy snowfall: ≈${r0(snow)} cm of new snow — avalanche danger rises fast` });
  } else if (snow >= NEW_SNOW_ORANGE_CM) {
    flags.push({ severity: 'orange', text: `New snow: ≈${r0(snow)} cm expected — fresh snow and wind slabs` });
  }

  // Wind (daily max gust; hourly daytime gusts can only raise it)
  let gust = fin(day.gustMax) ? day.gustMax : fin(day.windMax) ? day.windMax : 0;
  const hGust = maxOf(hourly?.gust, daytime);
  if (hGust != null && hGust > gust) gust = hGust;
  if (gust >= GUST_RED_KMH) {
    flags.push({ severity: 'red', text: `Storm: gusts up to ${r0(gust)} km/h at the summit — wind slabs, cold and hard going` });
  } else if (gust >= GUST_ORANGE_KMH) {
    flags.push({ severity: 'orange', text: `Strong wind: gusts up to ${r0(gust)} km/h at the summit — fresh wind slabs likely` });
  }

  // Warming: freezing level above the highest point of the route
  const fl = fin(day.freezingLevelMax) ? day.freezingLevelMax : null;
  if (fl != null && fin(tour.hi) && fl > tour.hi && fin(day.tMax) && day.tMax > 0) {
    flags.push({
      severity: 'orange',
      text: `Warm: freezing level up to ≈${r50(fl)} m, above the route's high point — snow softens during the day, start early`,
    });
  }

  // Rain on snow: precipitation not falling as snow (Open-Meteo: 7 cm of snow ≈ 10 mm of water)
  const precip = fin(day.precipMm) ? day.precipMm : 0;
  const rain = precip - snowRaw / MODEL_CM_PER_MM;
  if (rain >= RAIN_MM && fl != null && fin(tour.lo) && fl > tour.lo) {
    const upTo = fin(tour.hi) ? Math.min(fl, tour.hi) : fl;
    flags.push({
      severity: 'orange',
      text: `Rain on snow up to ≈${r50(upTo)} m (${r0(rain)} mm) — wet snow, wet-snow avalanches possible`,
    });
  }

  // Visibility
  const code = fin(day.weatherCode) ? day.weatherCode : -1;
  const cloud = meanOf(hourly?.cloud, daytime);
  const fogHours = daytime.filter((i) => FOG_CODES.has(hourly?.weatherCode?.[i] as number)).length;
  if (FOG_CODES.has(code) || fogHours >= 3) {
    flags.push({ severity: 'orange', text: 'Poor visibility: fog expected — route finding and slope assessment are hard' });
  } else if (HEAVY_SNOW_CODES.has(code)) {
    flags.push({ severity: 'orange', text: 'Poor visibility: heavy snowfall — route finding and slope assessment are hard' });
  } else if (cloud != null && cloud >= CLOUD_PCT && !(snow >= NEW_SNOW_ORANGE_CM)) {
    flags.push({ severity: 'orange', text: `Poor visibility likely: ${r10(cloud)} % cloud cover during the day` });
  }
  if (THUNDER_CODES.has(code)) {
    flags.push({ severity: 'orange', text: 'Thunderstorms possible — avoid ridges and summits in the afternoon' });
  }

  // Cold
  if (fin(day.tMin) && day.tMin <= VERY_COLD_C) {
    flags.push({ severity: 'orange', text: `Very cold: down to ${temp(day.tMin)} at the summit — frostbite risk, especially with wind` });
  }

  if (flags.length === 0) {
    const parts: string[] = [weatherLabel(code)];
    if (fin(day.tMin) && fin(day.tMax)) parts.push(`${temp(day.tMin)} to ${temp(day.tMax)}`);
    if (gust > 0) parts.push(`gusts ${r0(gust)} km/h`);
    flags.push({ severity: 'green', text: `Good conditions: ${parts.join(', ')}` });
  }
  return sortFlags(flags);
}

// ─────────────────────────── snow-station flags ───────────────────────────

/**
 * Whether SLF's daily new snow (SnowReport.dailyDates) is current: its last date is at most DAILY_MAX_LAG_DAYS before
 * today (Europe/Zurich), the same rule as powderEstimate. Older or missing data counts as missing for the list rows
 * and the new-snow filter.
 */
export function dailySnowCurrent(dailyDates: readonly string[] | null | undefined, now: number = Date.now()): boolean {
  const last = Array.isArray(dailyDates) && dailyDates.length ? dailyDates[dailyDates.length - 1] : null;
  if (typeof last !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(last)) return false;
  return last >= addDays(zurichDate(new Date(now)), -DAILY_MAX_LAG_DAYS);
}

function isFresh(time: string | null, now: number): boolean {
  if (!time) return true; // unknown age: assume current
  const t = Date.parse(time);
  if (!Number.isFinite(t)) return true;
  return now - t <= STATION_MAX_AGE_H * 3600e3;
}

/** Last finite value of a station's daily new snow (the 24 h to ≈07:00 of the last date). */
function lastHn(s: SnowStation): number | null {
  const v = Array.isArray(s.hn) && s.hn.length ? s.hn[s.hn.length - 1] : null;
  return fin(v) ? v : null;
}

/** Sum of a station's last 3 daily new-snow values (nulls left out: a lower bound); null if all are null. */
function hn3Of(s: SnowStation): number | null {
  if (!Array.isArray(s.hn)) return null;
  const vals = s.hn.slice(-3).filter(fin);
  return vals.length ? vals.reduce((a, b) => a + b, 0) : null;
}

/** The station with the highest value (first wins on a tie); null if no station has one. */
function maxStation(list: SnowStation[], value: (s: SnowStation) => number | null): { s: SnowStation; v: number } | null {
  let best: { s: SnowStation; v: number } | null = null;
  for (const s of list) {
    const v = value(s);
    if (v != null && fin(v) && (!best || v > best.v)) best = { s, v };
  }
  return best;
}

const maxFinite = (...vals: unknown[]): number | null => {
  const f = vals.filter(fin);
  return f.length ? Math.max(...f) : null;
};

/**
 * Flags from nearby IMIS stations (pass them nearest first, as listed in TourDetail.stations).
 * Warnings use the most cautious station: the most new snow, the strongest wind, the thinnest snow cover of the
 * flat-field stations and the nearest station. The green line uses the nearest flat-field station with a depth.
 */
export function snowFlags(stations: SnowStation[], now: number = Date.now()): ConditionFlag[] {
  const flags: ConditionFlag[] = [];
  const list = (stations ?? []).filter((s) => s && isFresh(s.time, now));
  if (list.length === 0) return flags;
  const name = (s: SnowStation) => `${s.label || s.code}${fin(s.elevation) ? ` (${r0(s.elevation)} m)` : ''}`;
  const level = (v: number): 'red' | 'orange' | null =>
    v >= STATION_NEW_SNOW_RED_CM ? 'red' : v >= STATION_NEW_SNOW_ORANGE_CM ? 'orange' : null;

  // New snow in 24 h: measured depth change or SLF's daily new snow, whichever is higher
  const n24 = maxStation(list, (s) => maxFinite(s.hs24, lastHn(s)));
  const sev24 = n24 ? level(n24.v) : null;
  if (n24 && sev24) {
    flags.push({ severity: sev24, text: `+${r0(n24.v)} cm of new snow in 24 h at ${name(n24.s)}` });
  }

  // New snow in 3 days, when it says more than the 24 h flag
  const n72 = maxStation(list, hn3Of);
  const sev72 = n72 ? level(n72.v) : null;
  if (n72 && sev72 && RANK[sev72] > (sev24 ? RANK[sev24] : -1)) {
    flags.push({
      severity: sev72,
      text: `+${r0(n72.v)} cm of new snow in 3 days at ${name(n72.s)} — fresh snow and drifts are easy to trigger`,
    });
  }

  const sw = maxStation(list, (s) => maxFinite(s.vwMax, s.gustMax));
  if (sw && sw.v >= STATION_GUST_ORANGE_KMH) {
    flags.push({ severity: 'orange', text: `Strong wind measured: gusts ${r0(sw.v)} km/h at ${name(sw.s)} — snow is being drifted` });
  }

  // Thin snow: the lowest depth of the flat-field stations plus the nearest station with a depth, whatever its type
  // (other slope stations read bare ground on sunny slopes, so they don't count). With no flat-field depth, every
  // station counts, so a thin reading never turns into a green line.
  const flat = list.filter((s) => s.type !== 'SNOW_SLOPE');
  const nearest = list.find((s) => fin(s.hs));
  const thinPool = flat.some((s) => fin(s.hs)) ? (nearest ? [...flat, nearest] : flat) : list;
  let thin: SnowStation | null = null;
  for (const s of thinPool) if (fin(s.hs) && (!thin || s.hs < (thin.hs as number))) thin = s;
  if (thin && fin(thin.hs) && thin.hs < THIN_SNOW_CM) {
    flags.push({ severity: 'orange', text: `Thin snow cover: ${r0(Math.max(0, thin.hs))} cm at ${name(thin)} — watch for rocks` });
  }

  const sh = flat.find((s) => fin(s.hs)) ?? list.find((s) => fin(s.hs));
  if (flags.length === 0 && sh && fin(sh.hs)) {
    // Same 24 h figure as the new-snow flag and the station rows: the measured change or SLF's daily value, the higher.
    const d24 = maxFinite(sh.hs24, lastHn(sh));
    const d = d24 != null && Math.abs(d24) >= 1 ? `, ${d24 > 0 ? '+' : '−'}${Math.abs(r0(d24))} cm in 24 h` : '';
    flags.push({ severity: 'green', text: `Snow depth ${r0(sh.hs)} cm at ${name(sh)}${d}` });
  }
  return sortFlags(flags);
}
