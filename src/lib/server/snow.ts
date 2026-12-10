/**
 * SLF IMIS stations + last-24 h measurements + daily new snow → SnowReport (src/lib/types.ts).
 *
 * Upstream (keyless, CORS-free from the server):
 *   https://measurement-api.slf.ch/public/api/imis/stations      ~207 stations, ~31 KB
 *   https://measurement-api.slf.ch/public/api/imis/measurements  last 24 h of 30-min values, all stations, ~3.3 MB
 *   https://measurement-api.slf.ch/public/api/imis/daily-snow?period_in_days=7
 *                                                                8 daily records per HS station, ~89 KB
 * Wind (VW_30MIN_MEAN / VW_30MIN_MAX) is reported in m/s (median ≈ 2 m/s, max ≈ 30 m/s) → converted to km/h.
 * Daily HN_1D for date D is SLF's SNOWPACK model at the station: new snow in the 24 h to ≈07:00 local on D (it does
 * not update later that day). Values under 2 cm come as 0. Daily HS is the reading of ≈18:00 UTC the day before,
 * so it is not used (depth now comes from the 30-min HS).
 */
import { addDays } from '@/lib/format';
import type { SnowReport, SnowStation } from '@/lib/types';
import { fetchJson, round } from './http';
import { Memo } from './memo';

export const IMIS_STATIONS_URL = 'https://measurement-api.slf.ch/public/api/imis/stations';
export const IMIS_MEASUREMENTS_URL = 'https://measurement-api.slf.ch/public/api/imis/measurements';
export const IMIS_DAILY_SNOW_URL = 'https://measurement-api.slf.ch/public/api/imis/daily-snow?period_in_days=7';

/** Days of new snow kept in the report (SnowReport.dailyDates). */
export const DAILY_SNOW_DAYS = 7;
/** Below this snow depth (cm) the surface sensor reads the ground, not snow. */
const TSS_MIN_HS_CM = 5;

export interface ImisStation {
  code: string;
  label?: string;
  lat?: number;
  lon?: number;
  elevation?: number;
  type?: string;
  country_code?: string;
  canton_code?: string;
}

export interface ImisMeasurement {
  station_code: string;
  measure_date: string; // ISO UTC, e.g. "2026-12-09T18:30:00Z"
  HS?: number | null; // snow depth (cm)
  TA_30MIN_MEAN?: number | null; // air temperature (°C)
  VW_30MIN_MEAN?: number | null; // wind speed mean (m/s)
  VW_30MIN_MAX?: number | null; // wind speed max / gust (m/s)
  TSS_30MIN_MEAN?: number | null; // snow-surface temperature (°C, infrared)
  [key: string]: unknown;
}

export interface ImisDailySnow {
  station_code: string;
  measure_date: string; // "2026-12-10T00:00:00", no zone: only the date part is used
  HS?: number | null; // ≈18:00 UTC of the day before (not used)
  HN_1D?: number | null; // new snow (cm), 24 h to ≈07:00 local
}

const MS_TO_KMH = 3.6;
const DAY_MS = 24 * 3600_000;
const HS24_TOLERANCE_MS = 3 * 3600_000;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const YMD = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Daily new snow → the report's dates (DAILY_SNOW_DAYS consecutive dates ending at the newest one, oldest first) and
 * HN_1D per station aligned to them. A date or station without a value gets null, never 0. null = no usable data.
 */
export function dailyNewSnow(daily: ImisDailySnow[] | null | undefined): { dates: string[]; hn: Map<string, (number | null)[]> } | null {
  if (!Array.isArray(daily)) return null;
  const byStation = new Map<string, Map<string, number | null>>();
  let newest = '';
  for (const r of daily) {
    if (!r || typeof r.station_code !== 'string' || typeof r.measure_date !== 'string') continue;
    const date = r.measure_date.slice(0, 10);
    if (!YMD.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) continue;
    if (date > newest) newest = date;
    let m = byStation.get(r.station_code);
    if (!m) byStation.set(r.station_code, (m = new Map()));
    // A negative amount is invalid: null, never 0.
    const v = isNum(r.HN_1D) && r.HN_1D >= 0 ? round(r.HN_1D, 1) : null;
    if (v != null || !m.has(date)) m.set(date, v);
  }
  if (!newest) return null;
  const dates = Array.from({ length: DAILY_SNOW_DAYS }, (_, i) => addDays(newest, i - DAILY_SNOW_DAYS + 1));
  const hn = new Map<string, (number | null)[]>();
  for (const [code, m] of byStation) hn.set(code, dates.map((d) => m.get(d) ?? null));
  return { dates, hn };
}

/**
 * Build the compact report. Only stations that report a snow depth (HS) are included. `daily` = the daily-snow
 * records; null/undefined (failed to load) → no dailyDates and no hn.
 */
export function buildSnowReport(
  stations: ImisStation[],
  measurements: ImisMeasurement[],
  now = new Date(),
  daily?: ImisDailySnow[] | null,
): SnowReport {
  const dn = dailyNewSnow(daily);
  // Group measurements per station, keeping (time, row) pairs.
  const byStation = new Map<string, Array<{ t: number; m: ImisMeasurement }>>();
  for (const m of measurements) {
    if (!m || typeof m.station_code !== 'string' || typeof m.measure_date !== 'string') continue;
    const t = Date.parse(m.measure_date);
    if (!Number.isFinite(t)) continue;
    let arr = byStation.get(m.station_code);
    if (!arr) byStation.set(m.station_code, (arr = []));
    arr.push({ t, m });
  }

  const out: SnowStation[] = [];
  for (const s of stations) {
    if (!s || typeof s.code !== 'string' || !isNum(s.lat) || !isNum(s.lon)) continue;
    const rows = byStation.get(s.code);
    if (!rows?.length) continue;
    rows.sort((a, b) => a.t - b.t);

    // Latest non-null HS.
    let latestIdx = -1;
    for (let i = rows.length - 1; i >= 0; i--) {
      if (isNum(rows[i].m.HS)) {
        latestIdx = i;
        break;
      }
    }
    if (latestIdx < 0) continue; // wind-only / flowcapt stations
    const latest = rows[latestIdx];
    const hsNow = Math.max(0, latest.m.HS as number); // sensors report small negatives on bare ground

    // HS closest to (latest − 24 h), within ±3 h.
    const target = latest.t - DAY_MS;
    let best: { dt: number; hs: number } | null = null;
    for (const r of rows) {
      if (!isNum(r.m.HS)) continue;
      const dt = Math.abs(r.t - target);
      if (dt > HS24_TOLERANCE_MS) continue;
      if (!best || dt < best.dt) best = { dt, hs: Math.max(0, r.m.HS) };
    }

    const latestOf = (key: 'TA_30MIN_MEAN' | 'VW_30MIN_MEAN' | 'VW_30MIN_MAX'): number | null => {
      for (let i = rows.length - 1; i >= 0; i--) {
        const v = rows[i].m[key];
        if (isNum(v)) return v;
      }
      return null;
    };
    const vw = latestOf('VW_30MIN_MEAN');
    const vwMax = latestOf('VW_30MIN_MAX');

    // Highest values in the 24 h up to the station's newest row.
    const from = rows[rows.length - 1].t - DAY_MS;
    const maxOf = (key: 'TA_30MIN_MEAN' | 'VW_30MIN_MAX' | 'TSS_30MIN_MEAN'): number | null => {
      let mx: number | null = null;
      for (const r of rows) {
        const v = r.m[key];
        if (r.t > from && isNum(v) && (mx == null || v > mx)) mx = v;
      }
      return mx;
    };
    // A snow surface is ≤ 0 °C (the IR sensor reads up to ≈ +1.4 on snow); on thin snow it reads the ground.
    const tss = hsNow < TSS_MIN_HS_CM ? null : maxOf('TSS_30MIN_MEAN');
    const gust = maxOf('VW_30MIN_MAX');

    const st: SnowStation = {
      code: s.code,
      label: typeof s.label === 'string' && s.label ? s.label : s.code,
      lat: round(s.lat, 5)!,
      lon: round(s.lon, 5)!,
      elevation: isNum(s.elevation) ? Math.round(s.elevation) : 0,
      hs: round(hsNow, 1),
      hs24: best ? round(hsNow - best.hs, 1) : null,
      ta: round(latestOf('TA_30MIN_MEAN'), 1),
      vw: vw == null ? null : round(vw * MS_TO_KMH, 1),
      vwMax: vwMax == null ? null : round(vwMax * MS_TO_KMH, 1),
      time: new Date(latest.t).toISOString(),
      tssMax: tss == null ? null : round(Math.min(0, tss), 1),
      taMax: round(maxOf('TA_30MIN_MEAN'), 1),
      gustMax: gust == null ? null : round(gust * MS_TO_KMH, 1),
    };
    if (typeof s.type === 'string' && s.type) st.type = s.type;
    if (dn) st.hn = dn.hn.get(s.code) ?? dn.dates.map(() => null);
    out.push(st);
  }
  out.sort((a, b) => a.code.localeCompare(b.code));
  const report: SnowReport = { fetchedAt: now.toISOString(), stations: out };
  if (dn) report.dailyDates = dn.dates;
  return report;
}

const stationsMemo = new Memo<ImisStation[]>({ ttlMs: 12 * 3600_000, staleOnErrorMs: 7 * 24 * 3600_000, maxEntries: 1 });
const dailyMemo = new Memo<ImisDailySnow[]>({ ttlMs: 30 * 60_000, staleOnErrorMs: 24 * 3600_000, maxEntries: 1 });
/**
 * The ≈3.3 MB measurements, memoized on their own for this long (with the time they were fetched, which becomes the
 * report's fetchedAt): while SLF's daily snow is down the report is rebuilt every PARTIAL_REPORT_TTL_MS to retry it,
 * and that retry must not download them again each time.
 */
export const MEASUREMENTS_TTL_MS = 10 * 60_000;
const measurementsMemo = new Memo<{ rows: ImisMeasurement[]; at: number }>({
  ttlMs: MEASUREMENTS_TTL_MS,
  maxEntries: 1,
});
const REPORT_STALE_ON_ERROR_MS = 6 * 3600_000;
/** Full reports, fresh for 10 min. No stale-on-error here: getSnowReport keeps the fallback (`last`) itself. */
const reportMemo = new Memo<SnowReport>({ ttlMs: 10 * 60_000, maxEntries: 1 });

/**
 * A report without SLF's daily snow (that fetch failed) is kept only this long, so the next request soon retries the
 * daily fetch; /api/snow caches it at the CDN for as short (CACHE_SHORT).
 */
export const PARTIAL_REPORT_TTL_MS = 60_000;
/**
 * After a failed load, the last report (`last`) is served for this long without trying again, so a broken or hanging
 * upstream isn't hit (and waited for) on every request.
 */
export const RETRY_AFTER_FAILURE_MS = 60_000;

/**
 * The newest report served, with or without daily snow, and when it was built. A report without daily snow is fresh
 * for PARTIAL_REPORT_TTL_MS only; any report is the fallback for REPORT_STALE_ON_ERROR_MS when loads fail. Only the
 * newest is kept, so a fresh report without daily snow never gives way to an older full one.
 */
let last: { report: SnowReport; storedAt: number } | null = null;
/** No new load before this (a load failed and `last` is served instead). */
let retryAt = 0;

export async function getSnowReport(): Promise<SnowReport> {
  const now = Date.now();
  if (last && !last.report.dailyDates && now - last.storedAt < PARTIAL_REPORT_TTL_MS) return last.report;
  if (last && now < retryAt && now - last.storedAt <= REPORT_STALE_ON_ERROR_MS) return last.report;
  try {
    const report = await loadReport();
    retryAt = 0;
    if (last?.report !== report) last = { report, storedAt: Date.now() };
    // Without daily snow: rebuilt (daily fetch retried) after PARTIAL_REPORT_TTL_MS, not served for the memo's 10 min.
    if (!report.dailyDates) reportMemo.clear();
    return report;
  } catch (err) {
    // The load failed: serve the newest report while it is recent enough, and don't try again for a minute.
    if (last && Date.now() - last.storedAt <= REPORT_STALE_ON_ERROR_MS) {
      retryAt = Date.now() + RETRY_AFTER_FAILURE_MS;
      return last.report;
    }
    throw err;
  }
}

function loadReport(): Promise<SnowReport> {
  return reportMemo.get('imis', async () => {
    const [stations, measurements, daily] = await Promise.all([
      stationsMemo.get('stations', async () => {
        const s = await fetchJson<ImisStation[]>(IMIS_STATIONS_URL, { timeoutMs: 10_000 });
        if (!Array.isArray(s) || s.length === 0) throw new Error('IMIS stations: empty response');
        return s;
      }),
      // ≈3.3 MB — too big for the Next.js fetch data cache (2 MB), so no-store (the default in fetchJson); memoized
      // in-process instead (MEASUREMENTS_TTL_MS).
      measurementsMemo.get('measurements', async () => {
        const m = await fetchJson<ImisMeasurement[]>(IMIS_MEASUREMENTS_URL, { timeoutMs: 20_000 });
        if (!Array.isArray(m) || m.length === 0) throw new Error('IMIS measurements: empty response');
        return { rows: m, at: Date.now() };
      }),
      // Optional: without it the report has no dailyDates / hn, but still loads.
      dailyMemo
        .get('daily', async () => {
          const d = await fetchJson<ImisDailySnow[]>(IMIS_DAILY_SNOW_URL, { timeoutMs: 10_000 });
          if (!Array.isArray(d) || d.length === 0) throw new Error('IMIS daily snow: empty response');
          return d;
        })
        .catch((err: unknown) => {
          console.warn('[snow] daily snow unavailable:', (err as Error)?.message ?? err);
          return null;
        }),
    ]);
    // fetchedAt: when the measurements were fetched (up to MEASUREMENTS_TTL_MS before this rebuild), not now.
    const report = buildSnowReport(stations, measurements.rows, new Date(measurements.at), daily);
    if (report.stations.length === 0) throw new Error('IMIS: no station reports a snow depth');
    return report;
  });
}
