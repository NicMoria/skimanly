import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HeightModel, bilinear, faceAt, gradient, lzwDecode, trackHeights, wgs84ToLv95 } from './heights.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [N, NE, E, SE, S] = [0, 1, 2, 3, 4];
const tan = (deg) => Math.tan((deg * Math.PI) / 180);
/** Height function (E, N in metres) → the model's 10 m raster: at(col, row), pixel centres at (col + ½) · 10, rows southwards. */
const raster = (z) => (c, r) => z((c + 0.5) * 10, -(r + 0.5) * 10);

describe('swissALTIRegio reader', () => {
  it('decodes TIFF LZW, with codes of every length up to 11 bits', () => {
    // 5,000 bytes of a small generator, compressed by another implementation (Python imagecodecs)
    const want = new Uint8Array(5000);
    for (let i = 0, x = 7n; i < want.length; i++) {
      x = (x * 1103515245n + 12345n) & 0x7fffffffn;
      want[i] = Number((x >> 16n) % 4n);
    }
    const got = lzwDecode(Buffer.from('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', 'base64'), want.length);
    expect(Buffer.compare(Buffer.from(got), Buffer.from(want))).toBe(0);
  });

  it('converts WGS84 to LV95 (origin of the Swiss grid and a summit, within 2 m)', () => {
    const near = ([e, n], E0, N0) => expect(Math.hypot(e - E0, n - N0)).toBeLessThan(2);
    near(wgs84ToLv95(46.951083, 7.438637), 2600000, 1200000);
    near(wgs84ToLv95(46.46691, 8.49757), 2681336, 1146724);
  });
});

/** LZW without any compression: every byte as its own code, the table cleared before the codes get longer. */
function lzwPlain(bytes) {
  const codes = [];
  bytes.forEach((b, i) => (i % 250 ? codes.push(b) : codes.push(256, b)));
  codes.push(257);
  const out = Buffer.alloc(Math.ceil((codes.length * 9) / 8));
  codes.forEach((c, i) => {
    for (let k = 0; k < 9; k++) if (c & (256 >> k)) out[(i * 9 + k) >> 3] |= 128 >> ((i * 9 + k) & 7);
  });
  return out;
}

/** A cloud-optimised BigTIFF like swisstopo's: 2 × 1 tiles of 256 × 256 float32, 10 m pixels, top left at (west, north). */
function bigTiff(z, { west, north, pixel = 10 }) {
  const tiles = [0, 1].map((t) => lzwPlain(Buffer.from(Float32Array.from({ length: 65_536 }, (_, i) => z(t * 256 + (i & 255), i >> 8)).buffer)));
  const DATA = 1000;
  const tags = [
    [256, 3, 1, 512], [257, 3, 1, 256], [258, 3, 1, 32], [259, 3, 1, 5], [317, 3, 1, 1], [322, 3, 1, 256], [323, 3, 1, 256],
    [324, 16, 2, 800], [325, 4, 2, 850], [339, 3, 1, 3], [33550, 12, 3, 700], [33922, 12, 6, 740],
  ]; // prettier-ignore
  const head = Buffer.alloc(DATA);
  head.write('II+\0\x08\0\0\0', 'latin1');
  head.writeBigUInt64LE(16n, 8);
  head.writeBigUInt64LE(BigInt(tags.length), 16);
  tags.forEach(([tag, type, count, value], i) => {
    const p = 24 + 20 * i;
    head.writeUInt16LE(tag, p);
    head.writeUInt16LE(type, p + 2);
    head.writeBigUInt64LE(BigInt(count), p + 4);
    head.writeBigUInt64LE(BigInt(value), p + 12);
  });
  [pixel, pixel, 0].forEach((v, i) => head.writeDoubleLE(v, 700 + 8 * i));
  [0, 0, 0, west, north, 0].forEach((v, i) => head.writeDoubleLE(v, 740 + 8 * i));
  [DATA, DATA + tiles[0].length].forEach((v, i) => head.writeBigUInt64LE(BigInt(v), 800 + 8 * i));
  tiles.forEach((t, i) => head.writeUInt32LE(t.length, 850 + 4 * i));
  return Buffer.concat([head, ...tiles, Buffer.alloc(65_536)]);
}

describe('HeightModel', () => {
  const model = (file) => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'heights-'));
    const asked = [];
    const get = async (_url, [from, to]) => (asked.push([from, to]), Buffer.from(file.subarray(from, to + 1)));
    return { cacheDir, asked, get };
  };

  it('reads only the tiles around the points, across a tile seam, and keeps them on disk', async () => {
    const file = bigTiff((c, r) => 1000 + c * 2 + r, { west: 2_600_000, north: 1_200_000 });
    const m = model(file);
    const h = new HeightModel(m);
    // E 2,602,560 is the seam between the two tiles (pixel 256)
    await h.download([[2_602_560, 1_199_000]]);
    expect(bilinear(h.at, ...h.local([2_602_560, 1_199_000]))).toBeCloseTo(1000 + 255.5 * 2 + 99.5, 1);
    const n = m.asked.length;
    const again = new HeightModel(m);
    await again.download([[2_602_560, 1_199_000]]);
    expect(again.at(300, 7)).toBeCloseTo(1607, 1);
    expect(m.asked.length - n).toBe(3); // the file's head and its two tables, no tile
    fs.rmSync(m.cacheDir, { recursive: true });
  });

  it('no height outside the file and where the model has no data', async () => {
    const m = model(bigTiff((c) => (c < 20 ? 3.4e38 : 1500), { west: 2_600_000, north: 1_200_000 }));
    const h = new HeightModel(m);
    await h.download([[2_600_010, 1_199_990]]);
    expect(h.at(5, 5)).toBeNaN();
    expect(h.at(25, 5)).toBe(1500);
    expect(h.at(-3, 5)).toBeNaN();
    expect(h.at(25, -3)).toBeNaN();
    fs.rmSync(m.cacheDir, { recursive: true });
  });

  it('stops when the file is not what it expects', async () => {
    const h = new HeightModel(model(bigTiff(() => 1, { west: 0, north: 0, pixel: 5 })));
    await expect(h.open()).rejects.toThrow(/format has changed/);
  });
});

describe('height and direction', () => {
  it('heights lie between the pixel centres', () => {
    const at = raster((e, n) => 2000 + 0.5 * e + 0.2 * n);
    expect(bilinear(at, 123, -77)).toBeCloseTo(2000 + 61.5 - 15.4, 6);
  });

  it('gradient: how steep, and which way the slope faces (downhill)', () => {
    const north = gradient(raster((e, n) => 2000 - n * tan(35)), 100, 100);
    expect(north.slope).toBeCloseTo(35, 5);
    expect(Math.min(north.brg, 360 - north.brg)).toBeCloseTo(0, 5);
    expect(gradient(raster((e) => 2000 - e * tan(20)), 0, 0).brg).toBeCloseTo(90, 5);
  });

  it('gentle ground: the direction at the point, none when flat', () => {
    expect(faceAt(raster((e, n) => 2000 - (e + n) * tan(12)), 0, 0, false)).toBe(NE);
    expect(faceAt(raster((e) => 2000 - e * tan(3)), 0, 0, false)).toBe(-1);
  });

  it('steep ground: the direction of the steep slope the track touches, not of the shelf it runs on', () => {
    // a shelf that dips gently east; its edge, with a 45° slope facing south below it, is 8 m from the track
    const shelf = raster((e, n) => 2500 - e * tan(8) + (n < 0 ? n * tan(45) : 0));
    expect(faceAt(shelf, 0, 8, false)).toBe(SE); // the point itself: between the two
    expect(faceAt(shelf, 0, 8, true)).toBe(S);
  });

  it('a crest with steep ground on both sides has no direction (rated as any)', () => {
    const crest = raster((e) => 2800 - Math.abs(e) * tan(45));
    expect(faceAt(crest, 0, 0, true)).toBe(-1);
    expect(faceAt(crest, 40, 0, true)).toBe(E);
  });

  it('refuses to guess where the model has no height', () => {
    expect(() => bilinear(() => NaN, 0, 0)).toThrow(/no height/);
  });

  it('a track: whole metres; one gentle flicker is smoothed, a steep sample keeps its own direction', () => {
    const north = raster((e, n) => 2000 - n * tan(33));
    expect(trackHeights(north, [[0, 0], [0, -30], [0, -60]], [0, 1, 1])).toEqual({ el: [2000, 2019, 2039], asp: [N, N, N] });
    // north-facing, but the ground around the middle sample faces south-east
    const at = raster((e, n) => (Math.abs(e - 300) < 60 ? 2000 + (n - (e - 300)) * tan(30) : 2000 - n * tan(20)));
    const pts = [[100, 0], [300, 0], [500, 0]];
    expect(trackHeights(at, pts, [0, 0, 0]).asp).toEqual([N, N, N]);
    expect(trackHeights(at, pts, [0, 1, 0]).asp).toEqual([N, SE, N]);
  });
});

describe('the committed tours', () => {
  const read = (id) => JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/tours', `${id}.json`), 'utf8'));

  it('Poncione Cavagnolo climbs to its summit, over a south-facing last step', () => {
    const t = read('st-107');
    const n = t.el.length;
    expect(Math.abs(t.el[n - 1] - 2820)).toBeLessThanOrEqual(15); // was 2759
    for (let i = n - 8; i < n; i++) expect(t.el[i]).toBeGreaterThan(t.el[i - 1]); // was 21 m down
    expect(t.asp[n - 2]).toBe(S); // was west
  });

  it('tracks reach the height SAC gives for the summit', () => {
    const { tours } = JSON.parse(fs.readFileSync(path.join(ROOT, 'src/data/tours-index.full.json'), 'utf8'));
    const off = tours
      .filter((t) => t.d) // SAC routes: their summit height does not come from the track
      .map((t) => {
        const d = read(t.id);
        return Math.abs(d.el[d.lat.findIndex((la, i) => la === t.lat && d.lon[i] === t.lon)] - t.el);
      })
      .sort((a, b) => a - b);
    expect(off[off.length >> 1]).toBeLessThanOrEqual(8); // half of the tours; was 46
  });
});
