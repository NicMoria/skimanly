import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { NO_CELL, NO_DATA, NO_ELEV, readSnowGrid, type SnowGrid } from '../snowgrid';
import {
  GRID_SPEC,
  NO_CELL as BUILD_NO_CELL,
  NO_DATA as BUILD_NO_DATA,
  NO_ELEV as BUILD_NO_ELEV,
  decodePng,
  gridGeometry,
  iconCellCentres,
  latOf,
  lonOf,
  mercX,
  mercY,
  nearestCells,
  pointInPolygon,
  regionIndexer,
  terrariumHeights,
} from '../../../../scripts/build-snow-grid.mjs';

// ─────────────────────────── the committed grid (src/data/snowgrid) ───────────────────────────

const R = 6378137;
const D2R = Math.PI / 180;

/** Pixel index of (lat, lon) in the grid, computed here from the documented geometry (not the builder's helpers). */
function pixelIndex(g: SnowGrid, lat: number, lon: number): number {
  const { x0, y0, px, w, h } = g.meta;
  const x = R * lon * D2R;
  const y = R * Math.log(Math.tan(Math.PI / 4 + (lat * D2R) / 2));
  const col = Math.floor((x - x0) / px);
  const row = Math.floor((y0 - y) / px);
  expect(col >= 0 && col < w && row >= 0 && row < h).toBe(true);
  return row * w + col;
}

describe('snow grid (committed)', () => {
  let g: SnowGrid;
  beforeAll(() => {
    g = readSnowGrid();
  });

  it('has the documented geometry, the builder spec and consistent corners', () => {
    const { meta } = g;
    expect(meta.version).toBe(1);
    expect(meta.crs).toBe('EPSG:3857');
    expect(meta.px).toBe(GRID_SPEC.px);
    expect(Number.isInteger(meta.x0 / meta.px)).toBe(true);
    expect(Number.isInteger(meta.y0 / meta.px)).toBe(true);
    // Exactly what the builder makes of its spec (lon 5.90–10.55, lat 45.78–47.86, snapped outward to whole pixels).
    const geo = gridGeometry(GRID_SPEC);
    expect([meta.x0, meta.y0, meta.w, meta.h]).toEqual([geo.x0, geo.y0, geo.w, geo.h]);
    expect(meta.w).toBeGreaterThan(340);
    expect(meta.w).toBeLessThan(380);
    expect(meta.h).toBeGreaterThan(220);
    expect(meta.h).toBeLessThan(250);
    const [west, south, east, north] = meta.bbox;
    expect(west).toBeCloseTo(lonOf(meta.x0), 6);
    expect(east).toBeCloseTo(lonOf(meta.x0 + meta.w * meta.px), 6);
    expect(north).toBeCloseTo(latOf(meta.y0), 6);
    expect(south).toBeCloseTo(latOf(meta.y0 - meta.h * meta.px), 6);
    // Covers the spec area, and by less than one pixel more on each side.
    expect(west).toBeLessThanOrEqual(GRID_SPEC.west);
    expect(east).toBeGreaterThanOrEqual(GRID_SPEC.east);
    expect(south).toBeLessThanOrEqual(GRID_SPEC.south);
    expect(north).toBeGreaterThanOrEqual(GRID_SPEC.north);
    expect(mercX(GRID_SPEC.west) - meta.x0).toBeLessThan(meta.px);
    expect(meta.y0 - mercY(GRID_SPEC.north)).toBeLessThan(meta.px);
    expect(meta.built).toMatch(/^\d{4}-\d{2}-\d{2}/);
  });

  it('lists exactly the SLF regions of public/data/regions.geojson', () => {
    const geojson = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'public', 'data', 'regions.geojson'), 'utf8'));
    const ids: string[] = geojson.features.map((f: { properties: { id: string } }) => f.properties.id);
    expect(g.meta.regions.length).toBeLessThanOrEqual(255);
    expect(new Set(g.meta.regions).size).toBe(g.meta.regions.length);
    expect([...g.meta.regions].sort()).toEqual([...ids].sort());
    for (const id of g.meta.regions) expect(id).toMatch(/^CH-\d{4}$/);
  });

  it('records each model grid (uuid, cells)', () => {
    const { models } = g.meta;
    for (const m of ['icon-ch1', 'icon-ch2'] as const) {
      expect(models[m].uuid).toMatch(/^[0-9a-f]{32}$/);
      expect(Number.isInteger(models[m].cells)).toBe(true);
      expect(models[m].cells).toBeGreaterThan(100_000);
    }
    expect(models['icon-ch1'].uuid).not.toBe(models['icon-ch2'].uuid);
    // ICON-CH1 (~1 km) has about four times the cells of ICON-CH2 (~2 km): a swap would show here.
    expect(models['icon-ch1'].cells / models['icon-ch2'].cells).toBeGreaterThan(3.5);
  });

  it('marks outside pixels in every file and keeps inside values in range', () => {
    const { meta, region, elev, lookup } = g;
    const n = meta.w * meta.h;
    const ch1 = lookup['icon-ch1'];
    const ch2 = lookup['icon-ch2'];
    const perRegion = new Uint32Array(meta.regions.length);
    const cells1 = new Set<number>();
    const cells2 = new Set<number>();
    let inside = 0;
    let problems = 0;
    for (let i = 0; i < n; i++) {
      const out = region[i] === NO_DATA;
      if (out !== (elev[i] === NO_ELEV) || out !== (ch1[i] === NO_CELL) || out !== (ch2[i] === NO_CELL)) problems++;
      if (out) continue;
      inside++;
      if (region[i] >= meta.regions.length) problems++;
      else perRegion[region[i]]++;
      // Switzerland runs from 193 m (Lago Maggiore) to 4634 m; a 1 km mean stays well inside.
      if (elev[i] < 150 || elev[i] > 4700) problems++;
      if (ch1[i] >= meta.models['icon-ch1'].cells || ch2[i] >= meta.models['icon-ch2'].cells) problems++;
      cells1.add(ch1[i]);
      cells2.add(ch2[i]);
    }
    expect(problems).toBe(0);
    // Switzerland + Liechtenstein ≈ 41,400 km²; a pixel is ≈ 1 km² on the ground.
    expect(inside).toBeGreaterThan(38_000);
    expect(inside).toBeLessThan(46_000);
    expect([...perRegion].filter((c) => c === 0)).toEqual([]);
    // ICON-CH1 cells (≈ 1 km²) mostly differ from pixel to pixel; ICON-CH2 cells (≈ 4 km²) are shared by a few.
    expect(cells1.size).toBeGreaterThan(0.7 * inside);
    expect(cells2.size).toBeGreaterThan(0.15 * inside);
    expect(cells1.size).toBeGreaterThan(2 * cells2.size);
  });

  it('places regions where the polygons are', () => {
    const geojson = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'public', 'data', 'regions.geojson'), 'utf8'));
    const indexer = regionIndexer(geojson.features);
    const { meta, region } = g;
    let checked = 0;
    let mismatched = 0;
    for (let i = 0; i < meta.w * meta.h; i += 37) {
      const col = i % meta.w;
      const row = Math.floor(i / meta.w);
      const lon = lonOf(meta.x0 + (col + 0.5) * meta.px);
      const lat = latOf(meta.y0 - (row + 0.5) * meta.px);
      const k = indexer.find(lon, lat);
      const expected = k < 0 ? 'outside' : geojson.features[k].properties.id;
      const got = region[i] === NO_DATA ? 'outside' : meta.regions[region[i]];
      if (expected !== got) mismatched++;
      checked++;
    }
    expect(checked).toBeGreaterThan(2000);
    expect(mismatched).toBe(0);
  });

  it('has sensible values at known places', () => {
    const at = (lat: number, lon: number) => {
      const i = pixelIndex(g, lat, lon);
      return {
        region: g.region[i] === NO_DATA ? null : g.meta.regions[g.region[i]],
        elev: g.elev[i],
        ch1: g.lookup['icon-ch1'][i],
        ch2: g.lookup['icon-ch2'][i],
      };
    };
    const wfj = at(46.8295, 9.8094); // Weissfluhjoch above Davos, 2540 m
    expect(wfj.region).toBe('CH-5123');
    expect(wfj.elev).toBeGreaterThanOrEqual(2400);
    expect(wfj.elev).toBeLessThanOrEqual(2700);
    const zermatt = at(46.02, 7.75); // village 1610 m in a steep valley
    expect(zermatt.region).not.toBeNull();
    expect(zermatt.elev).toBeGreaterThanOrEqual(1600);
    expect(zermatt.elev).toBeLessThanOrEqual(2300);
    const bern = at(46.95, 7.45);
    expect(bern.region).not.toBeNull();
    expect(bern.elev).toBeGreaterThanOrEqual(500);
    expect(bern.elev).toBeLessThanOrEqual(600);
    // Outside Switzerland: the French half of Lake Geneva, Annecy (France), Lecco (Italy), Bludenz (Austria),
    // the Black Forest (Germany).
    for (const [lat, lon] of [
      [46.42, 6.55],
      [45.9, 6.13],
      [45.85, 9.39],
      [47.15, 9.82],
      [47.8, 7.8],
    ]) {
      expect(at(lat, lon)).toEqual({ region: null, elev: NO_ELEV, ch1: NO_CELL, ch2: NO_CELL });
    }
  });
});

// ─────────────────────────── builder pieces (pure, no network) ───────────────────────────

describe('build-snow-grid helpers', () => {
  it('uses the same sentinels as the server', () => {
    expect([BUILD_NO_DATA, BUILD_NO_ELEV, BUILD_NO_CELL]).toEqual([NO_DATA, NO_ELEV, NO_CELL]);
  });

  it('round-trips Web Mercator', () => {
    for (const [lat, lon] of [
      [45.78, 5.9],
      [47.86, 10.55],
      [46.8295, 9.8094],
    ]) {
      expect(latOf(mercY(lat))).toBeCloseTo(lat, 9);
      expect(lonOf(mercX(lon))).toBeCloseTo(lon, 9);
    }
  });

  // A PNG written here (filters applied by hand, CRCs by node:zlib) for the decoder to read back.
  function encodePng(width: number, height: number, channels: 3 | 4, data: Uint8Array, filters: number[]): Buffer {
    const stride = width * channels;
    const raw = Buffer.alloc(height * (stride + 1));
    for (let y = 0; y < height; y++) {
      const f = filters[y % filters.length];
      raw[y * (stride + 1)] = f;
      for (let x = 0; x < stride; x++) {
        const v = data[y * stride + x];
        const a = x >= channels ? data[y * stride + x - channels] : 0;
        const b = y > 0 ? data[(y - 1) * stride + x] : 0;
        const c = x >= channels && y > 0 ? data[(y - 1) * stride + x - channels] : 0;
        let pred = 0;
        if (f === 1) pred = a;
        else if (f === 2) pred = b;
        else if (f === 3) pred = (a + b) >> 1;
        else if (f === 4) {
          const pa = Math.abs(b - c);
          const pb = Math.abs(a - c);
          const pc = Math.abs(a + b - 2 * c);
          pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }
        raw[y * (stride + 1) + 1 + x] = (v - pred) & 0xff;
      }
    }
    const chunk = (type: string, body: Buffer) => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(body.length, 0);
      head.write(type, 4, 'latin1');
      const crc = Buffer.alloc(4);
      crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), body])), 0);
      return Buffer.concat([head, body, crc]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = channels === 3 ? 2 : 6;
    const z = zlib.deflateSync(raw);
    return Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      chunk('IHDR', ihdr),
      chunk('tEXt', Buffer.from('Comment\0test', 'latin1')),
      chunk('IDAT', z.subarray(0, 10)), // image data split over two chunks
      chunk('IDAT', z.subarray(10)),
      chunk('IEND', Buffer.alloc(0)),
    ]);
  }

  function noise(n: number, seed: number): Uint8Array {
    const out = new Uint8Array(n);
    let s = seed;
    for (let i = 0; i < n; i++) {
      s = (s * 1103515245 + 12345) % 2147483648;
      // Smooth-ish ramps plus noise, so every predictor sees both small and wrapping differences.
      out[i] = ((i * 7) % 251) ^ (s >> 23);
    }
    return out;
  }

  it('decodes 8-bit RGB and RGBA PNGs with every filter type', () => {
    for (const channels of [3, 4] as const) {
      const width = 13;
      const height = 10;
      const data = noise(width * height * channels, channels);
      const png = decodePng(encodePng(width, height, channels, data, [0, 1, 2, 3, 4]));
      expect(png.width).toBe(width);
      expect(png.height).toBe(height);
      expect(png.channels).toBe(channels);
      expect(Buffer.from(png.data).equals(Buffer.from(data))).toBe(true);
    }
  });

  it('rejects broken or unsupported PNGs', () => {
    const data = noise(4 * 4 * 3, 9);
    const good = encodePng(4, 4, 3, data, [4]);
    const badCrc = Buffer.from(good);
    badCrc[20] ^= 0xff; // IHDR's height
    expect(() => decodePng(badCrc)).toThrow(/CRC/);
    expect(() => decodePng(Buffer.from('not a png at all'))).toThrow(/signature/);
    const palette = Buffer.from(good);
    palette[25] = 3; // colour type: palette (CRC then fails first, so fix it)
    palette.writeUInt32BE(zlib.crc32(palette.subarray(12, 29)), 29);
    expect(() => decodePng(palette)).toThrow(/8-bit RGB\/RGBA/);
  });

  it('reads terrarium heights', () => {
    const png = { width: 3, height: 1, channels: 3, data: new Uint8Array([128, 0, 0, 129, 2, 128, 127, 255, 0]) };
    expect([...terrariumHeights(png)]).toEqual([0, 258.5, -1]);
  });

  it('respects holes and multipolygons', () => {
    const square = (x0: number, y0: number, s: number) => [
      [x0, y0],
      [x0 + s, y0],
      [x0 + s, y0 + s],
      [x0, y0 + s],
      [x0, y0],
    ];
    const withHole = [square(0, 0, 10), square(4, 4, 2)];
    expect(pointInPolygon(1, 1, withHole)).toBe(true);
    expect(pointInPolygon(5, 5, withHole)).toBe(false);
    expect(pointInPolygon(11, 5, withHole)).toBe(false);
    const idx = regionIndexer([
      { properties: { id: 'A' }, geometry: { type: 'MultiPolygon', coordinates: [withHole, [square(20, 0, 5)]] } },
      { properties: { id: 'B' }, geometry: { type: 'Polygon', coordinates: [square(4, 4, 2)] } },
    ]);
    expect(idx.find(1, 1)).toBe(0);
    expect(idx.find(22, 2)).toBe(0);
    expect(idx.find(5, 5)).toBe(1); // in A's hole, which is B
    expect(idx.find(15, 5)).toBe(-1);
  });

  // A GRIB2 message on an unstructured grid (3.101) with simple packing (5.0), as MeteoSwiss writes them.
  function gribMessage(category: number, number: number, values: number[], bits: number, ref: number, E: number, uuid: string): Buffer {
    const n = values.length;
    const sec1 = Buffer.alloc(21);
    sec1.writeUInt32BE(21, 0);
    sec1[4] = 1;
    const sec3 = Buffer.alloc(35);
    sec3.writeUInt32BE(35, 0);
    sec3[4] = 3;
    sec3.writeUInt32BE(n, 6);
    sec3.writeUInt16BE(101, 12);
    sec3[14] = 6;
    sec3.writeUIntBE(1, 15, 3);
    sec3[18] = 1;
    Buffer.from(uuid, 'hex').copy(sec3, 19);
    const sec4 = Buffer.alloc(34);
    sec4.writeUInt32BE(34, 0);
    sec4[4] = 4;
    sec4[9] = category;
    sec4[10] = number;
    const sec5 = Buffer.alloc(21);
    sec5.writeUInt32BE(21, 0);
    sec5[4] = 5;
    sec5.writeUInt32BE(n, 5);
    sec5.writeUInt16BE(0, 9);
    sec5.writeFloatBE(ref, 11);
    sec5.writeUInt16BE(E < 0 ? 0x8000 | -E : E, 15);
    sec5.writeUInt16BE(0, 17);
    sec5[19] = bits;
    const sec6 = Buffer.from([0, 0, 0, 6, 6, 255]);
    const data = Buffer.alloc(Math.ceil((n * bits) / 8));
    let bit = 0;
    for (const v of values) {
      const x = Math.round((v - ref) / 2 ** E);
      for (let k = bits - 1; k >= 0; k--, bit++) if ((x >> k) & 1) data[bit >> 3] |= 0x80 >> (bit & 7);
    }
    const sec7 = Buffer.concat([Buffer.alloc(5), data]);
    sec7.writeUInt32BE(sec7.length, 0);
    sec7[4] = 7;
    const body = Buffer.concat([sec1, sec3, sec4, sec5, sec6, sec7, Buffer.from('7777')]);
    const sec0 = Buffer.alloc(16);
    sec0.write('GRIB', 0, 'latin1');
    sec0[6] = 0;
    sec0[7] = 2;
    sec0.writeBigUInt64BE(BigInt(16 + body.length), 8);
    return Buffer.concat([sec0, body]);
  }

  it('reads CLAT/CLON (degrees or radians, 16-bit or other widths) from horizontal constants', () => {
    const uuid = '17643da2574959b644d254a3cd6e2bc0';
    const lat = [46.5, 46.75, 47.0, 45.9];
    const lon = [7.0, 8.5, 9.75, 10.25];
    const file = Buffer.concat([
      gribMessage(3, 6, [500, 1500, 2500, 3500], 16, 0, 0, uuid), // HSURF: ignored
      gribMessage(191, 2, lon, 12, 6, -6, uuid),
      gribMessage(191, 1, lat, 16, 45, -12, uuid),
    ]);
    const deg = iconCellCentres(file);
    expect(deg.uuid).toBe(uuid);
    expect(deg.cells).toBe(4);
    lat.forEach((v, i) => expect(deg.lat[i]).toBeCloseTo(v, 3));
    lon.forEach((v, i) => expect(deg.lon[i]).toBeCloseTo(v, 1));

    const rad = iconCellCentres(
      Buffer.concat([
        gribMessage(191, 1, lat.map((v) => v * D2R), 16, 0.78, -19, uuid),
        gribMessage(191, 2, lon.map((v) => v * D2R), 16, 0.1, -19, uuid),
      ]),
    );
    lat.forEach((v, i) => expect(rad.lat[i]).toBeCloseTo(v, 3));
    lon.forEach((v, i) => expect(rad.lon[i]).toBeCloseTo(v, 3));

    expect(() => iconCellCentres(gribMessage(191, 1, lat, 16, 45, -12, uuid))).toThrow(/CLON/);
  });

  it('finds the nearest cell centre exactly', () => {
    const geo = gridGeometry({ west: 7.0, south: 46.0, east: 7.2, north: 46.12, px: 1450 });
    const inside = new Uint8Array(geo.w * geo.h).fill(1);
    inside[0] = 0;
    let s = 7;
    const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
    const lat: number[] = [];
    const lon: number[] = [];
    for (let i = 0; i < 300; i++) {
      lat.push(45.95 + rnd() * 0.25);
      lon.push(6.95 + rnd() * 0.32);
    }
    lat.push(10); // far away cells never win
    lon.push(10);
    const got = nearestCells(geo, inside, Float64Array.from(lat), Float64Array.from(lon));
    expect(got[0]).toBe(NO_CELL);
    for (let i = 1; i < geo.w * geo.h; i++) {
      const x = geo.x0 + ((i % geo.w) + 0.5) * geo.px;
      const y = geo.y0 - (Math.floor(i / geo.w) + 0.5) * geo.px;
      let best = -1;
      let bestD = Infinity;
      for (let c = 0; c < lat.length; c++) {
        const d = (mercX(lon[c]) - x) ** 2 + (mercY(lat[c]) - y) ** 2;
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      expect(got[i]).toBe(best);
    }
  });
});
