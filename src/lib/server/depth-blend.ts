/**
 * Snow depth map: the MeteoSwiss model (KENDA-CH1 H_SNOW) corrected by SLF's measured flat-field stations (pure,
 * server-only; used by ./snowmap-depth). Display only: nothing here feeds a verdict.
 *
 * Why: the model alone matches the IMIS flat-field stations poorly (12 Dec 2026, ~127 stations: correlation ≈ 0.2,
 * median ≈ +24 cm, ~90 cm where under 30 cm was measured), but it is right where there are no IMIS stations — the
 * lowlands and valley floors below ~1300 m (checked against MeteoSwiss' own snow stations). So each point blends two
 * estimates:
 *
 *   S  stations: a local linear regression of measured HS on height over the k nearest stations (Gaussian distance
 *      weights, tapered so a station enters or leaves the set at weight 0), slope clamped to slopeMin…slopeMax,
 *      evaluated at the point's height, at most upM above / downM below the stations used — their height range taken
 *      with each station's offset from the mean height scaled by its weight, so a station entering at weight 0 doesn't
 *      move it: the field has no seams where the nearest stations change,
 *      plus beta × the model's own deviation from the same regression of its values at those stations (so part of
 *      the model's local detail survives); ≥ 0.
 *   M  the model's value at the point.
 *
 *   estimate = α·S + (1 − α)·M,   α = A / (A + alphaPrior),   A = Σ exp(−(d / alphaKm)² − ((z_station − z) / alphaDzM)²)
 *
 * so the stations decide near them in distance AND height, and the model is kept far from them: in the lowlands
 * (every IMIS station is above ~1250 m), on summits above them and in regions without stations. The parameters
 * (DEPTH_BLEND) were picked by leave-one-station-out and leave-out-everything-within-10-km cross-validation on three
 * snapshots (11–12 Dec 2026) and checked against MeteoSwiss' automatic and manual snow stations; ARCHITECTURE.md
 * ("Snow map") has the numbers.
 */
import type { SnowReport } from '@/lib/types';

/** The blend's parameters (see the file comment). */
export interface BlendParams {
  /** Stations per point (the nearest K; the (K+1)-th sets the taper). At most MAX_K. */
  k: number;
  /** Gaussian distance scale of the station regression (km). */
  stationKm: number;
  /** HS-vs-height slope range (cm per m). */
  slopeMin: number;
  slopeMax: number;
  /** Extrapolation limits of the station regression above / below the stations used (m; their weighted height range). */
  upM: number;
  downM: number;
  /** Share of the model's local deviation added to the station estimate. */
  beta: number;
  /** Station weight α: distance scale (km, Gaussian), height scale (m, Gaussian) and prior. */
  alphaKm: number;
  alphaDzM: number;
  alphaPrior: number;
}

/**
 * The parameters in use: 10 stations at a 20 km scale; snow never thinner with height and at most +20 cm per 100 m;
 * up to 200 m above / 600 m below the stations; half of the model's local detail; a station counts within ~40 km and
 * ~200 m of height (at 80 km or 400 m it is down to ~2 %).
 */
export const DEPTH_BLEND: Readonly<BlendParams> = Object.freeze({
  k: 10,
  stationKm: 20,
  slopeMin: 0,
  slopeMax: 0.2,
  upM: 200,
  downM: 600,
  beta: 0.5,
  alphaKm: 40,
  alphaDzM: 200,
  alphaPrior: 0.3,
});
const MAX_K = 32;
/** A station's reading is used only if it is at most this old (and not from the future). */
export const STATION_MAX_AGE_MS = 6 * 3600_000;
const FUTURE_SLACK_MS = 3600_000;
/** Plausible measured HS (cm): above this a reading is treated as a sensor fault. */
const HS_MAX_CM = 800;

/** km per degree of latitude; longitude is scaled by cos(46.8°) (mid-Switzerland: < 2 % off at the borders). */
const KM_PER_DEG = 111.195;
const COS_LAT0 = Math.cos((46.8 * Math.PI) / 180);

/** A measured snow depth used by the map: an SLF IMIS flat-field station. */
export interface DepthStation {
  code: string;
  lat: number;
  lon: number;
  /** Station height (m). */
  z: number;
  /** Measured snow depth (cm, ≥ 0). */
  hs: number;
}

/** A station ready for the blend: its model value and planar position (km). */
export interface BlendStation extends DepthStation {
  /** The model's depth (cm) at the station's map pixel. */
  model: number;
  x: number;
  y: number;
}

/** A point to estimate: position, height (m) and the model's depth there (cm). */
export interface DepthPoint {
  lat: number;
  lon: number;
  z: number;
  model: number;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const px = (lon: number) => lon * KM_PER_DEG * COS_LAT0;
const py = (lat: number) => lat * KM_PER_DEG;

/**
 * The report's stations the map may use: flat-field ('SNOW_FLAT') only — slope stations are not representative —
 * with a position, a height, a plausible HS and a reading at most STATION_MAX_AGE_MS old at `now`.
 */
export function depthStations(report: Pick<SnowReport, 'stations'> | null | undefined, now: number): DepthStation[] {
  const out: DepthStation[] = [];
  for (const s of report?.stations ?? []) {
    if (!s || s.type !== 'SNOW_FLAT') continue;
    if (!isNum(s.lat) || !isNum(s.lon) || !isNum(s.elevation) || s.elevation <= 0) continue;
    if (!isNum(s.hs) || s.hs < 0 || s.hs > HS_MAX_CM) continue;
    const t = typeof s.time === 'string' ? Date.parse(s.time) : NaN;
    if (!Number.isFinite(t) || now - t > STATION_MAX_AGE_MS || t - now > FUTURE_SLACK_MS) continue;
    out.push({ code: s.code, lat: s.lat, lon: s.lon, z: s.elevation, hs: s.hs });
  }
  return out;
}

/**
 * Stations → blend stations: each gets the model's value at its position from `modelAt` (null = none: the station is
 * left out).
 */
export function prepareStations(stations: DepthStation[], modelAt: (lat: number, lon: number) => number | null): BlendStation[] {
  const out: BlendStation[] = [];
  for (const s of stations) {
    const model = modelAt(s.lat, s.lon);
    if (model == null || !Number.isFinite(model)) continue;
    out.push({ ...s, model: Math.max(0, model), x: px(s.lon), y: py(s.lat) });
  }
  return out;
}

/** Scratch buffers for the K + 1 nearest stations (estimateDepth is synchronous, so sharing them is safe). */
const nearIdx = new Int32Array(MAX_K + 1);
const nearD = new Float64Array(MAX_K + 1);
const nearW = new Float64Array(MAX_K);

/** The model-and-stations depth (cm, ≥ 0) at one point. Without stations: the model's value. */
export function estimateDepth(stations: readonly BlendStation[], p: DepthPoint, o: Readonly<BlendParams> = DEPTH_BLEND): number {
  const K_NEAREST = Math.max(1, Math.min(MAX_K, Math.round(o.k)));
  const gauss = (d: number) => Math.exp(-((d / o.stationKm) ** 2));
  const m = Math.max(0, p.model);
  const n = stations.length;
  if (n === 0) return m;
  const x = px(p.lon);
  const y = py(p.lat);

  // α from every station; the K + 1 nearest by insertion.
  let A = 0;
  let found = 0;
  const keep = Math.min(n, K_NEAREST + 1);
  for (let i = 0; i < n; i++) {
    const s = stations[i];
    const d = Math.hypot(s.x - x, s.y - y);
    const dd = d / o.alphaKm;
    const dz = (s.z - p.z) / o.alphaDzM;
    A += Math.exp(-dd * dd - dz * dz);
    if (found < keep || d < nearD[found - 1]) {
      let j = found < keep ? found++ : found - 1;
      while (j > 0 && nearD[j - 1] > d) {
        nearD[j] = nearD[j - 1];
        nearIdx[j] = nearIdx[j - 1];
        j--;
      }
      nearD[j] = d;
      nearIdx[j] = i;
    }
  }
  const alpha = A / (A + o.alphaPrior);
  if (alpha < 1e-6) return m;

  // Weights of the K nearest, tapered by the (K+1)-th so a station enters / leaves at weight 0.
  const k = Math.min(found, K_NEAREST);
  const cut = found > K_NEAREST ? gauss(nearD[K_NEAREST]) : 0;
  let sw = 0;
  let sz = 0;
  let sh = 0;
  let sm = 0;
  let wmax = 0;
  const w = nearW;
  for (let j = 0; j < k; j++) w[j] = Math.max(0, gauss(nearD[j]) - cut);
  let total = 0;
  for (let j = 0; j < k; j++) total += w[j];
  if (!(total > 0)) for (let j = 0; j < k; j++) w[j] = 1; // all at the same distance as the (K+1)-th, or underflow
  for (let j = 0; j < k; j++) {
    if (w[j] <= 0) continue;
    const s = stations[nearIdx[j]];
    sw += w[j];
    sz += w[j] * s.z;
    sh += w[j] * s.hs;
    sm += w[j] * s.model;
    if (w[j] > wmax) wmax = w[j];
  }
  const mz = sz / sw;
  const mh = sh / sw;
  const mm = sm / sw;
  let szz = 0;
  let szh = 0;
  let szm = 0;
  // The stations' height range, each station's offset from the mean height scaled by its weight (relative to the
  // nearest's): a station entering the set at weight 0 doesn't move the limits, so they never jump (no seams).
  let zlo = 0;
  let zhi = 0;
  for (let j = 0; j < k; j++) {
    if (w[j] <= 0) continue;
    const s = stations[nearIdx[j]];
    const dz = s.z - mz;
    szz += w[j] * dz * dz;
    szh += w[j] * dz * (s.hs - mh);
    szm += w[j] * dz * (s.model - mm);
    const off = (w[j] / wmax) * dz;
    if (off < zlo) zlo = off;
    if (off > zhi) zhi = off;
  }
  // Under ~10 m of height spread there is no slope to fit: the denominator never drops below that (continuous, unlike
  // a cut-off).
  const den = Math.max(szz, sw * 100);
  const slopeH = Math.min(o.slopeMax, Math.max(o.slopeMin, szh / den));
  const slopeM = szm / den;
  const zt = Math.min(mz + zhi + o.upM, Math.max(mz + zlo - o.downM, p.z));
  const stationsHere = mh + slopeH * (zt - mz);
  const modelHere = mm + slopeM * (zt - mz);
  const s = Math.max(0, stationsHere + o.beta * (m - modelHere));
  return alpha * s + (1 - alpha) * m;
}

/** The pixels of a grid the blend needs (geometry as in ./snowgrid: Web Mercator, row 0 north, column 0 west). */
export interface BlendGrid {
  meta: { px: number; x0: number; y0: number; w: number; h: number };
  /** Mean terrain height per pixel (m); `noElev` where unknown. */
  elev: Uint16Array;
  noElev: number;
}

const R_MERC = 6378137;
const D2R = Math.PI / 180;
const lonOfX = (x: number) => x / R_MERC / D2R;
const latOfY = (y: number) => (2 * Math.atan(Math.exp(y / R_MERC)) - Math.PI / 2) / D2R;
const mercX = (lon: number) => R_MERC * lon * D2R;
const mercY = (lat: number) => R_MERC * Math.log(Math.tan(Math.PI / 4 + (lat * D2R) / 2));

/** Index of the pixel containing (lat, lon), or −1 outside the grid. */
export function pixelIndex(meta: BlendGrid['meta'], lat: number, lon: number): number {
  const col = Math.floor((mercX(lon) - meta.x0) / meta.px);
  const row = Math.floor((meta.y0 - mercY(lat)) / meta.px);
  if (!(col >= 0 && row >= 0 && col < meta.w && row < meta.h)) return -1;
  return row * meta.w + col;
}

/**
 * The model's value for a station: at its pixel, else the nearest of the 8 around it that has one (a station on the
 * edge of the mask), else null.
 */
export function modelAtPixel(meta: BlendGrid['meta'], model: Float32Array, lat: number, lon: number): number | null {
  const i = pixelIndex(meta, lat, lon);
  if (i < 0) return null;
  if (Number.isFinite(model[i])) return model[i];
  const row = Math.floor(i / meta.w);
  const col = i % meta.w;
  for (const [dr, dc] of [[0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [-1, 1], [1, -1], [1, 1]]) {
    const r = row + dr;
    const c = col + dc;
    if (r < 0 || c < 0 || r >= meta.h || c >= meta.w) continue;
    const v = model[r * meta.w + c];
    if (Number.isFinite(v)) return v;
  }
  return null;
}

/**
 * Blend a whole grid: `model` = the model's depth per pixel (cm; NaN = no value, also outside the mask). Pixels
 * without a model value or height stay NaN. `used` = the stations that went into it.
 */
export function blendDepthGrid(grid: BlendGrid, model: Float32Array, stations: DepthStation[]): { cm: Float32Array; used: number } {
  const { meta, elev, noElev } = grid;
  const blend = prepareStations(stations, (lat, lon) => modelAtPixel(meta, model, lat, lon));
  const out = new Float32Array(model.length).fill(NaN);
  const p: DepthPoint = { lat: 0, lon: 0, z: 0, model: 0 };
  for (let row = 0; row < meta.h; row++) {
    const lat = latOfY(meta.y0 - (row + 0.5) * meta.px);
    for (let col = 0; col < meta.w; col++) {
      const i = row * meta.w + col;
      const mv = model[i];
      if (!Number.isFinite(mv) || elev[i] === noElev) continue;
      p.lat = lat;
      p.lon = lonOfX(meta.x0 + (col + 0.5) * meta.px);
      p.z = elev[i];
      p.model = mv;
      out[i] = estimateDepth(blend, p);
    }
  }
  return { cm: out, used: blend.length };
}
