/**
 * The depth layer of the snow map (server-only): MeteoSwiss' KENDA-CH1 analysis (./meteoswiss) corrected by SLF's
 * flat-field stations (./snow, ./depth-blend). Display only: nothing here feeds a verdict.
 *
 * The stations load in parallel with the model and are waited for at most STATION_WAIT_MS from the start of the
 * build (the model's own budget is 45 s; ./snow keeps the last good report for up to 6 h, and a station whose reading
 * is over 6 h old is left out). Without usable stations the layer is the model alone, marked `stations: 0` and source
 * 'meteoswiss-kenda-ch1' (the map says "Model only"; ./snowmap memoizes and caches it briefly). If the model fails
 * the build fails as before (./snowmap serves the last good layer for up to 6 h): the stations alone would leave the
 * lowlands and valleys, where there are none, badly wrong.
 */
import type { SnowMapGrid, SnowReport } from '@/lib/types';
import { blendDepthGrid, depthStations } from './depth-blend';
import { buildModelDepthLayer } from './meteoswiss';
import { getSnowReport } from './snow';
import { MAX_VALUE, NO_ELEV, loadSnowGrid, type SnowGrid } from './snowgrid';

/** The longest the build waits for the stations, from its start (they load in parallel with the model). */
export const STATION_WAIT_MS = 25_000;

export interface DepthLayerOptions {
  now?: Date;
  grid?: SnowGrid;
  /** The SLF station report (default getSnowReport, memoized 10 min with a 6 h fallback). */
  loadStations?: () => Promise<Pick<SnowReport, 'stations'>>;
  stationWaitMs?: number;
}

/** Resolves with the report, or null if it fails or is not there within `ms` (never rejects). */
function settleWithin<T>(p: Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), Math.max(0, ms));
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        console.warn('[snowmap] SLF stations', (err as Error)?.message ?? err);
        resolve(null);
      },
    );
  });
}

/** depth: the model corrected by SLF's stations (2 cm steps); the model alone (`stations: 0`) if they don't load. */
export async function buildDepthLayer(opts: DepthLayerOptions = {}): Promise<SnowMapGrid> {
  const grid = opts.grid ?? loadSnowGrid();
  const load = opts.loadStations ?? getSnowReport;
  let stationsP: Promise<Pick<SnowReport, 'stations'>>;
  try {
    stationsP = load();
  } catch (err) {
    stationsP = Promise.reject(err);
  }
  const report = settleWithin(stationsP, opts.stationWaitMs ?? STATION_WAIT_MS); // the clock runs from the start
  const model = await buildModelDepthLayer({ now: opts.now, grid });
  const got = await report;
  const now = (opts.now ?? new Date()).getTime();
  const stations = depthStations(got, now);
  if (stations.length === 0) {
    if (!got) console.warn('[snowmap] depth: SLF stations did not load, serving the model alone');
    else console.warn('[snowmap] depth: no recent SLF flat-field readings, serving the model alone');
    return { ...model, stations: 0 };
  }

  const bytes = Buffer.from(model.values, 'base64');
  const noValue = model.noValue ?? 254;
  const unit = model.unitCm; // 2 cm
  const cm = new Float32Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) cm[i] = bytes[i] <= MAX_VALUE ? bytes[i] * unit : NaN;
  const { cm: blended, used } = blendDepthGrid({ meta: grid.meta, elev: grid.elev, noElev: NO_ELEV }, cm, stations);
  if (used === 0) return { ...model, stations: 0 };
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    const v = blended[i];
    // Reserved bytes (outside Switzerland, no model value) and pixels without a height keep the model's byte.
    out[i] = b > MAX_VALUE || b === noValue || !Number.isFinite(v) ? b : Math.min(MAX_VALUE, Math.max(0, Math.round(v / unit)));
  }
  return {
    ...model,
    values: Buffer.from(out.buffer, out.byteOffset, out.byteLength).toString('base64'),
    source: 'slf-imis+meteoswiss-kenda-ch1',
    stations: used,
    fetchedAt: new Date().toISOString(),
  };
}
