import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cellBounds, cellCenter, mercY } from '../snowmap-image';
import {
  ELEV_ZOOM,
  cellTilePixels,
  meanHeight,
  pointInPolygon,
  pointInRing,
  regionAt,
  roundHeight,
  terrariumHeight,
  tilePixel,
} from '../snowmap-probe';

const square = (x0: number, y0: number, x1: number, y1: number) => [
  [x0, y0],
  [x1, y0],
  [x1, y1],
  [x0, y1],
  [x0, y0],
];

describe('region of a point', () => {
  const fc: GeoJSON.FeatureCollection = {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties: { id: 'CH-A' },
        // a square with a hole in the middle
        geometry: { type: 'Polygon', coordinates: [square(0, 0, 4, 4), square(1, 1, 3, 3)] },
      },
      {
        type: 'Feature',
        properties: { id: 'CH-B' },
        geometry: { type: 'MultiPolygon', coordinates: [[square(10, 0, 11, 1)], [square(1.5, 1.5, 2.5, 2.5)]] },
      },
      { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [square(20, 0, 21, 1)] } },
    ],
  };

  it('casts rays inside rings and polygons with holes', () => {
    expect(pointInRing(2, 2, square(0, 0, 4, 4))).toBe(true);
    expect(pointInRing(5, 2, square(0, 0, 4, 4))).toBe(false);
    expect(pointInPolygon(0.5, 0.5, [square(0, 0, 4, 4), square(1, 1, 3, 3)])).toBe(true);
    expect(pointInPolygon(1.2, 1.2, [square(0, 0, 4, 4), square(1, 1, 3, 3)])).toBe(false);
    expect(pointInPolygon(1, 1, [])).toBe(false);
  });

  it('finds the region holding the point (multi-polygons, holes), null outside or without an id', () => {
    expect(regionAt(fc, 0.5, 3.5)).toBe('CH-A');
    expect(regionAt(fc, 2, 2)).toBe('CH-B'); // in A's hole, inside B's second part
    expect(regionAt(fc, 1.2, 1.2)).toBeNull(); // in A's hole, outside B
    expect(regionAt(fc, 10.5, 0.5)).toBe('CH-B');
    expect(regionAt(fc, 20.5, 0.5)).toBeNull();
    expect(regionAt(null, 1, 1)).toBeNull();
  });

  it('works on the real SLF regions file', () => {
    const real = JSON.parse(
      readFileSync(path.join(process.cwd(), 'public', 'data', 'regions.geojson'), 'utf8'),
    ) as GeoJSON.FeatureCollection;
    const davos = regionAt(real, 9.836, 46.8);
    expect(davos).toMatch(/^CH-\d{4}$/);
    expect(regionAt(real, 7.45, 46.95)).toMatch(/^CH-\d{4}$/); // Bern: lowlands are SLF regions too
    expect(regionAt(real, 2.35, 48.85)).toBeNull(); // Paris
  });
});

describe('terrain height of a pixel', () => {
  it('decodes terrarium pixels', () => {
    expect(terrariumHeight(128, 0, 0)).toBe(0);
    // 2400 m = 32768 + 2400 = 35168 = 137·256 + 96
    expect(terrariumHeight(137, 96, 0)).toBe(2400);
    expect(terrariumHeight(137, 96, 128)).toBe(2400.5);
  });

  it('finds the z10 tile and pixel of a point', () => {
    // Davos (9.836, 46.75): x = (9.836 + 180) / 360 · 1024 = 539.98; y = (½ − mercY / 2πR) · 1024 = 361.18
    const t = tilePixel(9.836, 46.75, ELEV_ZOOM);
    expect(t.x).toBe(539);
    expect(t.y).toBe(361);
    expect(t.px).toBe(Math.floor(0.9779555 * 256));
    const fy = (0.5 - mercY(46.75) / (2 * Math.PI * 6378137)) * 1024;
    expect(t.py).toBe(Math.floor((fy - 361) * 256));
    expect(t.px).toBeGreaterThanOrEqual(0);
    expect(t.px).toBeLessThan(256);
    expect(t.py).toBeGreaterThanOrEqual(0);
    expect(t.py).toBeLessThan(256);
    expect(tilePixel(0, 0, 1)).toEqual({ x: 1, y: 1, px: 0, py: 0 });
  });

  it('takes every z10 terrain pixel whose centre lies in the grid pixel, like the grid builder', () => {
    // a real-size pixel: 1450 m Mercator squares, as in src/data/snowgrid
    const R = 6378137;
    const lonOf = (x: number) => (x / R) * (180 / Math.PI);
    const latOf = (y: number) => (2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * (180 / Math.PI);
    const x0 = 655400;
    const y0 = 6084200;
    const g = { w: 4, h: 3, bbox: [lonOf(x0), latOf(y0 - 3 * 1450), lonOf(x0 + 4 * 1450), latOf(y0)] as [number, number, number, number] };
    const px = cellTilePixels(g, 1, 1);
    // z10 terrain pixels are 152.87 m (Mercator): ~9.5 × 9.5 of them per grid pixel
    expect(px.length).toBeGreaterThanOrEqual(81);
    expect(px.length).toBeLessThanOrEqual(100);
    const [w, s, e, n] = cellBounds(g, 1, 1);
    const world = 256 * 1024;
    for (const t of px) {
      expect(t.px).toBeGreaterThanOrEqual(0);
      expect(t.px).toBeLessThan(256);
      // the pixel's centre, back in degrees, lies in the grid pixel
      const lon = ((t.x * 256 + t.px + 0.5) / world) * 360 - 180;
      const yM = (0.5 - (t.y * 256 + t.py + 0.5) / world) * 2 * Math.PI * R;
      expect(lon).toBeGreaterThanOrEqual(w);
      expect(lon).toBeLessThan(e);
      expect(mercY(s)).toBeLessThan(yM);
      expect(yM).toBeLessThanOrEqual(mercY(n));
    }
    // neighbours share no terrain pixel
    const key = (t: { x: number; y: number; px: number; py: number }) => `${t.x}/${t.y}/${t.px}/${t.py}`;
    const mine = new Set(px.map(key));
    for (const [c, r] of [[0, 1], [2, 1], [1, 0], [1, 2]]) {
      for (const t of cellTilePixels(g, c, r)) expect(mine.has(key(t))).toBe(false);
    }
    // the tile and pixel of the cell centre agree with tilePixel
    const [clon, clat] = cellCenter(g, 1, 1);
    const c = tilePixel(clon, clat, ELEV_ZOOM);
    expect(px.some((t) => t.x === c.x && t.y === c.y && Math.abs(t.px - c.px) <= 1 && Math.abs(t.py - c.py) <= 1)).toBe(true);
  });

  it('averages the known heights and rounds to 100 m', () => {
    expect(meanHeight([2300, null, 2500])).toBe(2400);
    expect(meanHeight([null, NaN])).toBeNull();
    expect(roundHeight(2449)).toBe(2400);
    expect(roundHeight(2451)).toBe(2500);
  });
});
