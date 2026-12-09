/**
 * SLF IMIS stations + last-24 h measurements → SnowReport (src/lib/types.ts).
 *
 * Upstream (keyless, CORS-free from the server):
 *   https://measurement-api.slf.ch/public/api/imis/stations      ~207 stations, ~31 KB
 *   https://measurement-api.slf.ch/public/api/imis/measurements  last 24 h of 30-min values, all stations, ~3.3 MB
 * Wind (VW_30MIN_MEAN / VW_30MIN_MAX) is reported in m/s (median ≈ 2 m/s, max ≈ 30 m/s) → converted to km/h.
 */
import type { SnowReport, SnowStation } from '@/lib/types';
import { fetchJson, round } from './http';
import { Memo } from './memo';

export const IMIS_STATIONS_URL = 'https://measurement-api.slf.ch/public/api/imis/stations';
export const IMIS_MEASUREMENTS_URL = 'https://measurement-api.slf.ch/public/api/imis/measurements';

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
  [key: string]: unknown;
}

const MS_TO_KMH = 3.6;
const DAY_MS = 24 * 3600_000;
const HS24_TOLERANCE_MS = 3 * 3600_000;

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Build the compact report. Only stations that report a snow depth (HS) are included. */
export function buildSnowReport(stations: ImisStation[], measurements: ImisMeasurement[], now = new Date()): SnowReport {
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

    out.push({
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
    });
  }
  out.sort((a, b) => a.code.localeCompare(b.code));
  return { fetchedAt: now.toISOString(), stations: out };
}

const stationsMemo = new Memo<ImisStation[]>({ ttlMs: 12 * 3600_000, staleOnErrorMs: 7 * 24 * 3600_000, maxEntries: 1 });
const reportMemo = new Memo<SnowReport>({ ttlMs: 10 * 60_000, staleOnErrorMs: 6 * 3600_000, maxEntries: 1 });

export async function getSnowReport(): Promise<SnowReport> {
  return reportMemo.get('imis', async () => {
    const [stations, measurements] = await Promise.all([
      stationsMemo.get('stations', async () => {
        const s = await fetchJson<ImisStation[]>(IMIS_STATIONS_URL, { timeoutMs: 10_000 });
        if (!Array.isArray(s) || s.length === 0) throw new Error('IMIS stations: empty response');
        return s;
      }),
      // ≈3.3 MB — too big for the Next.js fetch data cache (2 MB), so no-store (the default in fetchJson).
      fetchJson<ImisMeasurement[]>(IMIS_MEASUREMENTS_URL, { timeoutMs: 20_000 }),
    ]);
    if (!Array.isArray(measurements) || measurements.length === 0) throw new Error('IMIS measurements: empty response');
    const report = buildSnowReport(stations, measurements);
    if (report.stations.length === 0) throw new Error('IMIS: no station reports a snow depth');
    return report;
  });
}
