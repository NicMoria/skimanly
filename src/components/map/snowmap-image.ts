import type { SnowMapGrid, SnowMapLayerId } from '@/lib/types';
import { NEW_SNOW_COLORS, NEW_SNOW_ZERO, SNOW_DEPTH_COLORS, SNOW_NO_DATA } from './colors';
import { newSnowClass, snowDepthClass, type StationPalette } from './snow-layer';

/**
 * The snow map grid (GET /api/snowmap, SnowMapGrid) in the browser: base64 → bytes → colour class per pixel → RGBA →
 * PNG data URL for MapLibre's image source, and the value under a lon/lat for the tap card. Everything here is pure
 * except gridImageUrl (needs a canvas). Display only: nothing here ever feeds a verdict.
 *
 * Geometry: the grid is Web Mercator with square pixels; `bbox` [west, south, east, north] (degrees) are the outer
 * corners of the pixels, row 0 is the north edge, column 0 the west edge. A lon/lat maps to the pixel whose square
 * holds it: [west, east) × (south, north].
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
 * Colour of a pixel inside Switzerland without a value (SnowMapGrid.noValue: SLF has no numbers for the region and
 * days, or no model value): a solid neutral grey, drawn like the classes at the raster's opacity, so it never looks like
 * "under 1 cm" (no colour) or like a class (every class is blue, violet or teal). Solid, not a pattern: the grid's
 * pixels are ~1.45 km and linearly resampled, so a per-pixel hatch stops reading as one from zoom ~11.
 */
export const NO_VALUE_COLOR = '#7c7c7c';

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

/** The legend's swatch of "no value" pixels: the grey as it looks on the map. */
export const NO_VALUE_SWATCH = overWhite(NO_VALUE_COLOR);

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

/**
 * Station discs (fill) and slope-station rings (stroke) in the class colours as the raster shows them, so a disc matches
 * its own legend swatch: white / a grey ring at 0 cm (no colour on the raster either), grey without a current value.
 */
export const STATION_FILL: StationPalette = {
  noData: SNOW_NO_DATA.fill,
  zero: NEW_SNOW_ZERO.fill,
  depth: layerSwatches('depth'),
  newSnow: layerSwatches('past24'),
};
export const STATION_RING: StationPalette = { ...STATION_FILL, noData: SNOW_NO_DATA.stroke, zero: NEW_SNOW_ZERO.ring };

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

/**
 * RGBA pixels (w·h·4, row 0 = north) of the grid: opaque class colours; the no-value byte in NO_VALUE_COLOR; fully
 * transparent where nothing is drawn (outside Switzerland, under 1 cm).
 */
export function gridRgba(grid: SnowMapGrid): Uint8ClampedArray {
  const bytes = gridBytes(grid);
  const noValue = gridNoValue(grid);
  // one lookup per possible byte value
  const lut: ([number, number, number] | null)[] = [];
  for (let v = 0; v < 256; v++) {
    const c = gridByteColor(grid.layer, v, grid.unitCm, noValue);
    lut.push(c ? hexRgb(c) : null);
  }
  if (noValue != null) lut[noValue] = hexRgb(NO_VALUE_COLOR);
  const out = new Uint8ClampedArray(bytes.length * 4);
  for (let i = 0; i < bytes.length; i++) {
    const c = lut[bytes[i]];
    if (!c) continue;
    const o = i * 4;
    out[o] = c[0];
    out[o + 1] = c[1];
    out[o + 2] = c[2];
    out[o + 3] = 255;
  }
  return out;
}

const urlOf = new WeakMap<SnowMapGrid, string>();

/**
 * PNG data URL of the grid (browser only: draws into a canvas), made once per grid object. null without a canvas or
 * when the grid's values don't decode.
 */
export function gridImageUrl(grid: SnowMapGrid): string | null {
  const hit = urlOf.get(grid);
  if (hit) return hit;
  if (typeof document === 'undefined') return null;
  try {
    const rgba = gridRgba(grid);
    const canvas = document.createElement('canvas');
    canvas.width = grid.w;
    canvas.height = grid.h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.putImageData(new ImageData(rgba as Uint8ClampedArray<ArrayBuffer>, grid.w, grid.h), 0, 0);
    const url = canvas.toDataURL('image/png');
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

/** The pixel (col, row) whose square holds lon/lat, or null outside the grid. */
export function gridCell(
  grid: Pick<SnowMapGrid, 'bbox' | 'w' | 'h'>,
  lon: number,
  lat: number,
): { col: number; row: number } | null {
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lat) >= 85) return null;
  const [w, s, e, n] = grid.bbox;
  const x0 = mercX(w);
  const x1 = mercX(e);
  const y0 = mercY(n);
  const y1 = mercY(s);
  const fx = (mercX(lon) - x0) / (x1 - x0);
  const fy = (y0 - mercY(lat)) / (y0 - y1);
  if (!(fx >= 0 && fx < 1 && fy >= 0 && fy < 1)) return null;
  const col = Math.min(grid.w - 1, Math.floor(fx * grid.w));
  const row = Math.min(grid.h - 1, Math.floor(fy * grid.h));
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

/** What the grid says at one pixel. */
export interface GridValue {
  col: number;
  row: number;
  /** Centimetres, null where there is none (outside Switzerland, or `missing`). */
  cm: number | null;
  /** Inside Switzerland but no value (the no-value byte: grey on the map). */
  missing: boolean;
  /** At the largest value byte: `cm` or more. */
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
 * The grid's value under lon/lat: null outside the grid, else its pixel, centimetres, and whether it is a pixel
 * inside Switzerland without a value or a capped value. Throws only if the grid's values don't decode.
 */
export function gridValueAt(grid: SnowMapGrid, lon: number, lat: number): GridValue | null {
  const cell = gridCell(grid, lon, lat);
  if (!cell) return null;
  const byte = gridBytes(grid)[cell.row * grid.w + cell.col];
  const nv = gridNoValue(grid);
  return {
    ...cell,
    cm: gridCm(byte, grid.unitCm, nv),
    missing: nv != null && byte === nv,
    capped: byte === gridMaxByte(grid),
  };
}
