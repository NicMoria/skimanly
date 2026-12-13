import type { SnowMapGrid, SnowMapLayerId } from '@/lib/types';
import { NEW_SNOW_COLORS, SNOW_DEPTH_COLORS } from './colors';
import { newSnowClass, snowDepthClass } from './snow-layer';

/**
 * The snow map grid (GET /api/snowmap, SnowMapGrid) in the browser: base64 → bytes → a smooth image GRID_UPSAMPLE times
 * finer per side (values blended between neighbouring cells, then classed per image pixel) → RGBA → PNG data URL for
 * MapLibre's image source, and the value under a lon/lat for the tap card (the value of the image pixel drawn there).
 * Everything here is pure except gridImageUrl (needs a canvas). Display only: nothing here ever feeds a verdict.
 *
 * Geometry: the grid is Web Mercator with square pixels ("cells", ~1.45 km); `bbox` [west, south, east, north]
 * (degrees) are the outer corners of the cells, row 0 is the north edge, column 0 the west edge. A lon/lat maps to the
 * cell whose square holds it: [west, east) × (south, north].
 */

/** The "no data" byte (outside Switzerland): never drawn, no value, a tap there opens nothing. */
export const GRID_NO_DATA = 255;

/**
 * Opacity of the snow map raster (style.ts), the same at every zoom. The legend, the folded ramp and the tap card show
 * each class as it looks at this opacity on the white winter map (layerSwatches), so the colours on the map and in
 * the legend match class for class; over a grey map they come out darker, i.e. read as more snow, never less.
 */
export const SNOW_GRID_OPACITY = 0.7;

/**
 * Colour of a cell inside Switzerland without a value (SnowMapGrid.noValue: SLF has no numbers for the region and
 * days, or no model value) on the depth layer: a solid neutral grey, drawn like the classes at the raster's opacity, so
 * it never looks like "under 1 cm" (no colour) or like a class (every class is blue, violet or teal). Solid, not a
 * pattern: a per-pixel hatch stops reading as one once the image is resampled.
 */
export const NO_VALUE_COLOR = '#7c7c7c';
/**
 * The same on the new-snow layers: a lighter grey (NEW_SNOW_NO_VALUE_ALPHA, effectively 0.55 at the raster's opacity,
 * ≈ #bebebe on white), so a region without SLF numbers (often the whole Plateau) doesn't weigh on the map. Still
 * clearly apart from every teal class and from white. Depth keeps the darker grey: a lighter one sits too close to the
 * depth blues.
 */
export const NEW_SNOW_NO_VALUE_COLOR = '#888888';
/** Pixel alpha (0–255) of NEW_SNOW_NO_VALUE_COLOR in the image. */
export const NEW_SNOW_NO_VALUE_ALPHA = 200;

function hexRgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** `hex` drawn at `alpha` over white, as a hex colour: how a raster colour looks on the white winter map. */
export function overWhite(hex: string, alpha = SNOW_GRID_OPACITY): string {
  return (
    '#' +
    hexRgb(hex)
      .map((c) => Math.round(alpha * c + (1 - alpha) * 255))
      .map((c) => c.toString(16).padStart(2, '0'))
      .join('')
  );
}

/** The grey a layer draws its no-value cells in: colour and pixel alpha (0–255, before the raster's opacity). */
export function noValuePixel(layer: SnowMapLayerId): { color: string; alpha: number } {
  return isNewSnowLayer(layer)
    ? { color: NEW_SNOW_NO_VALUE_COLOR, alpha: NEW_SNOW_NO_VALUE_ALPHA }
    : { color: NO_VALUE_COLOR, alpha: 255 };
}

/** The legend's swatch of a layer's no-value cells: the grey as it looks on the map (at the raster's opacity). */
export function noValueSwatch(layer: SnowMapLayerId): string {
  const { color, alpha } = noValuePixel(layer);
  return overWhite(color, (SNOW_GRID_OPACITY * alpha) / 255);
}

/** A 1×1 transparent PNG: the image source's content until a grid is in (the style is built once). */
export const EMPTY_IMAGE_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4AWMAAQAABQABNtCI3QAAAABJRU5ErkJggg==';

/** New snow (past or forecast) rather than depth. */
export const isNewSnowLayer = (layer: SnowMapLayerId): boolean => layer !== 'depth';
/** SLF's per-region numbers spread by height (past24, past72). */
export const isPastLayer = (layer: SnowMapLayerId): boolean => layer === 'past24' || layer === 'past72';
/** MeteoSwiss ICON forecast (next24, next48). */
export const isForecastLayer = (layer: SnowMapLayerId): boolean => layer === 'next24' || layer === 'next48';

/** Bytes of a base64 string (standard alphabet, padding optional, whitespace ignored). Throws on bad input. */
export function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const bytesOf = new WeakMap<SnowMapGrid, Uint8Array>();

/** The grid's "inside Switzerland, no value" byte, or null (older responses reserve only 255). */
export function gridNoValue(grid: Pick<SnowMapGrid, 'noValue'>): number | null {
  const v = grid.noValue;
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v < GRID_NO_DATA ? v : null;
}

/** The largest value byte: a pixel at it holds this much "or more" (253 with a no-value byte of 254, else 254). */
export function gridMaxByte(grid: Pick<SnowMapGrid, 'noValue'>): number {
  const nv = gridNoValue(grid);
  return nv == null ? GRID_NO_DATA - 1 : nv - 1;
}

/** The grid's w·h value bytes, decoded once per grid object. Throws if they are not exactly w·h. */
export function gridBytes(grid: SnowMapGrid): Uint8Array {
  let b = bytesOf.get(grid);
  if (!b) {
    b = decodeBase64(grid.values);
    if (b.length !== grid.w * grid.h) throw new Error(`snow map: ${b.length} values for ${grid.w}×${grid.h} pixels`);
    bytesOf.set(grid, b);
  }
  return b;
}

/** Centimetres of a value byte (v · unitCm), null for GRID_NO_DATA and the grid's no-value byte. */
export function gridCm(byte: number, unitCm: number, noValue: number | null = null): number | null {
  return byte === GRID_NO_DATA || byte === noValue ? null : byte * unitCm;
}

/**
 * Colour class of a value on a layer: depth → SNOW_DEPTH_STEPS index, new snow → NEW_SNOW_STEPS index. Class 0
 * (under 1 cm) has no colour on the map.
 */
export function gridClass(layer: SnowMapLayerId, cm: number): number {
  return isNewSnowLayer(layer) ? newSnowClass(cm) : snowDepthClass(cm);
}

/**
 * Class → colour the raster is drawn in (index 0, under 1 cm, is '' = no colour). It is drawn at SNOW_GRID_OPACITY:
 * what the eye sees on the map is layerSwatches.
 */
export function layerColors(layer: SnowMapLayerId): readonly string[] {
  return isNewSnowLayer(layer) ? ['', ...NEW_SNOW_COLORS] : ['', ...SNOW_DEPTH_COLORS.slice(1)];
}

const swatchesOf = new Map<boolean, readonly string[]>();

/**
 * Class → colour as it looks on the map: layerColors at SNOW_GRID_OPACITY over white (index 0 ''). The legend, the
 * folded ramp and the tap card use these, so a colour on the map finds its own class in the legend.
 */
export function layerSwatches(layer: SnowMapLayerId): readonly string[] {
  const key = isNewSnowLayer(layer);
  let hit = swatchesOf.get(key);
  if (!hit) {
    hit = layerColors(layer).map((c) => (c ? overWhite(c) : ''));
    swatchesOf.set(key, hit);
  }
  return hit;
}

/** The colour `cm` is drawn in on a layer (the raster's, before its opacity), or null when it isn't drawn (< 1 cm). */
export function cmColor(layer: SnowMapLayerId, cm: number): string | null {
  if (!Number.isFinite(cm)) return null;
  return layerColors(layer)[gridClass(layer, cm)] || null;
}

/** How `cm` looks on the map (its class swatch, as in the legend), or null when it isn't drawn (under 1 cm). */
export function cmSwatch(layer: SnowMapLayerId, cm: number): string | null {
  if (!Number.isFinite(cm)) return null;
  return layerSwatches(layer)[gridClass(layer, cm)] || null;
}

/** The colour a value byte is drawn in, or null when it isn't drawn as a class (no data, no value, under 1 cm). */
export function gridByteColor(layer: SnowMapLayerId, byte: number, unitCm: number, noValue: number | null = null): string | null {
  const cm = gridCm(byte, unitCm, noValue);
  return cm == null ? null : cmColor(layer, cm);
}

// ─────────────── the smooth image ───────────────

/**
 * How many image pixels per grid cell and side the snow map is drawn with. One RGBA pixel per ~1.45 km cell, linearly
 * resampled by MapLibre, blurs the class colours into in-between colours that are in no legend; 4× (values blended
 * between neighbouring cells, then classed per image pixel) gives crisp class edges one image pixel wide.
 */
export const GRID_UPSAMPLE = 4;
/** The largest image side drawn (a WebGL texture limit every phone supports). */
const MAX_IMAGE_SIDE = 4096;

/** Image pixels per cell and side for a grid: GRID_UPSAMPLE, less for a huge grid so no side passes 4096 px. */
export function gridUpsample(grid: Pick<SnowMapGrid, 'w' | 'h'>): number {
  return Math.max(1, Math.min(GRID_UPSAMPLE, Math.floor(MAX_IMAGE_SIDE / Math.max(grid.w, grid.h))));
}

/**
 * Where image pixel P (of k per cell) sits between the cell centres along one axis: the lower cell `i0` and the
 * weight `f` of the next one (the lower one weighs 1 − f). One formula for the image and the tap card.
 */
function axisAt(P: number, k: number): { i0: number; f: number } {
  const t = (P + 0.5) / k - 0.5;
  const i0 = Math.floor(t);
  return { i0, f: t - i0 };
}

/**
 * The blended value byte (not yet × unitCm) at one image pixel from the 2×2 cells around it: each cell inside the grid
 * that holds a value (not 255, not the no-value byte) and has a weight > 0, weighted bilinearly; clamped to the
 * smallest and largest of them, so it never leaves their range. NaN when none contributes (not for a pixel whose own
 * cell holds a value: that cell always weighs ≥ 0.39). `capped` (when passed) is set to whether a contributing cell
 * is at `maxByte`. No allocation: the image calls it 1.3 M times.
 */
function blendByte(
  bytes: Uint8Array,
  w: number,
  h: number,
  noValue: number,
  i0: number,
  fx: number,
  j0: number,
  fy: number,
  maxByte: number,
  capped?: { on: boolean },
): number {
  let num = 0;
  let den = 0;
  let lo = 256;
  let hi = -1;
  let cap = false;
  for (let dj = 0; dj < 2; dj++) {
    const j = j0 + dj;
    const wy = dj ? fy : 1 - fy;
    if (j < 0 || j >= h || !(wy > 0)) continue;
    for (let di = 0; di < 2; di++) {
      const i = i0 + di;
      const wx = di ? fx : 1 - fx;
      if (i < 0 || i >= w || !(wx > 0)) continue;
      const b = bytes[j * w + i];
      if (b === GRID_NO_DATA || b === noValue) continue;
      const wt = wx * wy;
      num += wt * b;
      den += wt;
      if (b < lo) lo = b;
      if (b > hi) hi = b;
      if (b === maxByte) cap = true;
    }
  }
  if (capped) capped.on = cap;
  if (!(den > 0)) return NaN;
  const v = num / den;
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * What the image shows at its pixel (X, Y), for an image of k pixels per cell and side ((w·k) × (h·k)), or null when
 * nothing is drawn there because its own cell (⌊X/k⌋, ⌊Y/k⌋) is outside Switzerland (255) or outside the image.
 *  - Own cell without a value (the no-value byte): { cm: null, missing: true } — drawn grey, never blended into.
 *  - Else `cm` is blended from the 2×2 cells around the pixel that hold a value (bilinear weights), never outside
 *    their range and never from a 255 or no-value cell; `capped` when one of them is at the largest byte (this much
 *    "or more"). col / row are always the own cell (its height, region and SLF numbers are the card's).
 */
export function smoothValue(grid: SnowMapGrid, X: number, Y: number, k: number): GridValue | null {
  const { w, h } = grid;
  if (!(k >= 1) || !Number.isInteger(X) || !Number.isInteger(Y) || X < 0 || Y < 0 || X >= w * k || Y >= h * k) {
    return null;
  }
  const bytes = gridBytes(grid);
  const col = Math.floor(X / k);
  const row = Math.floor(Y / k);
  const own = bytes[row * w + col];
  if (own === GRID_NO_DATA) return null;
  const nv = gridNoValue(grid);
  if (own === nv) return { col, row, cm: null, missing: true, capped: false };
  const ax = axisAt(X, k);
  const ay = axisAt(Y, k);
  const capped = { on: false };
  const b = blendByte(bytes, w, h, nv ?? -1, ax.i0, ax.f, ay.i0, ay.f, gridMaxByte(grid), capped);
  if (!Number.isFinite(b)) return null; // unreachable: the own cell holds a value
  return { col, row, cm: b * grid.unitCm, missing: false, capped: capped.on };
}

/** Packs r, g, b, a into one RGBA pixel of a Uint32Array view (byte order of this machine). */
const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
function packRgba(r: number, g: number, b: number, a: number): number {
  return LITTLE_ENDIAN ? ((a << 24) | (b << 16) | (g << 8) | r) >>> 0 : ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
}

/**
 * RGBA pixels of the snow map image: (w·k) × (h·k) pixels (k = gridUpsample), row 0 = north, each pixel the class
 * colour of smoothValue there (opaque); the layer's no-value grey (noValuePixel) where the own cell has no value;
 * fully transparent where nothing is drawn (own cell outside Switzerland, or under 1 cm). Classed through a lookup on
 * the rounded cm, so the colour is exactly the class of the value the tap card shows there.
 */
export function gridRgba(grid: SnowMapGrid): Uint8ClampedArray {
  const bytes = gridBytes(grid);
  const { w, h, layer, unitCm } = grid;
  const k = gridUpsample(grid);
  const W = w * k;
  const H = h * k;
  const nv = gridNoValue(grid) ?? -1;
  const maxByte = gridMaxByte(grid);
  const out = new Uint8ClampedArray(W * H * 4);
  const px = new Uint32Array(out.buffer);
  // rounded cm → packed colour (0 = transparent: class 0)
  const colors = layerColors(layer).map((c) => (c ? packRgba(...hexRgb(c), 255) : 0));
  const maxCm = Math.round(254 * unitCm);
  const lut = new Uint32Array(Number.isFinite(maxCm) && maxCm >= 0 && maxCm < 1 << 20 ? maxCm + 1 : 0);
  for (let cm = 0; cm < lut.length; cm++) lut[cm] = colors[gridClass(layer, cm)] ?? 0;
  const grey = noValuePixel(layer);
  const greyPx = packRgba(...hexRgb(grey.color), grey.alpha);
  // per column: the cell to the left of the pixel centre and the weight of the next (the same for every row)
  const ix = new Int32Array(W);
  const fxs = new Float64Array(W);
  for (let X = 0; X < W; X++) {
    const a = axisAt(X, k);
    ix[X] = a.i0;
    fxs[X] = a.f;
  }
  for (let Y = 0; Y < H; Y++) {
    const ay = axisAt(Y, k);
    const ownRow = Math.floor(Y / k) * w;
    const line = Y * W;
    for (let X = 0; X < W; X++) {
      const own = bytes[ownRow + Math.floor(X / k)];
      if (own === GRID_NO_DATA) continue;
      if (own === nv) {
        px[line + X] = greyPx;
        continue;
      }
      const b = blendByte(bytes, w, h, nv, ix[X], fxs[X], ay.i0, ay.f, maxByte);
      if (!Number.isFinite(b)) continue;
      const cm = Math.round(b * unitCm);
      px[line + X] = cm >= 0 && cm < lut.length ? lut[cm] : colors[gridClass(layer, cm)] ?? 0;
    }
  }
  return out;
}

const urlOf = new WeakMap<SnowMapGrid, string>();

/**
 * PNG data URL of the snow map image ((w·k) × (h·k), gridRgba; browser only: draws into a canvas), made once per grid
 * object. null without a canvas or when the grid's values don't decode.
 */
export function gridImageUrl(grid: SnowMapGrid): string | null {
  const hit = urlOf.get(grid);
  if (hit) return hit;
  if (typeof document === 'undefined') return null;
  try {
    const rgba = gridRgba(grid);
    const k = gridUpsample(grid);
    const W = grid.w * k;
    const H = grid.h * k;
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, W, H), 0, 0);
    const url = canvas.toDataURL('image/png');
    // the canvas's memory goes at once, not when it is collected
    canvas.width = canvas.height = 0;
    urlOf.set(grid, url);
    return url;
  } catch (e) {
    console.error('[skitour] snow map image', e);
    return null;
  }
}

/** MapLibre image source corners: top left, top right, bottom right, bottom left ([lon, lat]). */
export function gridCorners(
  grid: Pick<SnowMapGrid, 'bbox'>,
): [[number, number], [number, number], [number, number], [number, number]] {
  const [w, s, e, n] = grid.bbox;
  return [
    [w, n],
    [e, n],
    [e, s],
    [w, s],
  ];
}

// ─────────────── Web Mercator ───────────────

const R = 6378137;
const D2R = Math.PI / 180;
export const mercX = (lon: number): number => R * lon * D2R;
export const mercY = (lat: number): number => R * Math.log(Math.tan(Math.PI / 4 + (lat * D2R) / 2));
export const lonOfX = (x: number): number => x / R / D2R;
export const latOfY = (y: number): number => (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) / D2R;

/**
 * Where lon/lat lies across the grid: fx from the west edge, fy from the north edge (0 ≤ f < 1, Mercator), or null
 * outside the grid or for a bad point.
 */
function gridFraction(grid: Pick<SnowMapGrid, 'bbox'>, lon: number, lat: number): { fx: number; fy: number } | null {
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) >= 85) return null;
  const [w, s, e, n] = grid.bbox;
  const x0 = mercX(w);
  const x1 = mercX(e);
  const y0 = mercY(n);
  const y1 = mercY(s);
  const fx = (mercX(lon) - x0) / (x1 - x0);
  const fy = (y0 - mercY(lat)) / (y0 - y1);
  return fx >= 0 && fx < 1 && fy >= 0 && fy < 1 ? { fx, fy } : null;
}

/** The pixel (col, row) whose square holds lon/lat, or null outside the grid. */
export function gridCell(
  grid: Pick<SnowMapGrid, 'bbox' | 'w' | 'h'>,
  lon: number,
  lat: number,
): { col: number; row: number } | null {
  const f = gridFraction(grid, lon, lat);
  if (!f) return null;
  const col = Math.min(grid.w - 1, Math.floor(f.fx * grid.w));
  const row = Math.min(grid.h - 1, Math.floor(f.fy * grid.h));
  return { col, row };
}

/** The pixel's square in degrees: [west, south, east, north]. */
export function cellBounds(
  grid: Pick<SnowMapGrid, 'bbox' | 'w' | 'h'>,
  col: number,
  row: number,
): [number, number, number, number] {
  const [w, s, e, n] = grid.bbox;
  const x0 = mercX(w);
  const dx = (mercX(e) - x0) / grid.w;
  const y0 = mercY(n);
  const dy = (y0 - mercY(s)) / grid.h;
  return [lonOfX(x0 + col * dx), latOfY(y0 - (row + 1) * dy), lonOfX(x0 + (col + 1) * dx), latOfY(y0 - row * dy)];
}

/** The pixel's centre [lon, lat] (where the server looked up its region and model cell). */
export function cellCenter(grid: Pick<SnowMapGrid, 'bbox' | 'w' | 'h'>, col: number, row: number): [number, number] {
  const [w, s, e, n] = cellBounds(grid, col, row);
  return [lonOfX((mercX(w) + mercX(e)) / 2), latOfY((mercY(s) + mercY(n)) / 2)];
}

/** What the snow map says at one point (one pixel of its image). */
export interface GridValue {
  /** The grid cell under the point. */
  col: number;
  row: number;
  /** Centimetres as drawn there (blended between neighbouring cells), null where there is none (outside Switzerland, or `missing`). */
  cm: number | null;
  /** Inside Switzerland but no value (the no-value byte: grey on the map). */
  missing: boolean;
  /** A cell it is blended from is at the largest value byte: `cm` or more. */
  capped: boolean;
}

const missingOf = new WeakMap<SnowMapGrid, boolean>();

/** Whether any pixel holds the grid’s no-value byte (then the legend explains the grey). Once per grid object. */
export function gridHasMissing(grid: SnowMapGrid): boolean {
  let hit = missingOf.get(grid);
  if (hit === undefined) {
    const nv = gridNoValue(grid);
    try {
      hit = nv != null && gridBytes(grid).includes(nv);
    } catch {
      hit = false;
    }
    missingOf.set(grid, hit);
  }
  return hit;
}

/**
 * The snow map's value under lon/lat: what the image draws there (smoothValue of the image pixel under the point), so
 * the tap card's number and swatch are the class the finger is on. null only outside the grid; on a cell outside
 * Switzerland (255) { cm: null, missing: false }; on a cell without a value { cm: null, missing: true }. col / row
 * are the cell under the point. Throws only if the grid's values don't decode.
 */
export function gridValueAt(grid: SnowMapGrid, lon: number, lat: number): GridValue | null {
  const f = gridFraction(grid, lon, lat);
  if (!f) return null;
  const k = gridUpsample(grid);
  const X = Math.min(grid.w * k - 1, Math.floor(f.fx * grid.w * k));
  const Y = Math.min(grid.h * k - 1, Math.floor(f.fy * grid.h * k));
  const v = smoothValue(grid, X, Y, k);
  if (v) return v;
  // nothing drawn: outside Switzerland (smoothValue is null only for a 255 cell inside the image)
  return { col: Math.floor(X / k), row: Math.floor(Y / k), cm: null, missing: false, capped: false };
}
