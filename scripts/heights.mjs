/**
 * Height and slope direction of the tours, from swisstopo's swissALTIRegio (10 m, Switzerland and the ground around it,
 * open data). Used by build-tours.mjs (full build) and build-heights.mjs (refresh of the committed files).
 *
 * Why not the Terrarium tiles (≈ 26 m) the build otherwise uses: they smooth summits and ridges away. The top
 * of a route lay a median 46 m below SAC's summit height, its last metres often on the wrong side of the crest. Checked at 2,169 accident sites with a
 * recorded height and aspect: height off by a median 4 m (Terrarium 13 m), aspect ≥ 90° wrong at 3 % (7 %).
 *
 * The source is one 10 GB cloud-optimised BigTIFF; only the 2.56 km tiles around the tracks are read (range requests,
 * ~3,300 tiles, cached in scripts/.cache/heights).
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const HEIGHTS_URL = 'https://data.geo.admin.ch/ch.swisstopo.swissaltiregio/swissaltiregio/swissaltiregio_2056_5728.tif';
export const HEIGHTS_SOURCE = 'swisstopo swissALTIRegio';
const PX = 10; // metres per pixel
const FLAT_DEG = 5; // gentler than this → no direction (-1)
/** Steep samples: the slope is looked for this far around the track (m), about where its class sc comes from. */
const FACE_REACH_M = 8;
const RAD = Math.PI / 180;

// ─────────────────────────── geometry ───────────────────────────

/** WGS84 → Swiss LV95 (EPSG:2056) [E, N], swisstopo approximate formulas (≈1 m). */
export function wgs84ToLv95(lat, lon) {
  const p = (lat * 3600 - 169_028.66) / 10_000;
  const l = (lon * 3600 - 26_782.5) / 10_000;
  return [
    2_600_072.37 + 211_455.93 * l - 10_938.51 * l * p - 0.36 * l * p * p - 44.54 * l ** 3,
    1_200_147.07 + 308_807.95 * p + 3_745.25 * l * l + 76.63 * p * p - 194.56 * l * l * p + 119.79 * p ** 3,
  ];
}

// The functions below take the raster as at(col, row) → metres. x runs east and y north (m) from the raster's top left
// corner, so row = -y / PX.

/** Height at a point, between the four pixel centres around it. Throws where the model has none. */
export function bilinear(at, x, y) {
  const fx = x / PX - 0.5;
  const fy = -y / PX - 0.5;
  const c = Math.floor(fx);
  const r = Math.floor(fy);
  const u = fx - c;
  const v = fy - r;
  const z = (at(c, r) * (1 - u) + at(c + 1, r) * u) * (1 - v) + (at(c, r + 1) * (1 - u) + at(c + 1, r + 1) * u) * v;
  if (!Number.isFinite(z)) throw new Error(`no height at ${Math.round(x)}, ${Math.round(y)}`);
  return z;
}

/** Horn gradient over ±10 m: slope (°) and the compass direction the ground faces (downhill). */
export function gradient(at, x, y) {
  const z = (dx, dy) => bilinear(at, x + dx * PX, y + dy * PX);
  const [nw, n, ne, w, e, sw, s, se] = [z(-1, 1), z(0, 1), z(1, 1), z(-1, 0), z(1, 0), z(-1, -1), z(0, -1), z(1, -1)];
  const dE = (ne + 2 * e + se - (nw + 2 * w + sw)) / (8 * PX);
  const dN = (nw + 2 * n + ne - (sw + 2 * s + se)) / (8 * PX);
  const brg = Math.atan2(-dE, -dN) / RAD;
  return { slope: Math.atan(Math.hypot(dE, dN)) / RAD, brg: brg < 0 ? brg + 360 : brg };
}

const sector = (brg) => (Math.round(brg / 45) + 8) % 8;

/**
 * Which way the ground faces at a point: 0–7 = N, NE … NW, or -1.
 * - Not steep (slope class 0): the direction at the point itself; -1 when flat.
 * - Steep: the direction of the steepest ground within FACE_REACH_M, because that is what the slope class describes. The
 *   point itself may lie on a shelf or path that dips another way. -1 when ground facing ≥ 90° away is about as steep
 *   (crest, gully): the engine then rates it as facing any direction, the cautious way.
 */
export function faceAt(at, x, y, steep) {
  const here = gradient(at, x, y);
  if (!steep) return here.slope < FLAT_DEG ? -1 : sector(here.brg);
  const around = Array.from({ length: 8 }, (_, i) => gradient(at, x + FACE_REACH_M * Math.sin(i * 45 * RAD), y + FACE_REACH_M * Math.cos(i * 45 * RAD)));
  const best = around.reduce((a, b) => (b.slope > a.slope ? b : a), here);
  const opposed = around.some((p) => p.slope >= 0.7 * best.slope && Math.abs(((p.brg - best.brg + 540) % 360) - 180) >= 90);
  return opposed ? -1 : sector(best.brg);
}

/**
 * Heights (whole metres) and directions along a track. pts: [x, y] per sample; sc: its slope classes.
 * Directions of gentle samples go through a mode filter over ±1 sample (≈ ±30 m) that takes out flicker; steep samples
 * always keep their own.
 */
export function trackHeights(at, pts, sc) {
  const el = pts.map(([x, y]) => Math.round(bilinear(at, x, y)));
  const raw = pts.map(([x, y], i) => faceAt(at, x, y, sc[i] >= 1));
  const asp = raw.map((a, i) => (sc[i] < 1 && i > 0 && i < raw.length - 1 && raw[i - 1] === raw[i + 1] ? raw[i - 1] : a));
  return { el, asp };
}

// ─────────────────────────── the model on swisstopo's server ───────────────────────────

/** TIFF LZW (MSB first, codes of 9–12 bits, "early change"). */
export function lzwDecode(src, size) {
  const out = new Uint8Array(size);
  const prefix = new Uint16Array(4096);
  const suffix = new Uint8Array(4096);
  const length = new Uint16Array(4096);
  for (let i = 0; i < 256; i++) [suffix[i], length[i]] = [i, 1];
  let bits = 0;
  let have = 0;
  let pos = 0;
  let o = 0;
  let width = 9;
  let next = 258;
  let prev = -1;
  const write = (code) => {
    const n = length[code];
    for (let k = o + n - 1, c = code; k >= o; k--, c = prefix[c]) if (k < size) out[k] = suffix[c];
    const first = out[o];
    o += n;
    return first;
  };
  while (o < size) {
    while (have < width) {
      if (pos >= src.length) throw new Error('LZW data ends early');
      bits = ((bits << 8) | src[pos++]) & 0xffffff;
      have += 8;
    }
    const code = (bits >> (have - width)) & ((1 << width) - 1);
    have -= width;
    if (code === 257) break;
    if (code === 256) {
      width = 9;
      next = 258;
      prev = -1;
      continue;
    }
    if (prev < 0) write(code);
    else {
      if (code > next || next > 4095) throw new Error('bad LZW code');
      prefix[next] = prev;
      length[next] = length[prev] + 1;
      if (code < next) suffix[next] = write(code);
      else {
        // the string just being defined: the previous one plus its own first byte
        let c = prev;
        while (length[c] > 1) c = prefix[c];
        suffix[next] = suffix[c];
        write(code);
      }
      next++;
    }
    prev = code;
    if (next >= (1 << width) - 1 && width < 12) width++;
  }
  if (o < size) throw new Error('LZW data ends early');
  return out;
}

const NO_HEIGHT = 0xffff;

/** Reads swissALTIRegio tile by tile. at(col, row) works for everything download() has fetched. */
export class HeightModel {
  /** get(url, [from, to]) → Buffer with those bytes (inclusive). */
  constructor({ cacheDir, get }) {
    Object.assign(this, { cacheDir, get, tiles: new Map(), head: null });
    this.at = this.at.bind(this);
  }

  async open() {
    if (this.head) return this.head;
    const first = await this.get(HEIGHTS_URL, [0, 65_535]);
    if (first.toString('latin1', 0, 4) !== 'II+\0') throw new Error('swissALTIRegio: not a little-endian BigTIFF');
    const ifd = Number(first.readBigUInt64LE(8));
    const tags = new Map();
    for (let i = 0, n = Number(first.readBigUInt64LE(ifd)); i < n; i++) {
      const p = ifd + 8 + 20 * i;
      tags.set(first.readUInt16LE(p), { type: first.readUInt16LE(p + 2), count: Number(first.readBigUInt64LE(p + 4)), at: p + 12 });
    }
    const num = (tag) => first.readUInt16LE(tags.get(tag).at);
    const doubles = (tag) => Array.from({ length: tags.get(tag).count }, (_, i) => first.readDoubleLE(Number(first.readBigUInt64LE(tags.get(tag).at)) + 8 * i));
    const width = first.readUInt32LE(tags.get(256).at);
    const [sx, sy] = doubles(33550);
    const tie = doubles(33922);
    // everything the reader below relies on: 256 px tiles of LZW float32, 10 m pixels
    if (num(258) !== 32 || num(259) !== 5 || num(317) !== 1 || num(339) !== 3 || num(322) !== 256 || num(323) !== 256 || sx !== PX || sy !== PX || tie[0] || tie[1])
      throw new Error('swissALTIRegio: the file format has changed');
    const table = async (tag, size, read) => {
      const { count, at } = tags.get(tag);
      const from = Number(first.readBigUInt64LE(at));
      const b = await this.get(HEIGHTS_URL, [from, from + count * size - 1]);
      return Array.from({ length: count }, (_, i) => read(b, i * size));
    };
    if (tags.get(324).type !== 16 || tags.get(325).type !== 4) throw new Error('swissALTIRegio: the file format has changed');
    const offsets = await table(324, 8, (b, i) => Number(b.readBigUInt64LE(i)));
    const counts = await table(325, 4, (b, i) => b.readUInt32LE(i));
    return (this.head = { west: tie[3], north: tie[4], across: Math.ceil(width / 256), offsets, counts });
  }

  /** LV95 → [x, y] of the functions above. */
  local([E, N]) {
    return [E - this.head.west, N - this.head.north];
  }

  file(key) {
    return path.join(this.cacheDir, `${key}.bin`);
  }

  /** download() for whole tracks given as WGS84 arrays, as in a detail file. */
  load(tracks, options) {
    return this.download(tracks.flatMap((t) => t.lat.map((la, i) => wgs84ToLv95(la, t.lon[i]))), options);
  }

  /** Fetches the tiles up to `reach` metres around LV95 points (default: everything trackHeights reads) into the cache and memory. */
  async download(points, { concurrency = 12, reach = FACE_REACH_M, onProgress = () => {} } = {}) {
    await this.open();
    const m = reach + 3 * PX;
    const keys = new Set();
    for (const p of points) {
      const [x, y] = this.local(p);
      for (const dx of [-m, m]) for (const dy of [-m, m]) keys.add(`${Math.floor(-(y + dy) / PX / 256)}_${Math.floor((x + dx) / PX / 256)}`);
    }
    const todo = [...keys].filter((k) => !this.tiles.has(k));
    fs.mkdirSync(this.cacheDir, { recursive: true });
    let next = 0;
    let done = 0;
    const lane = async () => {
      while (next < todo.length) {
        const k = todo[next++];
        this.tiles.set(k, await this.tile(k));
        onProgress(++done, todo.length);
      }
    };
    await Promise.all(Array.from({ length: concurrency }, lane));
  }

  /** One tile as decimetres (uint16, NO_HEIGHT = none), from the cache or the server. */
  async tile(key) {
    const file = this.file(key);
    if (!fs.existsSync(file)) {
      const [r, c] = key.split('_').map(Number);
      const i = r * this.head.across + c;
      const inside = r >= 0 && c >= 0 && c < this.head.across && i < this.head.counts.length;
      const from = this.head.offsets[i];
      const bytes = inside ? this.head.counts[i] : 0;
      const dm = new Uint16Array(65_536).fill(NO_HEIGHT);
      if (bytes) {
        const raw = lzwDecode(await this.get(HEIGHTS_URL, [from, from + bytes - 1]), 65_536 * 4);
        const z = new Float32Array(raw.buffer);
        for (let k = 0; k < dm.length; k++) if (z[k] > 0 && z[k] < 6000) dm[k] = Math.round(z[k] * 10);
      }
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, zlib.deflateSync(Buffer.from(dm.buffer), { level: 3 }));
      fs.renameSync(tmp, file);
    }
    const b = zlib.inflateSync(fs.readFileSync(file));
    return new Uint16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  }

  at(c, r) {
    const t = this.tiles.get(`${r >> 8}_${c >> 8}`);
    const v = t ? t[((r & 255) << 8) | (c & 255)] : NO_HEIGHT;
    return v === NO_HEIGHT ? NaN : v / 10;
  }

  /** { el, asp } of a track given as WGS84 arrays, as in a detail file. Needs load() of it. */
  track({ lat, lon, sc }) {
    return trackHeights(this.at, lat.map((la, i) => this.local(wgs84ToLv95(la, lon[i]))), sc);
  }
}

/** The model for a build script: range requests with retries. */
export function openHeights(cacheDir, userAgent) {
  const get = async (url, [from, to]) => {
    for (let i = 0; ; i++) {
      try {
        const res = await fetch(url, { headers: { Range: `bytes=${from}-${to}`, 'User-Agent': userAgent }, signal: AbortSignal.timeout(60_000) });
        if (res.status !== 206) {
          await res.body?.cancel(); // 200 would be the whole 10 GB
          throw new Error(`swissALTIRegio: HTTP ${res.status}`);
        }
        const b = Buffer.from(await res.arrayBuffer());
        if (b.length !== to - from + 1) throw new Error(`swissALTIRegio: ${b.length} of ${to - from + 1} bytes`);
        return b;
      } catch (e) {
        if (i >= 5) throw e;
        await new Promise((r) => setTimeout(r, 1000 * 2 ** i * (0.75 + Math.random() / 2)));
      }
    }
  };
  return new HeightModel({ cacheDir, get });
}
