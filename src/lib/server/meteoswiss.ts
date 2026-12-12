/**
 * MeteoSwiss open data (CC BY 4.0, "Source: MeteoSwiss") → the model layers of the snow map (server-only).
 *
 *   depth   newest KENDA-CH1 hourly analysis of H_SNOW (snow depth, m) on the ICON-CH1 grid (~1 km); ./snowmap-depth
 *           corrects it with SLF's stations
 *   next24  ICON-CH2-EPS control run: (SNOW_GSP + GRAU_GSP)(t0 + 24 h) − (…)(t0), kg/m² = mm of water ≈ cm of snow,
 *   next48  the same to t0 + 48 h; t0 = the first full hour at or after now, so the window is "from about now"
 *
 * Upstream (keyless): the STAC API of data.geo.admin.ch, POST /api/stac/v1/search, one item per field and step
 * (properties forecast:reference_datetime, forecast:horizon "P1DT03H00M00S", forecast:variable, forecast:perturbed);
 * each item has one GRIB2 asset with a pre-signed GET URL at rgw.cscs.ch. Everything is kept for only 24 h and the
 * steps of a run arrive out of order, so a run is used only when every file we need exists (else the previous run),
 * and a KENDA hour that fails falls back to the hour before. GRIB files are fetched with `no-store` (KENDA fields
 * are ~2.3 MB, over Next's 2 MB fetch-cache limit), a timeout and a size cap, and decoded by src/lib/grib2.ts.
 *
 * Every field must carry the uuidOfHGrid and number of points recorded in src/data/snowgrid/meta.json: otherwise
 * the build throws (GridMismatchError) rather than drawing numbers in the wrong places. A mismatch, an unexpected
 * parameter (FieldMismatchError) or a GRIB form we don't decode (Grib2UnsupportedError) is systematic: the build fails
 * at once instead of downloading older hours / runs that are encoded the same way (isSystematic).
 *
 * MeteoSwiss asks for no excessive or repeated downloading: decoded fields are memoized by STAC item id for longer
 * than they stay current (KENDA: an hour; ICON: a run), so a layer rebuild repeats only the cheap STAC search.
 * The layers are display only — nothing here feeds a verdict.
 */
import { Grib2Error, Grib2UnsupportedError, parseGrib2, type Grib2Field } from '@/lib/grib2';
import type { SnowMapGrid } from '@/lib/types';
import { UpstreamError } from './http';
import { Memo } from './memo';
import { MAX_VALUE, NO_CELL, NO_DATA, NO_VALUE, loadSnowGrid, type SnowGrid, type SnowGridModel } from './snowgrid';

export const STAC_SEARCH_URL = 'https://data.geo.admin.ch/api/stac/v1/search';
export const KENDA_CH1_COLLECTION = 'ch.meteoschweiz.ogd-analysis-kenda-ch1';
export const ICON_CH2_COLLECTION = 'ch.meteoschweiz.ogd-forecasting-icon-ch2';

const SEARCH_TIMEOUT_MS = 10_000;
const GRIB_TIMEOUT_MS = 20_000;
/**
 * Time budget of one layer build, fallbacks included (the route's maxDuration is 60 s): every request gets at most
 * what is left of it, and no further hour / run is tried once less than MIN_TRY_MS is left.
 */
export const BUILD_BUDGET_MS = 45_000;
const MIN_TRY_MS = 3_000;
/** Largest GRIB file we accept: a KENDA-CH1 / ICON-CH1 field is ~2.3 MB, an ICON-CH2 field ~0.6 MB. */
export const GRIB_MAX_BYTES = 8 * 1024 * 1024;
/** KENDA hours tried, newest first. */
const KENDA_TRIES = 3;
/** ICON-CH2 runs tried, newest first. */
const ICON_RUN_TRIES = 3;
/** ICON-CH2 forecast length (h). */
const ICON_CH2_MAX_STEP = 120;
const HOUR_MS = 3600_000;

type Variable = 'H_SNOW' | 'SNOW_GSP' | 'GRAU_GSP';

/**
 * GRIB2 parameter each variable must carry (discipline 0 meteorological, category 1 moisture), as MeteoSwiss
 * encodes them: 11 snow depth (m), 56 snowfall water equivalent, 75 graupel; the last two accumulated from the run
 * start (product template 4.11), kg/m².
 */
const PARAMS: Record<Variable, { discipline: number; category: number; number: number }> = {
  H_SNOW: { discipline: 0, category: 1, number: 11 },
  SNOW_GSP: { discipline: 0, category: 1, number: 56 },
  GRAU_GSP: { discipline: 0, category: 1, number: 75 },
};

/** A field whose grid is not the one our lookup was built for (uuidOfHGrid or number of points differ). */
export class GridMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GridMismatchError';
  }
}

/** A field with another parameter than the variable we asked for (systematic, like GridMismatchError). */
export class FieldMismatchError extends Grib2Error {
  constructor(message: string) {
    super(message);
    this.name = 'FieldMismatchError';
  }
}

/**
 * An error that older hours / runs would repeat (they are on the same grid and encoded the same way): the build stops
 * instead of downloading them too. A failed or truncated download, or a file whose reference time is not its item's,
 * is not systematic: the next older file is tried.
 */
export function isSystematic(err: unknown): boolean {
  return err instanceof GridMismatchError || err instanceof FieldMismatchError || err instanceof Grib2UnsupportedError;
}

export interface StacItem {
  id: string;
  properties: {
    datetime?: string | null;
    created?: string;
    'forecast:reference_datetime'?: string;
    'forecast:horizon'?: string;
    'forecast:variable'?: string;
    'forecast:perturbed'?: boolean;
    [key: string]: unknown;
  };
  assets: Record<string, { href: string; type?: string; [key: string]: unknown }>;
}

// ─────────────────────────── small pure helpers (exported for tests) ───────────────────────────

/** Whole hours → the STAC horizon format MeteoSwiss uses: 27 → "P1DT03H00M00S". */
export function isoHorizon(hours: number): string {
  if (!Number.isInteger(hours) || hours < 0) throw new Error(`bad horizon ${hours}`);
  const d = Math.floor(hours / 24);
  const h = hours % 24;
  return `P${d}DT${String(h).padStart(2, '0')}H00M00S`;
}

/** STAC horizon ("P1DT03H00M00S", "PT24H", "P0D") → hours; null if not a whole number of hours. */
export function parseHorizon(s: unknown): number | null {
  if (typeof s !== 'string') return null;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(s.trim());
  if (!m || s.trim() === 'P' || s.trim().endsWith('T')) return null;
  const sec = Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3] ?? 0) * 60 + Number(m[4] ?? 0);
  return sec % 3600 === 0 ? sec / 3600 : null;
}

/** ISO without milliseconds, as in the MeteoSwiss docs: "2026-12-12T06:00:00Z". */
const stacTime = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');

/** The first full hour at or after `ms`. */
export const ceilHour = (ms: number) => Math.ceil(ms / HOUR_MS) * HOUR_MS;

/** depth: metres → value byte (cm / 2, rounded, 0…MAX_VALUE = 506 cm or more). */
export const encodeDepth = (m: number) => Math.min(MAX_VALUE, Math.max(0, Math.round((m * 100) / 2)));
/** new snow: mm of water (≈ cm of snow) → value byte (cm, rounded, 0…MAX_VALUE = 253 cm or more). */
export const encodeNewSnow = (mm: number) => Math.min(MAX_VALUE, Math.round(Math.max(0, mm)));

/**
 * Regrid a model field onto the snow grid: each pixel takes the value of its nearest model cell (the lookup built
 * offline), encoded by `encode`; NO_DATA outside the mask; NO_VALUE inside it where there is no cell or the value is
 * not finite (grey on the map: never shown as "under 1 cm").
 */
export function regridModelField(
  grid: SnowGrid,
  model: SnowGridModel,
  values: Float32Array,
  encode: (v: number) => number,
): Uint8Array {
  const { w, h } = grid.meta;
  const n = w * h;
  const lookup = grid.lookup[model];
  const out = new Uint8Array(n).fill(NO_DATA);
  for (let i = 0; i < n; i++) {
    if (grid.region[i] === NO_DATA) continue;
    out[i] = NO_VALUE;
    const cell = lookup[i];
    if (cell === NO_CELL) continue;
    if (cell >= values.length) throw new GridMismatchError(`snowgrid ${model} lookup points past the field (${cell})`);
    const v = values[cell];
    if (!Number.isFinite(v)) continue;
    out[i] = Math.min(MAX_VALUE, encode(v));
  }
  return out;
}

/** Throw unless the field is `variable` on the grid recorded for `model` in the snow grid. */
export function checkField(field: Grib2Field, variable: Variable, model: SnowGridModel, grid: SnowGrid): void {
  const want = grid.meta.models?.[model];
  if (!want || field.uuid !== String(want.uuid).toLowerCase() || field.points !== want.cells) {
    throw new GridMismatchError(
      `${variable}: grid ${field.uuid} with ${field.points} points, but the snow grid's ${model} lookup was built for ` +
        `${want ? `${want.uuid} with ${want.cells}` : 'nothing'} — rebuild src/data/snowgrid`,
    );
  }
  const p = PARAMS[variable];
  if (field.discipline !== p.discipline || field.category !== p.category || field.number !== p.number) {
    throw new FieldMismatchError(
      `${variable}: parameter ${field.discipline}/${field.category}/${field.number}, expected ${p.discipline}/${p.category}/${p.number}`,
    );
  }
}

// ─────────────────────────── upstream ───────────────────────────

/** POST a STAC search; returns its features. Throws UpstreamError. */
export async function stacSearch(body: Record<string, unknown>, timeoutMs = SEARCH_TIMEOUT_MS): Promise<StacItem[]> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    let res: Response;
    try {
      res = await fetch(STAC_SEARCH_URL, {
        method: 'POST',
        cache: 'no-store',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (err) {
      if (ctrl.signal.aborted) throw new UpstreamError(`STAC search timed out after ${timeoutMs} ms`);
      throw new UpstreamError(`STAC search unreachable: ${(err as Error)?.message ?? err}`);
    }
    if (!res.ok) {
      await res.text().catch(() => undefined);
      throw new UpstreamError(`STAC search returned HTTP ${res.status}`, res.status);
    }
    let json: unknown;
    try {
      json = await res.json();
    } catch {
      throw new UpstreamError(ctrl.signal.aborted ? 'STAC search timed out' : 'STAC search returned invalid JSON');
    }
    const features = (json as { features?: unknown })?.features;
    if (!Array.isArray(features)) throw new UpstreamError('STAC search returned no feature list');
    return features.filter(
      (f): f is StacItem =>
        !!f && typeof f === 'object' && typeof (f as StacItem).id === 'string' && !!(f as StacItem).properties && !!(f as StacItem).assets,
    );
  } finally {
    clearTimeout(timer);
  }
}

/** The GRIB2 asset URL of an item (https, MeteoSwiss' bucket at CSCS or admin.ch only). */
export function gribHref(item: StacItem): string {
  for (const [key, a] of Object.entries(item.assets ?? {})) {
    if (!a || typeof a.href !== 'string') continue;
    if (!/\.grib2$/i.test(key) && a.type !== 'application/grib') continue;
    let url: URL;
    try {
      url = new URL(a.href);
    } catch {
      continue;
    }
    const host = url.hostname.toLowerCase();
    if (url.protocol === 'https:' && (host === 'rgw.cscs.ch' || host.endsWith('.cscs.ch') || host.endsWith('.admin.ch'))) {
      return url.href;
    }
  }
  throw new UpstreamError(`STAC item ${item.id} has no usable GRIB2 asset`);
}

/** GET a GRIB file: no-store, hard timeout over the whole body, at most `maxBytes`. Throws UpstreamError. */
export async function fetchGrib(url: string, maxBytes = GRIB_MAX_BYTES, timeoutMs = GRIB_TIMEOUT_MS): Promise<Uint8Array> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const name = url.split('?')[0].split('/').pop() || 'GRIB file';
  try {
    let res: Response;
    try {
      res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
    } catch (err) {
      if (ctrl.signal.aborted) throw new UpstreamError(`${name} timed out after ${timeoutMs} ms`);
      throw new UpstreamError(`${name} unreachable: ${(err as Error)?.message ?? err}`);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new UpstreamError(`${name} returned HTTP ${res.status}`, res.status);
    }
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      throw new UpstreamError(`${name} is ${declared} bytes, over the ${maxBytes}-byte cap`);
    }
    if (!res.body) throw new UpstreamError(`${name} has no body`);
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          reader.cancel().catch(() => undefined);
          throw new UpstreamError(`${name} is over the ${maxBytes}-byte cap`);
        }
        chunks.push(value);
      }
    } catch (err) {
      if (err instanceof UpstreamError) throw err;
      if (ctrl.signal.aborted) throw new UpstreamError(`${name} timed out after ${timeoutMs} ms`);
      throw new UpstreamError(`${name} download failed: ${(err as Error)?.message ?? err}`);
    }
    const out = new Uint8Array(total);
    let off = 0;
    for (const c of chunks) {
      out.set(c, off);
      off += c.byteLength;
    }
    return out;
  } finally {
    clearTimeout(timer);
  }
}

/** Reference time (ms) of an item, or NaN. */
const refMs = (item: StacItem) => Date.parse(String(item.properties['forecast:reference_datetime'] ?? ''));

/** Milliseconds left until `deadline`, at most `cap`. */
const left = (deadline: number, cap: number) => Math.max(1, Math.min(cap, deadline - Date.now()));

// Decoded ICON fields, so next24 and next48 (same t0, same run) share the t0 files and the layer rebuilds within a
// run (t0 moves hourly, a run lasts 6 h) download nothing twice. Keyed by item id and the grid it was checked against.
// 8 × 284k floats ≈ 9 MB at most.
const fieldMemo = new Memo<Float32Array>({ ttlMs: 75 * 60_000, maxEntries: 8 });
// The newest KENDA-CH1 depth field (1.15 M floats ≈ 4.6 MB): a new analysis comes once an hour, while the depth layer
// is rebuilt every 15 min; rebuilds of the same hour reuse it (only the STAC search repeats).
const kendaMemo = new Memo<Float32Array>({ ttlMs: 75 * 60_000, maxEntries: 1 });

/** Forget decoded fields (tests). */
export function clearModelFieldCache(): void {
  fieldMemo.clear();
  kendaMemo.clear();
}

/** Download, decode and check one field; the section 1 reference time must be the item's. */
async function loadField(
  item: StacItem,
  variable: Variable,
  model: SnowGridModel,
  grid: SnowGrid,
  deadline: number,
): Promise<Float32Array> {
  const href = gribHref(item);
  const bytes = await fetchGrib(href, GRIB_MAX_BYTES, left(deadline, GRIB_TIMEOUT_MS));
  const field = parseGrib2(bytes);
  checkField(field, variable, model, grid);
  if (Date.parse(field.refTime) !== refMs(item)) {
    throw new Grib2Error(`${item.id}: reference time ${field.refTime} is not the item's ${item.properties['forecast:reference_datetime']}`);
  }
  return field.values;
}

function loadFieldMemo(
  item: StacItem,
  variable: Variable,
  model: SnowGridModel,
  grid: SnowGrid,
  deadline: number,
  memo: Memo<Float32Array> = fieldMemo,
): Promise<Float32Array> {
  const want = grid.meta.models?.[model];
  return memo.get(`${item.id}|${variable}|${want?.uuid}|${want?.cells}`, () => loadField(item, variable, model, grid, deadline));
}

// ─────────────────────────── KENDA-CH1: snow depth now ───────────────────────────

export interface ModelDepth {
  time: string; // analysis time, ISO
  values: Float32Array; // H_SNOW per ICON-CH1 cell, metres
}

/** The newest KENDA-CH1 H_SNOW analysis that downloads and decodes (up to KENDA_TRIES hours back). */
export async function fetchKendaSnowDepth(opts: { now?: Date; grid?: SnowGrid } = {}): Promise<ModelDepth> {
  const now = (opts.now ?? new Date()).getTime();
  const grid = opts.grid ?? loadSnowGrid();
  const deadline = Date.now() + BUILD_BUDGET_MS;
  const items = await stacSearch(
    {
      collections: [KENDA_CH1_COLLECTION],
      'forecast:variable': 'H_SNOW',
      'forecast:perturbed': false,
      sortby: [{ field: 'properties.datetime', direction: 'desc' }],
      limit: KENDA_TRIES + 1,
    },
    left(deadline, SEARCH_TIMEOUT_MS),
  );
  const candidates = items
    .filter((it) => it.properties['forecast:variable'] === 'H_SNOW' && it.properties['forecast:perturbed'] !== true)
    .filter((it) => parseHorizon(it.properties['forecast:horizon']) === 0)
    .filter((it) => Number.isFinite(refMs(it)) && refMs(it) <= now + HOUR_MS)
    .sort((a, b) => refMs(b) - refMs(a))
    .slice(0, KENDA_TRIES);
  let lastErr: unknown = null;
  for (const item of candidates) {
    if (lastErr && deadline - Date.now() < MIN_TRY_MS) break;
    try {
      const values = await loadFieldMemo(item, 'H_SNOW', 'icon-ch1', grid, deadline, kendaMemo);
      return { time: new Date(refMs(item)).toISOString(), values };
    } catch (err) {
      if (isSystematic(err)) throw err; // older hours have the same grid and encoding
      lastErr = err;
      console.warn('[snowmap] KENDA-CH1', item.id, (err as Error)?.message ?? err);
    }
  }
  if (lastErr) throw lastErr;
  throw new UpstreamError('No KENDA-CH1 snow depth analysis available');
}

// ─────────────────────────── ICON-CH2: new snow in the next 24 / 48 h ───────────────────────────

export interface ModelNewSnow {
  run: string; // run init, ISO
  from: string; // t0, ISO
  to: string; // t0 + hours, ISO
  values: Float32Array; // mm of water per ICON-CH2 cell (≥ 0 not enforced here)
}

/** Published ICON-CH2 control runs, newest first (those whose step 0 exists). */
async function listIconRuns(now: number, deadline: number): Promise<number[]> {
  const items = await stacSearch(
    {
      collections: [ICON_CH2_COLLECTION],
      'forecast:variable': 'SNOW_GSP',
      'forecast:perturbed': false,
      'forecast:horizon': isoHorizon(0),
      sortby: [{ field: 'properties.datetime', direction: 'desc' }],
      limit: ICON_RUN_TRIES + 1,
    },
    left(deadline, SEARCH_TIMEOUT_MS),
  );
  const runs = new Set<number>();
  for (const it of items) {
    const t = refMs(it);
    if (Number.isFinite(t) && t <= now) runs.add(t);
  }
  return [...runs].sort((a, b) => b - a);
}

/** The control-run item of `variable` at `step` h of `run`, or null if it is not (yet) published. */
async function findIconItem(run: number, variable: Variable, step: number, deadline: number): Promise<StacItem | null> {
  const items = await stacSearch(
    {
      collections: [ICON_CH2_COLLECTION],
      'forecast:reference_datetime': stacTime(run),
      'forecast:variable': variable,
      'forecast:perturbed': false,
      'forecast:horizon': isoHorizon(step),
      limit: 2,
    },
    left(deadline, SEARCH_TIMEOUT_MS),
  );
  return (
    items.find(
      (it) =>
        refMs(it) === run &&
        it.properties['forecast:variable'] === variable &&
        it.properties['forecast:perturbed'] === false &&
        parseHorizon(it.properties['forecast:horizon']) === step,
    ) ?? null
  );
}

/**
 * Solid precipitation (SNOW_GSP + GRAU_GSP, mm of water) from t0 = the first full hour at or after now to t0 + hours,
 * from the newest ICON-CH2 control run that has both variables at both steps (else the run before, up to
 * ICON_RUN_TRIES runs).
 */
export async function fetchIconNewSnow(hours: number, opts: { now?: Date; grid?: SnowGrid } = {}): Promise<ModelNewSnow> {
  const now = (opts.now ?? new Date()).getTime();
  const grid = opts.grid ?? loadSnowGrid();
  const t0 = ceilHour(now);
  const deadline = Date.now() + BUILD_BUDGET_MS;
  const runs = (await listIconRuns(now, deadline)).slice(0, ICON_RUN_TRIES);
  let lastErr: unknown = null;
  for (const run of runs) {
    if (lastErr && deadline - Date.now() < MIN_TRY_MS) break;
    const s0 = Math.round((t0 - run) / HOUR_MS);
    const s1 = s0 + hours;
    if (s0 < 0 || s1 > ICON_CH2_MAX_STEP) continue;
    const wanted: [Variable, number][] = [
      ['SNOW_GSP', s0],
      ['GRAU_GSP', s0],
      ['SNOW_GSP', s1],
      ['GRAU_GSP', s1],
    ];
    let items: (StacItem | null)[];
    try {
      items = await Promise.all(wanted.map(([v, s]) => findIconItem(run, v, s, deadline)));
    } catch (err) {
      lastErr = err;
      continue;
    }
    if (items.some((it) => !it)) {
      lastErr = new UpstreamError(`ICON-CH2 run ${stacTime(run)} is incomplete (steps ${s0} and ${s1} needed)`);
      continue;
    }
    try {
      const [snow0, grau0, snow1, grau1] = await Promise.all(
        items.map((it, i) => loadFieldMemo(it as StacItem, wanted[i][0], 'icon-ch2', grid, deadline)),
      );
      const values = new Float32Array(snow1.length);
      for (let i = 0; i < values.length; i++) values[i] = snow1[i] + grau1[i] - (snow0[i] + grau0[i]);
      return {
        run: new Date(run).toISOString(),
        from: new Date(t0).toISOString(),
        to: new Date(t0 + hours * HOUR_MS).toISOString(),
        values,
      };
    } catch (err) {
      if (isSystematic(err)) throw err; // older runs have the same grid and encoding
      lastErr = err;
      console.warn('[snowmap] ICON-CH2', stacTime(run), (err as Error)?.message ?? err);
    }
  }
  if (lastErr) throw lastErr;
  throw new UpstreamError('No ICON-CH2 forecast run available');
}

// ─────────────────────────── layers ───────────────────────────

const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');

/**
 * depth, the model alone: modelled snow depth now (KENDA-CH1, ~1 km), 2 cm steps. ./snowmap-depth corrects it with
 * SLF's stations (this is what is served, `stations: 0`, when they don't load).
 */
export async function buildModelDepthLayer(opts: { now?: Date; grid?: SnowGrid } = {}): Promise<SnowMapGrid> {
  const grid = opts.grid ?? loadSnowGrid();
  const depth = await fetchKendaSnowDepth({ ...opts, grid });
  const { w, h, bbox } = grid.meta;
  return {
    layer: 'depth',
    w,
    h,
    bbox: [bbox[0], bbox[1], bbox[2], bbox[3]],
    values: toBase64(regridModelField(grid, 'icon-ch1', depth.values, encodeDepth)),
    unitCm: 2,
    noValue: NO_VALUE,
    from: depth.time,
    to: depth.time,
    source: 'meteoswiss-kenda-ch1',
    run: depth.time,
    fetchedAt: new Date().toISOString(),
  };
}

/** next24 / next48: forecast new snow from about now (ICON-CH2, ~2 km), 1 cm steps (1 mm of water ≈ 1 cm). */
export async function buildForecastLayer(
  layer: 'next24' | 'next48',
  opts: { now?: Date; grid?: SnowGrid } = {},
): Promise<SnowMapGrid> {
  const grid = opts.grid ?? loadSnowGrid();
  const fc = await fetchIconNewSnow(layer === 'next24' ? 24 : 48, { ...opts, grid });
  const { w, h, bbox } = grid.meta;
  return {
    layer,
    w,
    h,
    bbox: [bbox[0], bbox[1], bbox[2], bbox[3]],
    values: toBase64(regridModelField(grid, 'icon-ch2', fc.values, encodeNewSnow)),
    unitCm: 1,
    noValue: NO_VALUE,
    from: fc.from,
    to: fc.to,
    source: 'meteoswiss-icon-ch2',
    run: fc.run,
    fetchedAt: new Date().toISOString(),
  };
}
