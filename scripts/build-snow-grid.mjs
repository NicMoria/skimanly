#!/usr/bin/env node
/**
 * Shredtopia — the snow map's fixed raster (offline build, run rarely: the grid only changes if the SLF regions or a
 * MeteoSwiss model grid change).
 *
 * Writes src/data/snowgrid/ exactly in the format documented in src/lib/server/snowgrid.ts:
 *   meta.json      SnowGridMeta (geometry, region ids, per model uuidOfHGrid + number of cells, build date)
 *   region.u8      SLF warning region (index into meta.regions) of each pixel centre, 255 outside
 *   elev.u16       mean terrain height of each pixel in metres (LE), 0xFFFF outside
 *   icon-ch1.u32   nearest ICON-CH1 cell (also the KENDA-CH1 grid) to each pixel centre (LE), 0xFFFFFFFF outside
 *   icon-ch2.u32   the same for ICON-CH2
 *
 * Grid: Web Mercator, square pixels of 1450 Mercator metres (≈ 1 km on the ground at 46.8°N) over lon 5.90–10.55,
 * lat 45.78–47.86, snapped outward to whole multiples of the pixel size. Row 0 is the north edge.
 *
 * Sources (all open, keyless):
 *   - SLF warning regions            public/data/regions.geojson (written by build-tours.mjs)
 *   - terrain height                 AWS Terrain Tiles (Terrarium, z10 ≈ 153 m/px: ~90 samples per pixel, averaged)
 *   - ICON-CH1 / ICON-CH2 cell centres  MeteoSwiss open data (CC BY 4.0), CLAT/CLON of the collection assets
 *                                    horizontal_constants_icon-ch{1,2}-eps.grib2 (found through the STAC collection)
 *
 * Downloads are cached (default scripts/.cache/snowgrid/, gitignored; ~46 MB of GRIB + ~100 small PNG tiles), so a
 * re-run reads from disk. Delete the cache directory to fetch fresh copies.
 *
 * The build fails (and writes nothing) unless every pixel inside the regions has a terrain height from ≥ 16 samples
 * and its nearest cell centre lies within 1.0 km (ICON-CH1) / 2.0 km (ICON-CH2). Those bounds are the circumradius
 * of the models' triangles (about 1.04 km² per ICON-CH1 cell → edge ≈ 1.55 km → circumradius ≈ 0.9 km; ICON-CH2 cells
 * are four times larger → ≈ 1.8 km) plus 10 %: a point in a corner of a triangle is that far from its centre.
 *
 * Usage:
 *   node scripts/build-snow-grid.mjs                         → src/data/snowgrid/
 *   node scripts/build-snow-grid.mjs --cache=<dir> --out=<dir>
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

// ─────────────────────────── constants ───────────────────────────

/** The area and pixel size of the grid (degrees, Mercator metres). */
export const GRID_SPEC = { west: 5.9, south: 45.78, east: 10.55, north: 47.86, px: 1450 };
export const NO_DATA = 255;
export const NO_ELEV = 0xffff;
export const NO_CELL = 0xffffffff;
/** Web Mercator sphere radius (EPSG:3857). */
export const R_MERC = 6378137;
/** Mean Earth radius for ground distances (km). */
const R_EARTH_KM = 6371.0088;

const TERRARIUM_Z = 10;
const MIN_SAMPLES = 16; // ≥ 4×4 terrain samples per pixel
const MODELS = [
  {
    id: 'icon-ch1',
    collection: 'ch.meteoschweiz.ogd-forecasting-icon-ch1',
    asset: 'horizontal_constants_icon-ch1-eps.grib2',
    maxKm: 1.0,
  },
  {
    id: 'icon-ch2',
    collection: 'ch.meteoschweiz.ogd-forecasting-icon-ch2',
    asset: 'horizontal_constants_icon-ch2-eps.grib2',
    maxKm: 2.0,
  },
];
const URLS = {
  stacCollection: (id) => `https://data.geo.admin.ch/api/stac/v1/collections/${id}`,
  terrarium: (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
};
const UA = 'skimanly-build/1.0 (open-data build script)';

// ─────────────────────────── Web Mercator + grid geometry ───────────────────────────

const D2R = Math.PI / 180;
export const mercX = (lon) => R_MERC * lon * D2R;
export const mercY = (lat) => R_MERC * Math.log(Math.tan(Math.PI / 4 + (lat * D2R) / 2));
export const lonOf = (x) => x / R_MERC / D2R;
export const latOf = (y) => (2 * Math.atan(Math.exp(y / R_MERC)) - Math.PI / 2) / D2R;

/**
 * The grid geometry for a spec: the bbox snapped outward to whole multiples of px (so x0, y0 are integers when px
 * is), w × h pixels, and the corner coordinates in degrees ([west, south, east, north]).
 */
export function gridGeometry(spec = GRID_SPEC) {
  const { px } = spec;
  const c0 = Math.floor(mercX(spec.west) / px);
  const c1 = Math.ceil(mercX(spec.east) / px);
  const r0 = Math.ceil(mercY(spec.north) / px);
  const r1 = Math.floor(mercY(spec.south) / px);
  const x0 = c0 * px;
  const y0 = r0 * px;
  const w = c1 - c0;
  const h = r0 - r1;
  const bbox = [lonOf(x0), latOf(y0 - h * px), lonOf(x0 + w * px), latOf(y0)];
  return { px, x0, y0, w, h, bbox };
}

/** Mercator centre of pixel (col, row). */
export function pixelCentre(geo, col, row) {
  return { x: geo.x0 + (col + 0.5) * geo.px, y: geo.y0 - (row + 0.5) * geo.px };
}

/** Pixel (col, row) that contains (lat, lon), or null outside the grid. */
export function pixelOf(geo, lat, lon) {
  const col = Math.floor((mercX(lon) - geo.x0) / geo.px);
  const row = Math.floor((geo.y0 - mercY(lat)) / geo.px);
  if (col < 0 || row < 0 || col >= geo.w || row >= geo.h) return null;
  return { col, row };
}

/** Great-circle distance in km. */
export function haversineKm(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * D2R;
  const dLon = (lon2 - lon1) * D2R;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * D2R) * Math.cos(lat2 * D2R) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH_KM * Math.asin(Math.min(1, Math.sqrt(a)));
}

// ─────────────────────────── regions (point in MultiPolygon) ───────────────────────────

/** Even-odd ray cast: is (x, y) inside the closed ring [[x, y], …]? */
export function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** GeoJSON Polygon coordinates: inside the outer ring and not inside any hole. */
export function pointInPolygon(x, y, rings) {
  if (!rings.length || !pointInRing(x, y, rings[0])) return false;
  for (let k = 1; k < rings.length; k++) if (pointInRing(x, y, rings[k])) return false;
  return true;
}

/** Polygon or MultiPolygon geometry → list of polygons (each a list of rings). */
function polygonsOf(geometry) {
  if (geometry.type === 'Polygon') return [geometry.coordinates];
  if (geometry.type === 'MultiPolygon') return geometry.coordinates;
  throw new Error(`regions: unsupported geometry ${geometry.type}`);
}

/**
 * A lookup (lon, lat) → index of the first feature that contains the point, or -1. Features are tested in order,
 * each polygon only when the point is inside its bounding box.
 */
export function regionIndexer(features) {
  const polys = [];
  features.forEach((f, idx) => {
    for (const rings of polygonsOf(f.geometry)) {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [x, y] of rings[0]) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      polys.push({ idx, rings, minX, minY, maxX, maxY });
    }
  });
  const hits = (lon, lat) => {
    const out = [];
    for (const p of polys) {
      if (lon < p.minX || lon > p.maxX || lat < p.minY || lat > p.maxY) continue;
      if (pointInPolygon(lon, lat, p.rings) && !out.includes(p.idx)) out.push(p.idx);
    }
    return out;
  };
  return { find: (lon, lat) => hits(lon, lat)[0] ?? -1, hits };
}

// ─────────────────────────── PNG (8-bit RGB / RGBA, non-interlaced) ───────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/**
 * Decode a PNG with 8-bit RGB (colour type 2) or RGBA (6) samples, no interlacing, filters 0–4.
 * Returns { width, height, channels, data } with data = width·height·channels bytes, row by row. Throws for anything
 * else (palette, grey, 16-bit, interlaced, bad CRC, truncated data).
 */
export function decodePng(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 8 || PNG_SIGNATURE.some((b, i) => buf[i] !== b)) throw new Error('png: bad signature');
  let p = 8;
  let ihdr = null;
  const idat = [];
  let ended = false;
  while (p + 12 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    const start = p + 8;
    const end = start + len;
    if (end + 4 > buf.length) throw new Error(`png: truncated ${type} chunk`);
    if (crc32(buf.subarray(p + 4, end)) !== buf.readUInt32BE(end)) throw new Error(`png: bad CRC in ${type} chunk`);
    if (type === 'IHDR') {
      ihdr = {
        width: buf.readUInt32BE(start),
        height: buf.readUInt32BE(start + 4),
        bitDepth: buf[start + 8],
        colorType: buf[start + 9],
        compression: buf[start + 10],
        filter: buf[start + 11],
        interlace: buf[start + 12],
      };
    } else if (type === 'IDAT') {
      idat.push(buf.subarray(start, end));
    } else if (type === 'IEND') {
      ended = true;
      break;
    } else if (type === 'PLTE' || (type.charCodeAt(0) & 0x20) === 0) {
      throw new Error(`png: unsupported critical chunk ${type}`);
    } // other ancillary chunks are skipped
    p = end + 4;
  }
  if (!ihdr) throw new Error('png: no IHDR');
  if (!ended) throw new Error('png: no IEND');
  const { width, height, bitDepth, colorType } = ihdr;
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`png: only 8-bit RGB/RGBA is supported (bit depth ${bitDepth}, colour type ${colorType})`);
  }
  if (ihdr.compression !== 0 || ihdr.filter !== 0 || ihdr.interlace !== 0) {
    throw new Error('png: unsupported compression, filter method or interlacing');
  }
  const channels = colorType === 2 ? 3 : 4;
  const stride = width * channels;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (raw.length < height * (stride + 1)) throw new Error('png: image data too short');
  const out = new Uint8Array(height * stride);
  const bpp = channels;
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const prev = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[dst + x - bpp] : 0;
      const b = y > 0 ? out[prev + x] : 0;
      let pred;
      switch (f) {
        case 0:
          pred = 0;
          break;
        case 1:
          pred = a;
          break;
        case 2:
          pred = b;
          break;
        case 3:
          pred = (a + b) >> 1;
          break;
        case 4: {
          const c = x >= bpp && y > 0 ? out[prev + x - bpp] : 0;
          const pa = Math.abs(b - c);
          const pb = Math.abs(a - c);
          const pc = Math.abs(a + b - 2 * c);
          pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          break;
        }
        default:
          throw new Error(`png: bad filter type ${f} in row ${y}`);
      }
      out[dst + x] = (raw[src + x] + pred) & 0xff;
    }
  }
  return { width, height, channels, data: out };
}

/** Terrarium encoding: height (m) = R·256 + G + B/256 − 32768, per pixel of a decoded PNG. */
export function terrariumHeights(png) {
  const { width, height, channels, data } = png;
  const out = new Float32Array(width * height);
  for (let i = 0, j = 0; i < out.length; i++, j += channels) out[i] = data[j] * 256 + data[j + 1] + data[j + 2] / 256 - 32768;
  return out;
}

// ─────────────────────────── GRIB2 (template 3.101, data representation 5.0) ───────────────────────────

/** 16-bit sign-and-magnitude integer (GRIB2 E and D). */
const signMag16 = (v) => (v & 0x8000 ? -(v & 0x7fff) : v);

/**
 * Index the messages of a GRIB2 file: per message its discipline, parameter category/number, grid (number of points,
 * template, and for 3.101 uuidOfHGrid + numberOfGridInReference) and the packing of its data. Reads only; values are
 * decoded on demand by decodeGribValues.
 */
export function gribMessages(buf) {
  const out = [];
  let off = 0;
  while (off + 16 <= buf.length) {
    if (buf.toString('latin1', off, off + 4) !== 'GRIB') {
      off++;
      continue;
    }
    if (buf[off + 7] !== 2) throw new Error(`grib: edition ${buf[off + 7]} at byte ${off}, expected 2`);
    const total = Number(buf.readBigUInt64BE(off + 8));
    const end = off + total;
    if (end > buf.length) throw new Error(`grib: truncated message at byte ${off}`);
    const m = { offset: off, discipline: buf[off + 6] };
    let p = off + 16;
    while (p < end - 4) {
      const len = buf.readUInt32BE(p);
      const sec = buf[p + 4];
      if (len < 5 || p + len > end) throw new Error(`grib: bad section ${sec} at byte ${p}`);
      if (sec === 3) {
        m.points = buf.readUInt32BE(p + 6);
        m.gridTemplate = buf.readUInt16BE(p + 12);
        if (m.gridTemplate === 101) {
          m.gridNumber = buf.readUIntBE(p + 15, 3);
          m.gridInReference = buf[p + 18];
          m.uuid = buf.toString('hex', p + 19, p + 35);
        }
      } else if (sec === 4) {
        m.productTemplate = buf.readUInt16BE(p + 7);
        m.category = buf[p + 9];
        m.number = buf[p + 10];
      } else if (sec === 5) {
        m.count = buf.readUInt32BE(p + 5);
        m.dataTemplate = buf.readUInt16BE(p + 9);
        m.R = buf.readFloatBE(p + 11);
        m.E = signMag16(buf.readUInt16BE(p + 15));
        m.D = signMag16(buf.readUInt16BE(p + 17));
        m.bits = buf[p + 19];
      } else if (sec === 6) {
        m.bitmap = buf[p + 5];
      } else if (sec === 7) {
        m.dataOffset = p + 5;
        m.dataLength = len - 5;
      }
      p += len;
    }
    out.push(m);
    off = end;
  }
  return out;
}

/** Decode a message's values: simple packing (5.0), any width 0–32 bits, no bitmap. value = (R + X·2^E)·10^−D. */
export function decodeGribValues(buf, m) {
  if (m.dataTemplate !== 0) throw new Error(`grib: data representation template ${m.dataTemplate} is not supported`);
  if (m.bitmap !== 255) throw new Error(`grib: bitmap indicator ${m.bitmap} is not supported`);
  if (m.points !== m.count) throw new Error(`grib: ${m.points} grid points but ${m.count} values`);
  const n = m.count;
  const out = new Float64Array(n);
  const scale = 2 ** m.E;
  const dec = 10 ** -m.D;
  if (m.bits === 0) return out.fill(m.R * dec);
  if (m.bits > 32) throw new Error(`grib: ${m.bits}-bit packing is not supported`);
  if (m.dataLength * 8 < n * m.bits) throw new Error('grib: data section too short');
  const base = m.dataOffset;
  if (m.bits === 16) {
    for (let i = 0; i < n; i++) out[i] = (m.R + buf.readUInt16BE(base + 2 * i) * scale) * dec;
    return out;
  }
  let bit = 0;
  for (let i = 0; i < n; i++) {
    let x = 0;
    for (let k = 0; k < m.bits; k++, bit++) x = x * 2 + ((buf[base + (bit >> 3)] >> (7 - (bit & 7))) & 1);
    out[i] = (m.R + x * scale) * dec;
  }
  return out;
}

/**
 * Cell centres of an ICON horizontal-constants file: CLAT (discipline 0, category 191, number 1) and CLON (0/191/2)
 * on the same unstructured grid (template 3.101). Returns { uuid, cells, lat, lon } in degrees (converted if the file
 * holds radians).
 */
export function iconCellCentres(buf) {
  const msgs = gribMessages(buf);
  const pick = (number, name) => {
    const found = msgs.filter((m) => m.discipline === 0 && m.category === 191 && m.number === number);
    if (found.length !== 1) throw new Error(`grib: expected one ${name} message, found ${found.length}`);
    const m = found[0];
    if (m.gridTemplate !== 101 || !m.uuid) throw new Error(`grib: ${name} is not on an unstructured grid (3.101)`);
    return m;
  };
  const mLat = pick(1, 'CLAT');
  const mLon = pick(2, 'CLON');
  if (mLat.uuid !== mLon.uuid || mLat.points !== mLon.points) throw new Error('grib: CLAT and CLON are on different grids');
  const lat = decodeGribValues(buf, mLat);
  const lon = decodeGribValues(buf, mLon);
  let maxAbs = 0;
  for (let i = 0; i < lat.length; i++) maxAbs = Math.max(maxAbs, Math.abs(lat[i]));
  if (maxAbs <= Math.PI / 2 + 1e-6) {
    // radians
    for (let i = 0; i < lat.length; i++) {
      lat[i] /= D2R;
      lon[i] /= D2R;
    }
  }
  return { uuid: mLat.uuid.toLowerCase(), cells: mLat.points, lat, lon };
}

// ─────────────────────────── nearest cell ───────────────────────────

/**
 * For each pixel with inside[i] = 1: the index of the cell centre nearest to the pixel centre (Euclidean in Mercator
 * metres, which is ground distance × a scale that is constant to 0.1 % over a few km), NO_CELL elsewhere. Ties go
 * to the lower index. Bucket grid + ring search, exact.
 */
export function nearestCells(geo, inside, lat, lon) {
  const MARGIN = 30_000; // Mercator metres around the grid
  const B = 4000; // bucket size
  const minX = geo.x0 - MARGIN;
  const maxY = geo.y0 + MARGIN;
  const nbx = Math.ceil((geo.w * geo.px + 2 * MARGIN) / B);
  const nby = Math.ceil((geo.h * geo.px + 2 * MARGIN) / B);
  const lonMin = lonOf(minX) - 0.01;
  const lonMax = lonOf(minX + nbx * B) + 0.01;
  const latMax = latOf(maxY) + 0.01;
  const latMin = latOf(maxY - nby * B) - 0.01;

  // Cells near the grid, in Mercator, bucketed (CSR: start[b]..start[b+1] in order of cell index).
  const n = lat.length;
  const bucketOf = new Int32Array(n).fill(-1);
  const cx = new Float64Array(n);
  const cy = new Float64Array(n);
  const counts = new Uint32Array(nbx * nby + 1);
  for (let i = 0; i < n; i++) {
    if (!(lat[i] >= latMin && lat[i] <= latMax && lon[i] >= lonMin && lon[i] <= lonMax)) continue;
    const x = mercX(lon[i]);
    const y = mercY(lat[i]);
    const bx = Math.floor((x - minX) / B);
    const by = Math.floor((maxY - y) / B);
    if (bx < 0 || by < 0 || bx >= nbx || by >= nby) continue;
    cx[i] = x;
    cy[i] = y;
    bucketOf[i] = by * nbx + bx;
    counts[bucketOf[i] + 1]++;
  }
  for (let b = 1; b <= nbx * nby; b++) counts[b] += counts[b - 1];
  const start = counts;
  const fill = start.slice(0, nbx * nby);
  const items = new Uint32Array(start[nbx * nby]);
  for (let i = 0; i < n; i++) if (bucketOf[i] >= 0) items[fill[bucketOf[i]]++] = i;

  const out = new Uint32Array(geo.w * geo.h).fill(NO_CELL);
  for (let row = 0; row < geo.h; row++) {
    for (let col = 0; col < geo.w; col++) {
      const pi = row * geo.w + col;
      if (!inside[pi]) continue;
      const { x, y } = pixelCentre(geo, col, row);
      const bx = Math.floor((x - minX) / B);
      const by = Math.floor((maxY - y) / B);
      let best = -1;
      let bestD = Infinity;
      for (let r = 0; ; r++) {
        if (bx - r < 0 && by - r < 0 && bx + r >= nbx && by + r >= nby) break; // searched everything
        for (let j = by - r; j <= by + r; j++) {
          if (j < 0 || j >= nby) continue;
          const edgeRow = j === by - r || j === by + r;
          for (let i = bx - r; i <= bx + r; i += edgeRow ? 1 : 2 * r || 1) {
            if (i < 0 || i >= nbx) continue;
            const b = j * nbx + i;
            for (let k = start[b]; k < start[b + 1]; k++) {
              const c = items[k];
              const d = (cx[c] - x) ** 2 + (cy[c] - y) ** 2;
              if (d < bestD || (d === bestD && c < best)) {
                bestD = d;
                best = c;
              }
            }
          }
        }
        // Every cell in ring r+1 or further is at least r·B away.
        if (best >= 0 && Math.sqrt(bestD) <= r * B) break;
      }
      if (best < 0) throw new Error(`no cell near pixel (${col}, ${row})`);
      out[pi] = best;
    }
  }
  return out;
}

// ─────────────────────────── HTTP + cache ───────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function httpGet(url, { tries = 5, timeoutMs = 120_000, json = false } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: json ? 'application/json' : '*/*' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) return json ? await res.json() : Buffer.from(await res.arrayBuffer());
      lastErr = new Error(`HTTP ${res.status} ${url.replace(/\?.*/, '')}`);
      if (!(res.status === 429 || res.status === 408 || res.status >= 500)) throw Object.assign(lastErr, { fatal: true });
    } catch (e) {
      if (e.fatal) throw e;
      lastErr = e;
    }
    if (i < tries - 1) await sleep(1000 * 2 ** i);
  }
  throw lastErr;
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

async function cachedGet(url, file) {
  if (fs.existsSync(file)) return { body: fs.readFileSync(file), cached: true };
  const body = await httpGet(url);
  writeAtomic(file, body);
  return { body, cached: false };
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// ─────────────────────────── build ───────────────────────────

const T0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - T0) / 1000).toFixed(1).padStart(6)}s]`, ...a);

function parseArgs(argv) {
  return Object.fromEntries(
    argv.map((a) => {
      const m = a.match(/^--([^=]+)(?:=(.*))?$/);
      return m ? [m[1], m[2] ?? true] : [a, true];
    }),
  );
}

/** region index per pixel (NO_DATA outside), from the regions GeoJSON. */
export function regionRaster(geo, features) {
  const indexer = regionIndexer(features);
  const region = new Uint8Array(geo.w * geo.h).fill(NO_DATA);
  let overlaps = 0;
  for (let row = 0; row < geo.h; row++) {
    for (let col = 0; col < geo.w; col++) {
      const { x, y } = pixelCentre(geo, col, row);
      const hits = indexer.hits(lonOf(x), latOf(y));
      if (hits.length > 1) overlaps++;
      if (hits.length) region[row * geo.w + col] = hits[0];
    }
  }
  return { region, overlaps };
}

/** The z10 terrarium tiles that cover any pixel with inside[i] = 1, as [x, y] pairs. */
function tilesFor(geo, inside, z) {
  const world = 2 * Math.PI * R_MERC;
  const tileM = world / 2 ** z;
  const set = new Set();
  for (let row = 0; row < geo.h; row++) {
    for (let col = 0; col < geo.w; col++) {
      if (!inside[row * geo.w + col]) continue;
      const xa = geo.x0 + col * geo.px + world / 2;
      const ya = world / 2 - (geo.y0 - row * geo.px);
      const tx0 = Math.floor(xa / tileM);
      const tx1 = Math.floor((xa + geo.px) / tileM);
      const ty0 = Math.floor(ya / tileM);
      const ty1 = Math.floor((ya + geo.px) / tileM);
      for (let tx = tx0; tx <= tx1; tx++) for (let ty = ty0; ty <= ty1; ty++) set.add(`${tx}/${ty}`);
    }
  }
  return [...set].map((k) => k.split('/').map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** Add every terrarium pixel of a tile to the grid pixel its centre falls in. */
function binTile(geo, z, tx, ty, heights, size, sum, count) {
  const world = 2 * Math.PI * R_MERC;
  const res = world / (size * 2 ** z);
  for (let j = 0; j < size; j++) {
    const y = world / 2 - ((ty * size + j + 0.5) * res);
    const row = Math.floor((geo.y0 - y) / geo.px);
    if (row < 0 || row >= geo.h) continue;
    for (let i = 0; i < size; i++) {
      const x = (tx * size + i + 0.5) * res - world / 2;
      const col = Math.floor((x - geo.x0) / geo.px);
      if (col < 0 || col >= geo.w) continue;
      const pi = row * geo.w + col;
      sum[pi] += heights[j * size + i];
      count[pi]++;
    }
  }
}

function quantile(sorted, q) {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : NaN;
}

async function build({ cache, out }) {
  const geo = gridGeometry();
  const n = geo.w * geo.h;
  log(`grid ${geo.w} × ${geo.h} px of ${geo.px} m, x0 ${geo.x0}, y0 ${geo.y0}, bbox ${geo.bbox.map((v) => v.toFixed(5)).join(', ')}`);

  // 1. regions
  const geojson = JSON.parse(fs.readFileSync(path.join(ROOT, 'public', 'data', 'regions.geojson'), 'utf8'));
  const features = geojson.features;
  const regions = features.map((f) => f.properties.id);
  if (regions.length > 255) throw new Error(`${regions.length} regions do not fit in a byte`);
  if (new Set(regions).size !== regions.length) throw new Error('regions.geojson has duplicate ids');
  const { region, overlaps } = regionRaster(geo, features);
  const inside = region.map((v) => (v === NO_DATA ? 0 : 1));
  const insideCount = inside.reduce((s, v) => s + v, 0);
  const perRegion = new Uint32Array(regions.length);
  for (let i = 0; i < n; i++) if (region[i] !== NO_DATA) perRegion[region[i]]++;
  const empty = regions.filter((_, k) => perRegion[k] === 0);
  log(`regions: ${regions.length}, pixels inside ${insideCount} of ${n}${overlaps ? `, ${overlaps} pixel centres in two regions (first wins)` : ''}`);
  if (empty.length) throw new Error(`regions without a pixel: ${empty.join(', ')}`);

  // 2. terrain height
  const tiles = tilesFor(geo, inside, TERRARIUM_Z);
  log(`terrarium z${TERRARIUM_Z}: ${tiles.length} tiles`);
  const sum = new Float64Array(n);
  const count = new Uint32Array(n);
  let fetched = 0;
  await mapLimit(tiles, 6, async ([tx, ty]) => {
    const file = path.join(cache, 'terrarium', String(TERRARIUM_Z), String(tx), `${ty}.png`);
    const { body, cached } = await cachedGet(URLS.terrarium(TERRARIUM_Z, tx, ty), file);
    if (!cached) fetched++;
    const png = decodePng(body);
    if (png.width !== 256 || png.height !== 256) throw new Error(`terrarium ${tx}/${ty}: ${png.width}×${png.height}`);
    binTile(geo, TERRARIUM_Z, tx, ty, terrariumHeights(png), 256, sum, count);
  });
  log(`  downloaded ${fetched}, cached ${tiles.length - fetched}`);
  const elev = new Uint16Array(n).fill(NO_ELEV);
  let minSamples = Infinity;
  let eMin = Infinity;
  let eMax = -Infinity;
  for (let i = 0; i < n; i++) {
    if (!inside[i]) continue;
    if (count[i] < MIN_SAMPLES) throw new Error(`pixel ${i % geo.w},${Math.floor(i / geo.w)}: only ${count[i]} terrain samples`);
    minSamples = Math.min(minSamples, count[i]);
    const h = Math.min(NO_ELEV - 1, Math.max(0, Math.round(sum[i] / count[i])));
    elev[i] = h;
    eMin = Math.min(eMin, h);
    eMax = Math.max(eMax, h);
  }
  log(`  terrain ${eMin}–${eMax} m, ≥ ${minSamples} samples per pixel`);

  // 3. nearest ICON cells
  const lookups = {};
  const models = {};
  const centreLatLon = (pi) => {
    const { x, y } = pixelCentre(geo, pi % geo.w, Math.floor(pi / geo.w));
    return [latOf(y), lonOf(x)];
  };
  for (const model of MODELS) {
    const coll = await httpGet(URLS.stacCollection(model.collection), { json: true, timeoutMs: 30_000 });
    const assets = coll.assets || {};
    const key = assets[model.asset] ? model.asset : Object.keys(assets).find((k) => /^horizontal_constants_.*\.grib2$/.test(k));
    if (!key || !assets[key]?.href) throw new Error(`${model.collection}: no horizontal constants asset`);
    const { body, cached } = await cachedGet(assets[key].href, path.join(cache, key));
    log(`${model.id}: ${key} (${(body.length / 1048576).toFixed(1)} MB${cached ? ', cached' : ''})`);
    const grid = iconCellCentres(body);
    const lookup = nearestCells(geo, inside, grid.lat, grid.lon);
    const dist = [];
    const distinct = new Set();
    for (let i = 0; i < n; i++) {
      if (!inside[i]) continue;
      const c = lookup[i];
      distinct.add(c);
      const [la, lo] = centreLatLon(i);
      dist.push(haversineKm(la, lo, grid.lat[c], grid.lon[c]));
    }
    dist.sort((a, b) => a - b);
    const max = dist[dist.length - 1];
    const mean = dist.reduce((s, v) => s + v, 0) / dist.length;
    log(
      `  uuid ${grid.uuid}, ${grid.cells} cells; nearest centre mean ${mean.toFixed(3)} km, p99 ${quantile(dist, 0.99).toFixed(3)} km, ` +
        `max ${max.toFixed(3)} km; ${distinct.size} distinct cells`,
    );
    if (!(max <= model.maxKm)) throw new Error(`${model.id}: a pixel is ${max.toFixed(3)} km from its nearest cell (> ${model.maxKm} km)`);
    lookups[model.id] = lookup;
    models[model.id] = { uuid: grid.uuid, cells: grid.cells };
  }

  // 4. write (all files first under temporary names, then renamed)
  const meta = {
    version: 1,
    crs: 'EPSG:3857',
    px: geo.px,
    x0: geo.x0,
    y0: geo.y0,
    w: geo.w,
    h: geo.h,
    bbox: geo.bbox.map((v) => Math.round(v * 1e7) / 1e7),
    regions,
    models,
    built: new Date().toISOString().slice(0, 10),
  };
  const le16 = (arr) => {
    const b = Buffer.alloc(arr.length * 2);
    for (let i = 0; i < arr.length; i++) b.writeUInt16LE(arr[i], i * 2);
    return b;
  };
  const le32 = (arr) => {
    const b = Buffer.alloc(arr.length * 4);
    for (let i = 0; i < arr.length; i++) b.writeUInt32LE(arr[i], i * 4);
    return b;
  };
  const files = {
    'meta.json': `${JSON.stringify(meta, null, 2)}\n`,
    'region.u8': Buffer.from(region.buffer, region.byteOffset, region.byteLength),
    'elev.u16': le16(elev),
    'icon-ch1.u32': le32(lookups['icon-ch1']),
    'icon-ch2.u32': le32(lookups['icon-ch2']),
  };
  fs.mkdirSync(out, { recursive: true });
  const tmp = `.${process.pid}.tmp`;
  for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(out, name + tmp), data);
  for (const name of Object.keys(files)) fs.renameSync(path.join(out, name + tmp), path.join(out, name));
  for (const name of Object.keys(files)) log(`wrote ${path.relative(ROOT, path.join(out, name))} (${fs.statSync(path.join(out, name)).size} bytes)`);
  return meta;
}

function sameFile(a, b) {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
}

const IS_MAIN = process.argv[1] && sameFile(process.argv[1], fileURLToPath(import.meta.url));
if (IS_MAIN) {
  const args = parseArgs(process.argv.slice(2));
  const cache = path.resolve(String(args.cache ?? path.join(ROOT, 'scripts', '.cache', 'snowgrid')));
  const out = path.resolve(String(args.out ?? path.join(ROOT, 'src', 'data', 'snowgrid')));
  try {
    await build({ cache, out });
    log('done');
  } catch (e) {
    console.error(`build-snow-grid failed: ${e.message}`);
    process.exit(1);
  }
}
