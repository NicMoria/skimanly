/**
 * The fixed raster behind every snow map layer (server-only), built offline by scripts/build-snow-grid.mjs into
 * src/data/snowgrid/ and read once per process:
 *
 *   meta.json      SnowGridMeta below
 *   region.u8      w·h bytes: index into meta.regions (SLF warning region, our public/data/regions.geojson) of the
 *                  pixel centre; 255 = outside Switzerland/Liechtenstein (the snow map shows nothing there)
 *   elev.u16       w·h little-endian uint16: mean terrain height of the pixel in metres (AWS terrarium tiles);
 *                  0xFFFF where region.u8 is 255
 *   icon-ch1.u32   w·h little-endian uint32: index of the nearest ICON-CH1 cell (MeteoSwiss native grid, also used by
 *                  the KENDA-CH1 analysis) to the pixel centre; 0xFFFFFFFF where region.u8 is 255
 *   icon-ch2.u32   the same for the ICON-CH2 grid
 *
 * Geometry: Web Mercator (EPSG:3857), square pixels of `px` metres, top-left corner (x0, y0); pixel (col, row) has its
 * centre at (x0 + (col + 0.5)·px, y0 − (row + 0.5)·px). Row 0 is the northern edge, column 0 the western edge.
 * A model grid is only used when a GRIB field carries the uuidOfHGrid and number of points recorded here: if
 * MeteoSwiss changes its grid, the layer fails instead of drawing numbers in the wrong places.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

export type SnowGridModel = 'icon-ch1' | 'icon-ch2';

export interface SnowGridMeta {
  version: 1;
  crs: 'EPSG:3857';
  px: number; // pixel size, Mercator metres
  x0: number; // west edge, Mercator metres
  y0: number; // north edge, Mercator metres
  w: number;
  h: number;
  /** [west, south, east, north] in degrees: the corners of the grid. */
  bbox: [number, number, number, number];
  /** region.u8 index → SLF warning region id ("CH-1111"). */
  regions: string[];
  /** Per model: the grid's uuidOfHGrid (32 hex chars, lower case) and its number of cells. */
  models: Record<SnowGridModel, { uuid: string; cells: number }>;
  built: string; // ISO date of the build
}

export interface SnowGrid {
  meta: SnowGridMeta;
  region: Uint8Array;
  elev: Uint16Array;
  lookup: Record<SnowGridModel, Uint32Array>;
}

/** region.u8 value outside Switzerland, and the "no data" byte of SnowMapGrid.values (outside the mask). */
export const NO_DATA = 255;
/**
 * SnowMapGrid.values byte of a pixel inside the mask that has no value (past layers: SLF gives no numbers for its
 * region and days; model layers: no model cell or value). Sent as SnowMapGrid.noValue; the map draws it grey, so it never
 * looks like "under 1 cm".
 */
export const NO_VALUE = 254;
/** Largest value byte (254 and 255 are reserved): a value at the cap means "this or more". */
export const MAX_VALUE = 253;
export const NO_ELEV = 0xffff;
export const NO_CELL = 0xffffffff;

export const SNOWGRID_DIR = path.join(process.cwd(), 'src', 'data', 'snowgrid');

let cached: SnowGrid | null = null;

/** A typed view of a little-endian binary file (copied, so it is aligned whatever the Buffer's offset). */
function readTyped<T extends Uint8Array | Uint16Array | Uint32Array>(
  dir: string,
  file: string,
  Ctor: { new (buf: ArrayBuffer): T; BYTES_PER_ELEMENT: number },
  n: number,
): T {
  const buf = readFileSync(path.join(dir, file));
  if (buf.byteLength !== n * Ctor.BYTES_PER_ELEMENT) {
    throw new Error(`snowgrid: ${file} has ${buf.byteLength} bytes, expected ${n * Ctor.BYTES_PER_ELEMENT}`);
  }
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
  return new Ctor(ab);
}

/** Read the grid from `dir` (default src/data/snowgrid). Throws if a file is missing or the wrong size. */
export function readSnowGrid(dir: string = SNOWGRID_DIR): SnowGrid {
  const meta = JSON.parse(readFileSync(path.join(dir, 'meta.json'), 'utf8')) as SnowGridMeta;
  if (meta.version !== 1 || meta.crs !== 'EPSG:3857') throw new Error('snowgrid: unsupported meta.json');
  const n = meta.w * meta.h;
  return {
    meta,
    region: readTyped(dir, 'region.u8', Uint8Array, n),
    elev: readTyped(dir, 'elev.u16', Uint16Array, n),
    lookup: {
      'icon-ch1': readTyped(dir, 'icon-ch1.u32', Uint32Array, n),
      'icon-ch2': readTyped(dir, 'icon-ch2.u32', Uint32Array, n),
    },
  };
}

/** The bundled grid, read once per process. */
export function loadSnowGrid(): SnowGrid {
  if (!cached) cached = readSnowGrid();
  return cached;
}
