import type { SnowMapGrid } from '@/lib/types';
import { cellBounds, mercX, mercY } from './snowmap-image';

/**
 * What the tap card of a past snow map layer adds to the value: the SLF warning region of the pixel and the pixel's
 * terrain height, the two things the server spread SLF's numbers with. The grid builder (scripts/build-snow-grid.mjs)
 * took both at the pixel: the region of its centre, and the mean of every z10 terrarium pixel whose centre falls in it
 * (the tiles the map's terrain uses, ~90 per pixel). The card does the same here. Pure except loadRegions /
 * cellElevation (fetch, canvas).
 */

export const REGIONS_URL = '/data/regions.geojson';
export const TERRARIUM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
/** Zoom of the terrain tiles the grid's heights come from (≈ 105 m per tile pixel in Switzerland). */
export const ELEV_ZOOM = 10;
const TILE = 256;

// ─────────────── region of a point ───────────────

type Ring = readonly (readonly number[])[];

/** Ray casting: is lon/lat inside the closed ring ([lon, lat] points; the last may repeat the first)? */
export function pointInRing(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Inside a polygon: in its outer ring and in none of its holes. */
export function pointInPolygon(lon: number, lat: number, rings: readonly Ring[]): boolean {
  if (!rings.length || !pointInRing(lon, lat, rings[0])) return false;
  for (let k = 1; k < rings.length; k++) if (pointInRing(lon, lat, rings[k])) return false;
  return true;
}

/** `properties.id` of the first (Multi)Polygon feature holding lon/lat ("CH-5123"), null if none. */
export function regionAt(fc: GeoJSON.FeatureCollection | null | undefined, lon: number, lat: number): string | null {
  for (const f of fc?.features ?? []) {
    const id = f?.properties?.id;
    const g = f?.geometry;
    if (typeof id !== 'string' || !g) continue;
    if (g.type === 'Polygon' && pointInPolygon(lon, lat, g.coordinates)) return id;
    if (g.type === 'MultiPolygon' && g.coordinates.some((p) => pointInPolygon(lon, lat, p))) return id;
  }
  return null;
}

let regions: Promise<GeoJSON.FeatureCollection> | null = null;

/** The SLF warning regions (public/data/regions.geojson, ~110 KB; the danger map uses the same file). Retried on failure. */
export function loadRegions(): Promise<GeoJSON.FeatureCollection> {
  if (!regions) {
    regions = fetch(REGIONS_URL)
      .then((r) => {
        if (!r.ok) throw new Error(`${REGIONS_URL} → HTTP ${r.status}`);
        return r.json() as Promise<GeoJSON.FeatureCollection>;
      })
      .then((fc) => {
        if (!fc || fc.type !== 'FeatureCollection' || !Array.isArray(fc.features)) throw new Error('regions: bad file');
        return fc;
      });
    regions.catch(() => {
      regions = null;
    });
  }
  return regions;
}

// ─────────────── terrain height of a pixel ───────────────

/** Terrarium encoding: height in metres of one tile pixel. */
export const terrariumHeight = (r: number, g: number, b: number): number => r * 256 + g + b / 256 - 32768;

/** The terrarium tile and pixel holding lon/lat at zoom z (256 px tiles). */
export function tilePixel(lon: number, lat: number, z: number): { x: number; y: number; px: number; py: number } {
  const n = 2 ** z;
  const fx = ((lon + 180) / 360) * n;
  const latR = (lat * Math.PI) / 180;
  const fy = ((1 - Math.log(Math.tan(latR) + 1 / Math.cos(latR)) / Math.PI) / 2) * n;
  const x = Math.floor(fx);
  const y = Math.floor(fy);
  return {
    x,
    y,
    px: Math.min(TILE - 1, Math.floor((fx - x) * TILE)),
    py: Math.min(TILE - 1, Math.floor((fy - y) * TILE)),
  };
}

const HALF_WORLD = Math.PI * 6378137;

/**
 * The terrarium pixels at zoom z whose centre lies in the grid pixel's square ([west, east) × (south, north], in
 * Mercator): their tile (x, y) and pixel (px, py) in it.
 */
export function cellTilePixels(
  grid: Pick<SnowMapGrid, 'bbox' | 'w' | 'h'>,
  col: number,
  row: number,
  z: number = ELEV_ZOOM,
): { x: number; y: number; px: number; py: number }[] {
  const [w, s, e, n] = cellBounds(grid, col, row);
  const size = TILE * 2 ** z; // world width in pixels
  const gx = (x: number) => ((x + HALF_WORLD) / (2 * HALF_WORLD)) * size;
  const gy = (y: number) => ((HALF_WORLD - y) / (2 * HALF_WORLD)) * size;
  // centre i + 0.5 in [a, b)
  const i0 = Math.ceil(gx(mercX(w)) - 0.5);
  const i1 = Math.ceil(gx(mercX(e)) - 0.5) - 1;
  // north edge in, south edge out: centre j + 0.5 in [gy(north), gy(south))
  const j0 = Math.ceil(gy(mercY(n)) - 0.5);
  const j1 = Math.ceil(gy(mercY(s)) - 0.5) - 1;
  const out: { x: number; y: number; px: number; py: number }[] = [];
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      out.push({ x: Math.floor(i / TILE), y: Math.floor(j / TILE), px: i % TILE, py: j % TILE });
    }
  }
  return out;
}

/** Mean of the heights that are known (null if none). */
export function meanHeight(heights: readonly (number | null)[]): number | null {
  let sum = 0;
  let k = 0;
  for (const h of heights) {
    if (h != null && Number.isFinite(h)) {
      sum += h;
      k++;
    }
  }
  return k ? sum / k : null;
}

/** A height as the card says it: to the nearest 100 m ("~2400 m"). */
export const roundHeight = (m: number): number => Math.round(m / 100) * 100;

const tiles = new Map<string, Promise<ImageData | null>>();
const MAX_TILES = 12;

function loadTile(z: number, x: number, y: number): Promise<ImageData | null> {
  const key = `${z}/${x}/${y}`;
  let p = tiles.get(key);
  if (!p) {
    const url = TERRARIUM_URL.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
    p = fetch(url)
      .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`terrain tile ${key} → HTTP ${r.status}`))))
      .then((blob) => createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }))
      .then((bmp) => {
        const canvas = document.createElement('canvas');
        canvas.width = bmp.width;
        canvas.height = bmp.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        ctx.drawImage(bmp, 0, 0);
        bmp.close?.();
        return ctx.getImageData(0, 0, canvas.width, canvas.height);
      })
      .catch(() => {
        tiles.delete(key);
        return null;
      });
    tiles.set(key, p);
    if (tiles.size > MAX_TILES) tiles.delete(tiles.keys().next().value as string);
  }
  return p;
}

/** Mean terrain height (m) of a grid pixel from the terrarium tiles, null if they don't load (browser only). */
export async function cellElevation(
  grid: Pick<SnowMapGrid, 'bbox' | 'w' | 'h'>,
  col: number,
  row: number,
): Promise<number | null> {
  if (typeof document === 'undefined' || typeof createImageBitmap !== 'function') return null;
  const pixels = cellTilePixels(grid, col, row, ELEV_ZOOM);
  const imgs = new Map<string, ImageData | null>();
  for (const t of pixels) {
    const k = `${t.x}/${t.y}`;
    if (!imgs.has(k)) imgs.set(k, await loadTile(ELEV_ZOOM, t.x, t.y));
  }
  return meanHeight(
    pixels.map((t) => {
      const img = imgs.get(`${t.x}/${t.y}`);
      if (!img || img.width !== TILE || img.height !== TILE) return null;
      const o = (t.py * TILE + t.px) * 4;
      return terrariumHeight(img.data[o], img.data[o + 1], img.data[o + 2]);
    }),
  );
}
