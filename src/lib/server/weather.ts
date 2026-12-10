/**
 * Open-Meteo → WeatherForecast (src/lib/types.ts).
 * Pure helpers (query parsing + response mapping) are exported for tests; `getForecast` does the I/O.
 */
import type { DayWeather, WeatherForecast } from '@/lib/types';
import { fetchJson, parseNum, round } from './http';
import { Memo } from './memo';

/** Switzerland ± margin. */
export const WEATHER_BOUNDS = { latMin: 45.4, latMax: 48.2, lonMin: 5.5, lonMax: 11, elMin: 0, elMax: 4800 } as const;

export interface WeatherQuery {
  lat: number; // rounded to 3 decimals
  lon: number;
  elevation: number | null; // integer metres, null = let Open-Meteo use its terrain model
}

export function parseWeatherQuery(sp: URLSearchParams): { ok: true; query: WeatherQuery } | { ok: false; error: string } {
  const b = WEATHER_BOUNDS;
  const lat = parseNum(sp.get('lat'));
  const lon = parseNum(sp.get('lon'));
  if (lat == null || lon == null) return { ok: false, error: 'lat and lon are required numbers' };
  if (lat < b.latMin || lat > b.latMax || lon < b.lonMin || lon > b.lonMax) {
    return { ok: false, error: `lat/lon outside Switzerland (lat ${b.latMin}–${b.latMax}, lon ${b.lonMin}–${b.lonMax})` };
  }
  const rawEl = sp.get('elevation');
  let elevation: number | null = null;
  if (rawEl != null && rawEl.trim() !== '') {
    const el = parseNum(rawEl);
    if (el == null || el < b.elMin || el > b.elMax) {
      return { ok: false, error: `elevation must be a number between ${b.elMin} and ${b.elMax} m` };
    }
    elevation = Math.round(el);
  }
  return { ok: true, query: { lat: round(lat, 3)!, lon: round(lon, 3)!, elevation } };
}

const DAILY = [
  'temperature_2m_max',
  'temperature_2m_min',
  'snowfall_sum',
  'precipitation_sum',
  'wind_speed_10m_max',
  'wind_gusts_10m_max',
  'weather_code',
  'sunrise',
  'sunset',
] as const;
const HOURLY = [
  'temperature_2m',
  'wind_speed_10m',
  'wind_gusts_10m',
  'freezing_level_height',
  'snowfall',
  'cloud_cover',
  'weather_code',
] as const;

export function openMeteoUrl(q: WeatherQuery): string {
  const u = new URL('https://api.open-meteo.com/v1/forecast');
  u.searchParams.set('latitude', String(q.lat));
  u.searchParams.set('longitude', String(q.lon));
  if (q.elevation != null) u.searchParams.set('elevation', String(q.elevation));
  u.searchParams.set('timezone', 'Europe/Zurich');
  u.searchParams.set('forecast_days', '7');
  u.searchParams.set('wind_speed_unit', 'kmh');
  u.searchParams.set('daily', DAILY.join(','));
  u.searchParams.set('hourly', HOURLY.join(','));
  return u.toString();
}

type Series = Array<number | null | undefined> | undefined;

/** Subset of the Open-Meteo response we rely on. */
export interface OpenMeteoResponse {
  elevation?: number;
  daily?: { time?: string[]; sunrise?: string[]; sunset?: string[]; [key: string]: unknown };
  hourly?: { time?: string[]; [key: string]: unknown };
}

/** Replace gaps (null) by the previous finite value (or `fallback` at the start). Open-Meteo rarely has gaps. */
function fillForward(series: Series, n: number, fallback = 0, digits = 1): number[] {
  const out: number[] = new Array(n);
  let last = fallback;
  for (let i = 0; i < n; i++) {
    const v = series?.[i];
    if (typeof v === 'number' && Number.isFinite(v)) last = v;
    out[i] = round(last, digits)!;
  }
  return out;
}

/** Sums: a gap means "nothing measured/forecast" → 0. */
function zeroFill(series: Series, n: number, digits = 1): number[] {
  const out: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const v = series?.[i];
    out[i] = typeof v === 'number' && Number.isFinite(v) ? round(v, digits)! : 0;
  }
  return out;
}

export function toWeatherForecast(raw: OpenMeteoResponse, q: WeatherQuery, now = new Date()): WeatherForecast {
  const h = raw.hourly ?? {};
  const hs = (key: (typeof HOURLY)[number]): Series => (Array.isArray(h[key]) ? (h[key] as Series) : undefined);
  const time = Array.isArray(h.time) ? h.time : [];
  const n = time.length;
  const hourly: WeatherForecast['hourly'] = {
    time,
    temp: fillForward(hs('temperature_2m'), n),
    wind: fillForward(hs('wind_speed_10m'), n),
    gust: fillForward(hs('wind_gusts_10m'), n),
    freezingLevel: fillForward(hs('freezing_level_height'), n, 0, 0),
    snowfall: zeroFill(hs('snowfall'), n),
    cloud: fillForward(hs('cloud_cover'), n, 0, 0),
    weatherCode: fillForward(hs('weather_code'), n, 0, 0),
  };

  // Max freezing level per local date (hourly time is "YYYY-MM-DDTHH:mm" in Europe/Zurich).
  const flMax = new Map<string, number>();
  const fl = hs('freezing_level_height');
  for (let i = 0; i < n; i++) {
    const v = fl?.[i];
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    const date = time[i].slice(0, 10);
    const prev = flMax.get(date);
    if (prev === undefined || v > prev) flMax.set(date, v);
  }

  const d = raw.daily ?? {};
  const dates = Array.isArray(d.time) ? d.time : [];
  const num = (key: (typeof DAILY)[number], i: number, digits = 1, fallback = 0): number => {
    const arr = d[key];
    const v = Array.isArray(arr) ? (arr as Series)?.[i] : undefined;
    return typeof v === 'number' && Number.isFinite(v) ? round(v, digits)! : fallback;
  };
  const str = (arr: string[] | undefined, i: number): string => (Array.isArray(arr) && typeof arr[i] === 'string' ? arr[i] : '');

  const days: DayWeather[] = dates.map((date, i) => ({
    date,
    tMin: num('temperature_2m_min', i),
    tMax: num('temperature_2m_max', i),
    snowfallCm: num('snowfall_sum', i),
    precipMm: num('precipitation_sum', i),
    windMax: num('wind_speed_10m_max', i, 0),
    gustMax: num('wind_gusts_10m_max', i, 0),
    freezingLevelMax: Math.round(flMax.get(date) ?? 0),
    weatherCode: num('weather_code', i, 0),
    sunrise: str(d.sunrise, i),
    sunset: str(d.sunset, i),
  }));

  const elevation =
    q.elevation ?? (typeof raw.elevation === 'number' && Number.isFinite(raw.elevation) ? Math.round(raw.elevation) : 0);

  return { lat: q.lat, lon: q.lon, elevation, fetchedAt: now.toISOString(), days, hourly };
}

/**
 * Forecast grid: 0.01° (≈ 1.1 km × 0.8 km, finer than the weather models) and 50 m of elevation
 * (≈ 0.3 °C). Nearby requests share one Open-Meteo call, and arbitrary coordinates cannot force a
 * fresh upstream call each, which would burn the shared Open-Meteo quota and push real entries out of the memo.
 */
export const WEATHER_GRID = { deg: 0.01, elM: 50 } as const;

export function snapWeatherQuery(q: WeatherQuery): WeatherQuery {
  const b = WEATHER_BOUNDS;
  const snapEl = (el: number) => Math.min(b.elMax, Math.max(b.elMin, Math.round(el / WEATHER_GRID.elM) * WEATHER_GRID.elM));
  return {
    lat: round(q.lat, 2)!,
    lon: round(q.lon, 2)!,
    elevation: q.elevation == null ? null : snapEl(q.elevation),
  };
}

export interface SummitPoint {
  lat: number;
  lon: number;
  el: number;
  /** Serve this point only to requests within this many metres of `el` (or without an elevation). */
  elTolM?: number;
}

/**
 * src/data/section-summits.json, written by scripts/build-tours.mjs (and build-lines.mjs) next to
 * public/data/tour-lines.json: [lat, lon, el] of the top of every network section entry, same rounding.
 */
export interface SectionSummitsFile {
  v: number;
  generatedAt: string;
  points: [number, number, number][];
}

/**
 * A section top is a point on a route line, not a named summit: it is served only near its own elevation (the app
 * sends the section entry's `el`; clients that snap to 50 m stay within 25 m), so it does not widen what the
 * weather route accepts around it.
 */
export const SECTION_EL_TOLERANCE_M = 100;

/**
 * Every point /api/weather serves: the tour summits of the full index and the tops of the network sections (the
 * app asks for a section's forecast at its top, see SECTION_EL_TOLERANCE_M). Still only known points.
 */
export function knownWeatherPoints(
  tours: readonly SummitPoint[],
  sections?: Pick<SectionSummitsFile, 'points'> | null,
): SummitPoint[] {
  const out: SummitPoint[] = tours.map(({ lat, lon, el }) => ({ lat, lon, el }));
  for (const p of sections?.points ?? []) {
    if (Array.isArray(p) && p.length === 3) out.push({ lat: p[0], lon: p[1], el: p[2], elTolM: SECTION_EL_TOLERANCE_M });
  }
  return out;
}

/** How far (degrees) a request may be from a known summit: covers clients that send 2–4 decimals. */
export const SUMMIT_TOLERANCE_DEG = 0.006;

/**
 * The app only asks for tour summits and section tops. This maps a request to the nearest known point (within
 * SUMMIT_TOLERANCE_DEG, the closest elevation first; a point with `elTolM` only within that many metres of the
 * requested elevation) and returns that point's snapped query, so the whole service has at most one upstream
 * query per known point; anything else → null.
 */
export function createSummitLookup(points: SummitPoint[]): (q: WeatherQuery) => WeatherQuery | null {
  const cell = (lat: number, lon: number) => `${Math.floor(lat * 100)},${Math.floor(lon * 100)}`;
  const cells = new Map<string, SummitPoint[]>();
  for (const p of points) {
    if (![p.lat, p.lon, p.el].every(Number.isFinite)) continue;
    const k = cell(p.lat, p.lon);
    const list = cells.get(k);
    if (list) list.push(p);
    else cells.set(k, [p]);
  }
  return (q) => {
    let best: SummitPoint | null = null;
    let bestEl = Infinity;
    let bestD = Infinity;
    const i0 = Math.floor(q.lat * 100);
    const j0 = Math.floor(q.lon * 100);
    for (let di = -1; di <= 1; di++) {
      for (let dj = -1; dj <= 1; dj++) {
        for (const p of cells.get(`${i0 + di},${j0 + dj}`) ?? []) {
          const d = Math.max(Math.abs(p.lat - q.lat), Math.abs(p.lon - q.lon));
          if (d > SUMMIT_TOLERANCE_DEG) continue;
          const dEl = q.elevation == null ? 0 : Math.abs(p.el - q.elevation);
          if (p.elTolM != null && dEl > p.elTolM) continue;
          if (dEl < bestEl || (dEl === bestEl && d < bestD)) {
            best = p;
            bestEl = dEl;
            bestD = d;
          }
        }
      }
    }
    return best ? snapWeatherQuery({ lat: best.lat, lon: best.lon, elevation: Math.round(best.el) }) : null;
  };
}

const memo = new Memo<WeatherForecast>({ ttlMs: 15 * 60_000, staleOnErrorMs: 3 * 3600_000, maxEntries: 500 });

/**
 * Forecast for the grid cell of `q` (the response's lat/lon/elevation are the snapped values).
 * `beforeFetch` runs only when Open-Meteo is actually called (not for memo hits); it may throw to refuse.
 */
export async function getForecast(query: WeatherQuery, beforeFetch?: () => void): Promise<WeatherForecast> {
  const q = snapWeatherQuery(query);
  const key = `${q.lat},${q.lon},${q.elevation ?? ''}`;
  return memo.get(key, async () => {
    beforeFetch?.();
    const raw = await fetchJson<OpenMeteoResponse>(openMeteoUrl(q), { timeoutMs: 10_000 });
    if (!raw?.daily?.time?.length || !raw?.hourly?.time?.length) throw new Error('Open-Meteo response has no data');
    return toWeatherForecast(raw, q);
  });
}
