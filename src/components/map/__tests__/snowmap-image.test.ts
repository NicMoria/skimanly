import { describe, expect, it } from 'vitest';
import { NEW_SNOW_COLORS, SNOW_DEPTH_COLORS } from '../colors';
import type { SnowMapGrid } from '@/lib/types';
import {
  GRID_NO_DATA,
  GRID_UPSAMPLE,
  NEW_SNOW_NO_VALUE_ALPHA,
  NEW_SNOW_NO_VALUE_COLOR,
  NO_VALUE_COLOR,
  SNOW_GRID_OPACITY,
  cellBounds,
  cellCenter,
  cmColor,
  cmSwatch,
  decodeBase64,
  gridByteColor,
  gridBytes,
  gridCell,
  gridClass,
  gridCm,
  gridCorners,
  gridHasMissing,
  gridImageUrl,
  gridMaxByte,
  gridNoValue,
  gridRgba,
  gridUpsample,
  gridValueAt,
  isForecastLayer,
  isNewSnowLayer,
  isPastLayer,
  latOfY,
  layerColors,
  layerSwatches,
  lonOfX,
  mercX,
  mercY,
  noValuePixel,
  noValueSwatch,
  overWhite,
  smoothValue,
} from '../snowmap-image';
import { BBOX, b64, makeGrid } from './snowmap-fixtures';

const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};

describe('base64 values', () => {
  it('decodes standard base64, with or without padding, ignoring whitespace', () => {
    expect([...decodeBase64('AAEC/w==')]).toEqual([0, 1, 2, 255]);
    expect([...decodeBase64('AAEC/w')]).toEqual([0, 1, 2, 255]);
    expect([...decodeBase64('AAEC\n/w==')]).toEqual([0, 1, 2, 255]);
    expect([...decodeBase64(b64([7, 254, 255, 0, 128]))]).toEqual([7, 254, 255, 0, 128]);
    expect(decodeBase64('')).toHaveLength(0);
    expect(() => decodeBase64('not base64!')).toThrow();
  });

  it('needs exactly w·h bytes', () => {
    const g = makeGrid('depth', new Array(12).fill(0));
    expect(gridBytes(g)).toHaveLength(12);
    expect(gridBytes(g)).toBe(gridBytes(g)); // decoded once per grid
    expect(() => gridBytes(makeGrid('depth', new Array(11).fill(0)))).toThrow(/11 values for 4×3/);
    expect(() => gridBytes(makeGrid('depth', new Array(13).fill(0)))).toThrow();
  });
});

describe('classing', () => {
  it('knows the layer kinds', () => {
    expect(isNewSnowLayer('depth')).toBe(false);
    for (const l of ['past24', 'past72', 'next24', 'next48'] as const) expect(isNewSnowLayer(l)).toBe(true);
    expect(['past24', 'past72'].every((l) => isPastLayer(l as never))).toBe(true);
    expect(isPastLayer('next24')).toBe(false);
    expect(isForecastLayer('next48')).toBe(true);
    expect(isForecastLayer('depth')).toBe(false);
  });

  it('turns a byte into cm by the unit; 255 is no data', () => {
    expect(gridCm(0, 2)).toBe(0);
    expect(gridCm(13, 2)).toBe(26);
    expect(gridCm(254, 2)).toBe(508);
    expect(gridCm(37, 1)).toBe(37);
    expect(gridCm(GRID_NO_DATA, 2)).toBeNull();
    expect(gridCm(GRID_NO_DATA, 1)).toBeNull();
  });

  it('depth (unit 2 cm): the depth classes, nothing drawn under 1 cm or without data', () => {
    const cases: [byte: number, cls: number][] = [
      [0, 0],
      [1, 1], // 2 cm
      [12, 1], // 24 cm
      [13, 2], // 26 cm
      [24, 2], // 48 cm
      [25, 3], // 50 cm
      [50, 4], // 100 cm
      [75, 5], // 150 cm
      [99, 5], // 198 cm
      [100, 6], // 200 cm
      [254, 6], // 508 cm
    ];
    for (const [byte, cls] of cases) {
      expect(gridClass('depth', gridCm(byte, 2)!), `byte ${byte}`).toBe(cls);
      expect(gridByteColor('depth', byte, 2), `byte ${byte}`).toBe(cls ? SNOW_DEPTH_COLORS[cls] : null);
    }
    expect(gridByteColor('depth', GRID_NO_DATA, 2)).toBeNull();
  });

  it('new snow (unit 1 cm): the new-snow classes, nothing drawn under 1 cm or without data', () => {
    const cases: [byte: number, cls: number][] = [
      [0, 0],
      [1, 1],
      [4, 1],
      [5, 2],
      [9, 2],
      [10, 3],
      [19, 3],
      [20, 4],
      [29, 4],
      [30, 5],
      [49, 5],
      [50, 6],
      [79, 6],
      [80, 7],
      [254, 7],
    ];
    for (const layer of ['past24', 'past72', 'next24', 'next48'] as const) {
      for (const [byte, cls] of cases) {
        expect(gridClass(layer, byte), `${layer} ${byte}`).toBe(cls);
        expect(gridByteColor(layer, byte, 1), `${layer} ${byte}`).toBe(cls ? NEW_SNOW_COLORS[cls - 1] : null);
      }
      expect(gridByteColor(layer, GRID_NO_DATA, 1)).toBeNull();
    }
  });

  it('has one colour per class, none for class 0', () => {
    expect(layerColors('depth')).toEqual(['', ...SNOW_DEPTH_COLORS.slice(1)]);
    expect(layerColors('next24')).toEqual(['', ...NEW_SNOW_COLORS]);
    expect(cmColor('depth', 0.4)).toBeNull();
    expect(cmColor('depth', 260)).toBe(SNOW_DEPTH_COLORS[6]);
    expect(cmColor('past24', 35)).toBe(NEW_SNOW_COLORS[4]);
    expect(cmColor('past24', NaN)).toBeNull();
  });

  it('paints opaque class colours and leaves no data / under 1 cm fully transparent', () => {
    // 4× per side; every value cell here has only no-data neighbours, so each draws its own class all over
    const k = GRID_UPSAMPLE;
    const cellPx = (px: Uint8ClampedArray, g: SnowMapGrid, col: number, row: number) => {
      const out = new Set<string>();
      for (let Y = row * k; Y < (row + 1) * k; Y++)
        for (let X = col * k; X < (col + 1) * k; X++) out.add(px.slice((Y * g.w * k + X) * 4, (Y * g.w * k + X) * 4 + 4).join(','));
      return [...out];
    };
    // row 0: 0 cm, no data, 100 cm, no data; row 1: no data; row 2: no data ×3, 2 cm
    const g = makeGrid('depth', [0, 255, 50, 255, 255, 255, 255, 255, 255, 255, 255, 1]);
    const px = gridRgba(g);
    expect(px).toHaveLength(4 * k * 3 * k * 4);
    expect(cellPx(px, g, 0, 0)).toEqual(['0,0,0,0']); // under 1 cm: nothing
    expect(cellPx(px, g, 1, 0)).toEqual(['0,0,0,0']); // no data: nothing
    expect(cellPx(px, g, 2, 0)).toEqual([[...rgb(SNOW_DEPTH_COLORS[4]), 255].join(',')]);
    expect(cellPx(px, g, 3, 2)).toEqual([[...rgb(SNOW_DEPTH_COLORS[1]), 255].join(',')]);
    const n = makeGrid('next24', [1, 255, 25, 255, 255, 255, 255, 255, 255, 255, 255, 80]);
    const npx = gridRgba(n);
    expect(cellPx(npx, n, 0, 0)).toEqual([[...rgb(NEW_SNOW_COLORS[0]), 255].join(',')]);
    expect(cellPx(npx, n, 2, 0)).toEqual([[...rgb(NEW_SNOW_COLORS[3]), 255].join(',')]);
    expect(cellPx(npx, n, 3, 2)).toEqual([[...rgb(NEW_SNOW_COLORS[6]), 255].join(',')]);
  });

  it('needs a canvas for the image (none on the server)', () => {
    expect(gridImageUrl(makeGrid('depth', new Array(12).fill(1)))).toBeNull();
  });
});

describe('geometry', () => {
  const g = makeGrid('past24', Array.from({ length: 12 }, (_, i) => i * 10)); // value = 10 × pixel index
  const [w, s, e, n] = BBOX;

  it('places the image on the grid’s corners (top left, top right, bottom right, bottom left)', () => {
    expect(gridCorners(g)).toEqual([
      [w, n],
      [e, n],
      [e, s],
      [w, s],
    ]);
  });

  it('round-trips Web Mercator', () => {
    for (const lon of [5.9, 7.5, 10.55]) expect(lonOfX(mercX(lon))).toBeCloseTo(lon, 9);
    for (const lat of [45.78, 46.8, 47.86]) expect(latOfY(mercY(lat))).toBeCloseTo(lat, 9);
  });

  it('finds every pixel from its centre, rows spaced in Mercator (not in latitude)', () => {
    for (let row = 0; row < g.h; row++) {
      for (let col = 0; col < g.w; col++) {
        const [lon, lat] = cellCenter(g, col, row);
        expect(gridCell(g, lon, lat)).toEqual({ col, row });
        // the value drawn there: the cell's own, blended a little towards its neighbours (never past them)
        const v = gridValueAt(g, lon, lat)!;
        expect(v).toMatchObject({ col, row, missing: false, capped: false });
        const near: number[] = [];
        for (let r = Math.max(0, row - 1); r <= Math.min(g.h - 1, row + 1); r++)
          for (let c = Math.max(0, col - 1); c <= Math.min(g.w - 1, col + 1); c++) near.push((r * g.w + c) * 10);
        expect(v.cm!).toBeGreaterThanOrEqual(Math.min(...near));
        expect(v.cm!).toBeLessThanOrEqual(Math.max(...near));
      }
    }
    // one pixel per cell (k = 1): exactly the cell's value
    for (let row = 0; row < g.h; row++)
      for (let col = 0; col < g.w; col++)
        expect(smoothValue(g, col, row, 1)).toEqual({ col, row, cm: (row * g.w + col) * 10, missing: false, capped: false });
    // the middle row is centred in Mercator: its centre lies north of the plain mid-latitude
    expect(cellCenter(g, 0, 1)[1]).toBeGreaterThan((s + n) / 2);
    const [, south, , north] = cellBounds(g, 0, 1);
    expect(mercY(north) - mercY(south)).toBeCloseTo((mercY(n) - mercY(s)) / 3, 3);
  });

  it('counts the west and north edges in, the east and south edges out', () => {
    expect(gridCell(g, w, n)).toEqual({ col: 0, row: 0 });
    expect(gridCell(g, e - 1e-9, s + 1e-9)).toEqual({ col: 3, row: 2 });
    expect(gridCell(g, e, 46.5)).toBeNull();
    expect(gridCell(g, 7.5, s)).toBeNull();
  });

  it('is null outside the grid or for a bad point', () => {
    expect(gridValueAt(g, w - 0.01, 46.5)).toBeNull();
    expect(gridValueAt(g, 7.5, n + 0.01)).toBeNull();
    expect(gridValueAt(g, NaN, 46.5)).toBeNull();
    expect(gridValueAt(g, 7.5, Infinity)).toBeNull();
  });

  it('gives no cm where the grid has no data', () => {
    const holes = makeGrid('depth', [255, 3, ...new Array(10).fill(255)]);
    const [lon, lat] = cellCenter(holes, 0, 0);
    expect(gridValueAt(holes, lon, lat)).toEqual({ col: 0, row: 0, cm: null, missing: false, capped: false });
    const [lon1, lat1] = cellCenter(holes, 1, 0);
    expect(gridValueAt(holes, lon1, lat1)?.cm).toBe(6);
  });
});

// ─────────────── inside Switzerland without a value (noValue) and the cap ───────────────

describe('no value and the cap', () => {
  // row 0: 4 cm, no value, 253 (cap), outside; row 1: no value ×4; row 2: outside
  const bytes = [4, 254, 253, 255, 254, 254, 254, 254, 255, 255, 255, 255];
  const g = makeGrid('past72', bytes, { noValue: 254 });

  it('knows the no-value byte only when the grid names it (older responses reserve only 255)', () => {
    expect(gridNoValue(g)).toBe(254);
    expect(gridMaxByte(g)).toBe(253);
    const old = makeGrid('past72', bytes);
    expect(gridNoValue(old)).toBeNull();
    expect(gridMaxByte(old)).toBe(254);
    expect(gridCm(254, 1)).toBe(254); // a value in an older response
    expect(gridCm(254, 1, 254)).toBeNull();
    expect(gridNoValue(makeGrid('past72', bytes, { noValue: 255 }))).toBeNull();
  });

  it('paints no-value cells a solid neutral grey (no per-pixel hatch), never like "under 1 cm" (transparent)', () => {
    const k = gridUpsample(g);
    const W = g.w * k;
    const px = gridRgba(g);
    const at = (X: number, Y: number) => [...px.slice((Y * W + X) * 4, (Y * W + X) * 4 + 4)];
    // new snow: the lighter grey, partly transparent (it doesn't weigh on the map)
    const grey = [...rgb(NEW_SNOW_NO_VALUE_COLOR), NEW_SNOW_NO_VALUE_ALPHA];
    expect(noValuePixel('past72')).toEqual({ color: NEW_SNOW_NO_VALUE_COLOR, alpha: NEW_SNOW_NO_VALUE_ALPHA });
    for (let Y = 0; Y < g.h * k; Y++)
      for (let X = 0; X < W; X++) {
        const own = bytes[Math.floor(Y / k) * g.w + Math.floor(X / k)];
        if (own === 254) expect(at(X, Y), `pixel ${X},${Y}`).toEqual(grey);
        else expect(at(X, Y), `pixel ${X},${Y}`).not.toEqual(grey);
        if (own === 255) expect(at(X, Y), `pixel ${X},${Y}`).toEqual([0, 0, 0, 0]); // outside: nothing
      }
    // every no-value pixel the same: it reads as an area at any zoom, whatever the resampling
    expect(bytes.filter((b) => b === 254).length).toBeGreaterThan(1);
    // the 4 cm cell has only no-value and no-data neighbours: its own class all over, nothing blended in
    for (let Y = 0; Y < k; Y++) for (let X = 0; X < k; X++) expect(at(X, Y)).toEqual([...rgb(NEW_SNOW_COLORS[0]), 255]);
    expect(gridHasMissing(g)).toBe(true);
    expect(gridHasMissing(makeGrid('past72', [4, 4, ...new Array(10).fill(255)], { noValue: 254 }))).toBe(false);
    // depth keeps the darker, opaque grey
    const d = makeGrid('depth', [254, ...new Array(11).fill(255)], { noValue: 254 });
    expect([...gridRgba(d).slice(0, 4)]).toEqual([...rgb(NO_VALUE_COLOR), 255]);
    expect(noValuePixel('depth')).toEqual({ color: NO_VALUE_COLOR, alpha: 255 });
    // the legend swatch is the grey as the map shows it (at the raster's opacity over white)
    expect(noValueSwatch('depth')).toBe(overWhite(NO_VALUE_COLOR));
    expect(noValueSwatch('past24')).toBe(overWhite(NEW_SNOW_NO_VALUE_COLOR, (SNOW_GRID_OPACITY * NEW_SNOW_NO_VALUE_ALPHA) / 255));
    expect(noValueSwatch('past24')).toBe('#bebebe');
    expect(noValueSwatch('next48')).toBe(noValueSwatch('past72'));
  });

  it('a tap there is "missing" (a card that says so), a capped value is "this or more"', () => {
    const v = (col: number, row: number) => gridValueAt(g, ...cellCenter(g, col, row));
    expect(v(1, 0)).toEqual({ col: 1, row: 0, cm: null, missing: true, capped: false });
    expect(v(2, 0)).toEqual({ col: 2, row: 0, cm: 253, missing: false, capped: true });
    expect(v(3, 0)).toEqual({ col: 3, row: 0, cm: null, missing: false, capped: false });
    const depth = makeGrid('depth', [253, ...new Array(11).fill(255)], { noValue: 254 });
    expect(gridValueAt(depth, ...cellCenter(depth, 0, 0))).toMatchObject({ cm: 506, capped: true });
  });
});

// ─────────────── legend colours = what the map shows ───────────────

describe('legend colours match the raster as drawn', () => {
  // OKLab distance: the nearest legend swatch to a colour on the map must be its own class.
  const lin = (c: number) => {
    c /= 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const oklab = (hex: string) => {
    const [r, g, b] = rgb(hex).map(lin);
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ];
  };
  const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const blend = (hex: string, alpha: number, bg: number) =>
    '#' + rgb(hex).map((c) => Math.round(alpha * c + (1 - alpha) * bg).toString(16).padStart(2, '0')).join('');

  it('blends over white', () => {
    expect(overWhite('#000000', 0.7)).toBe('#4d4d4d');
    expect(overWhite('#ffffff', 0.3)).toBe('#ffffff');
    expect(overWhite('#2d1d83')).toBe(blend('#2d1d83', SNOW_GRID_OPACITY, 255));
  });

  it('every class drawn at the raster opacity reads as its own class in the legend, never a lower one', () => {
    for (const layer of ['depth', 'past24', 'next48'] as const) {
      const drawn = layerColors(layer);
      const legend = layerSwatches(layer);
      expect(legend[0]).toBe('');
      for (let k = 1; k < drawn.length; k++) {
        expect(legend[k]).toBe(overWhite(drawn[k]));
        // on white, and on the light greys of the winter map (there it comes out darker: more snow, never less)
        for (const bg of [255, 235, 215]) {
          const seen = oklab(blend(drawn[k], SNOW_GRID_OPACITY, bg));
          let best = 1;
          for (let j = 1; j < legend.length; j++) if (dist(seen, oklab(legend[j])) < dist(seen, oklab(legend[best]))) best = j;
          expect(best, `${layer} class ${k} on ${bg}`).toBeGreaterThanOrEqual(k);
          if (bg === 255) expect(best, `${layer} class ${k}`).toBe(k);
        }
      }
    }
  });

  it('the card swatch is the legend swatch of the value’s class', () => {
    expect(cmSwatch('past24', 35)).toBe(layerSwatches('past24')[5]);
    expect(cmSwatch('depth', 120)).toBe(layerSwatches('depth')[4]);
    expect(cmSwatch('depth', 0.4)).toBeNull();
    expect(cmSwatch('next24', NaN)).toBeNull();
  });

  it('the no-value grey is neutral and far from every class of every layer, also on the map’s light greys', () => {
    const chroma = (hex: string) => Math.hypot(oklab(hex)[1], oklab(hex)[2]);
    for (const layer of ['depth', 'past24', 'past72', 'next24', 'next48'] as const) {
      const { color, alpha } = noValuePixel(layer);
      expect(chroma(color), layer).toBeLessThan(0.005);
      for (const bg of [255, 235]) {
        // as the map draws it: the pixel's own alpha times the raster's opacity
        const grey = oklab(blend(color, (SNOW_GRID_OPACITY * alpha) / 255, bg));
        for (const c of layerColors(layer).filter(Boolean)) {
          const cls = oklab(blend(c, SNOW_GRID_OPACITY, bg));
          expect(dist(grey, cls), `${layer} ${c} on ${bg}`).toBeGreaterThan(0.08);
        }
        // and clearly not "nothing drawn" (the white map)
        expect(dist(grey, oklab(blend('#ffffff', 1, bg))), `${layer} white ${bg}`).toBeGreaterThan(0.15);
      }
    }
    // the swatch is that grey over white
    expect(noValueSwatch('past24')).toBe(blend(NEW_SNOW_NO_VALUE_COLOR, (SNOW_GRID_OPACITY * NEW_SNOW_NO_VALUE_ALPHA) / 255, 255));
  });
});

// ─────────────── the smooth 4× image ───────────────

describe('the smooth image (4× per side, values blended, then classed)', () => {
  /** The image pixel (X, Y)'s centre as lon/lat (Web Mercator, like the image source). */
  const pixelCenter = (g: SnowMapGrid, k: number, X: number, Y: number): [number, number] => {
    const [w, s, e, n] = g.bbox;
    const x = mercX(w) + ((X + 0.5) / (g.w * k)) * (mercX(e) - mercX(w));
    const y = mercY(n) - ((Y + 0.5) / (g.h * k)) * (mercY(n) - mercY(s));
    return [lonOfX(x), latOfY(y)];
  };
  /** What the image pixel must be for a smoothValue: class colour, the layer's grey, or nothing. */
  const expected = (g: SnowMapGrid, v: ReturnType<typeof smoothValue>): number[] => {
    if (!v) return [0, 0, 0, 0];
    if (v.missing) {
      const { color, alpha } = noValuePixel(g.layer);
      return [...rgb(color), alpha];
    }
    const c = cmColor(g.layer, Math.round(v.cm!));
    return c ? [...rgb(c), 255] : [0, 0, 0, 0];
  };
  // 7 × 5 cells: values, no data (255) and no value (254) mixed, some at the cap (253)
  const BYTES = [
    255, 255, 3, 40, 41, 255, 255,
    255, 12, 25, 254, 90, 120, 255,
    0, 1, 254, 254, 253, 200, 60,
    255, 7, 30, 75, 100, 253, 255,
    255, 255, 255, 50, 255, 255, 255,
  ];
  const grids = [
    makeGrid('depth', BYTES, { w: 7, h: 5, noValue: 254 }),
    makeGrid('past24', BYTES, { w: 7, h: 5, noValue: 254 }),
    makeGrid('next48', BYTES, { w: 7, h: 5 }), // an older response: 254 is a value
  ];

  it('(1) draws every pixel in the class of its smoothValue, and the tap card reads that same value there', () => {
    for (const g of grids) {
      const k = gridUpsample(g);
      expect(k).toBe(GRID_UPSAMPLE);
      const W = g.w * k;
      const px = gridRgba(g);
      expect(px).toHaveLength(W * g.h * k * 4);
      for (let Y = 0; Y < g.h * k; Y++)
        for (let X = 0; X < W; X++) {
          const v = smoothValue(g, X, Y, k);
          const what = `${g.layer} pixel ${X},${Y}`;
          expect([...px.slice((Y * W + X) * 4, (Y * W + X) * 4 + 4)], what).toEqual(expected(g, v));
          const tap = gridValueAt(g, ...pixelCenter(g, k, X, Y));
          expect(tap, what).not.toBeNull();
          if (v) expect(tap, what).toEqual(v);
          // nothing drawn (outside Switzerland): the tap card has nothing either
          else expect(tap, what).toMatchObject({ col: Math.floor(X / k), row: Math.floor(Y / k), cm: null, missing: false });
          // the card's swatch is the class the finger is on
          if (v?.cm != null && v.cm >= 0.5) expect(cmColor(g.layer, tap!.cm!)).toBe(cmColor(g.layer, Math.round(v.cm)));
        }
    }
  });

  it('(2) never leaves the range of the cells it blends, never blends in a no-data or no-value cell', () => {
    for (const g of grids) {
      const k = gridUpsample(g);
      const nv = gridNoValue(g);
      const maxByte = gridMaxByte(g);
      for (let Y = 0; Y < g.h * k; Y++)
        for (let X = 0; X < g.w * k; X++) {
          const v = smoothValue(g, X, Y, k);
          if (!v || v.cm == null) continue;
          // the spec's 2×2 cells, independently: inside the grid, holding a value, weight > 0
          const u = (X + 0.5) / k - 0.5;
          const t = (Y + 0.5) / k - 0.5;
          let num = 0;
          let den = 0;
          const used: number[] = [];
          for (const j of [Math.floor(t), Math.floor(t) + 1])
            for (const i of [Math.floor(u), Math.floor(u) + 1]) {
              if (i < 0 || j < 0 || i >= g.w || j >= g.h) continue;
              const b = BYTES[j * g.w + i];
              const wt = (1 - Math.abs(u - i)) * (1 - Math.abs(t - j));
              if (b === 255 || b === nv || !(wt > 0)) continue;
              used.push(b);
              num += wt * b;
              den += wt;
            }
          const what = `${g.layer} pixel ${X},${Y}`;
          expect(used.length, what).toBeGreaterThan(0);
          expect(v.cm, what).toBeCloseTo((num / den) * g.unitCm, 9);
          expect(v.cm / g.unitCm, what).toBeGreaterThanOrEqual(Math.min(...used));
          expect(v.cm / g.unitCm, what).toBeLessThanOrEqual(Math.max(...used));
          expect(v.capped, what).toBe(used.includes(maxByte));
          // col / row are the own cell
          expect([v.col, v.row], what).toEqual([Math.floor(X / k), Math.floor(Y / k)]);
        }
    }
    // a no-value cell (254) next to small values: never mixed in (it would read as ~250 cm)
    const g = makeGrid('past24', [2, 254, 2, 255, 254, 2, 2, 255, 2, 2, 2, 255], { noValue: 254 });
    for (let Y = 0; Y < 12; Y++)
      for (let X = 0; X < 16; X++) {
        const v = smoothValue(g, X, Y, 4);
        if (v?.cm != null) expect(v.cm, `${X},${Y}`).toBe(2);
      }
  });

  it('(3) is transparent exactly where the own cell has no data, grey exactly where it has no value', () => {
    for (const g of grids.filter((x) => gridNoValue(x) != null)) {
      const k = gridUpsample(g);
      const W = g.w * k;
      const px = gridRgba(g);
      const { color, alpha } = noValuePixel(g.layer);
      const grey = [...rgb(color), alpha].join(',');
      for (let Y = 0; Y < g.h * k; Y++)
        for (let X = 0; X < W; X++) {
          const own = BYTES[Math.floor(Y / k) * g.w + Math.floor(X / k)];
          const p = px.slice((Y * W + X) * 4, (Y * W + X) * 4 + 4);
          const what = `${g.layer} pixel ${X},${Y} (own ${own})`;
          expect(p.join(',') === grey, what).toBe(own === 254);
          // the only value under 1 cm here is the cell of 0 (its neighbours blend it up near its edges)
          if (own !== 0) expect(p[3] === 0, what).toBe(own === 255);
          if (own === 255) expect(smoothValue(g, X, Y, k), what).toBeNull();
        }
    }
  });

  it('(4) keeps a uniform grid uniform', () => {
    for (const [layer, b] of [
      ['depth', 37],
      ['past24', 12],
      ['next24', 80],
    ] as const) {
      const g = makeGrid(layer, new Array(12).fill(b));
      const k = gridUpsample(g);
      const px = gridRgba(g);
      const want = [...rgb(cmColor(layer, b * g.unitCm)!), 255].join(',');
      for (let i = 0; i < px.length; i += 4) expect(px.slice(i, i + 4).join(','), `${layer} ${i / 4}`).toBe(want);
      for (let Y = 0; Y < g.h * k; Y++)
        for (let X = 0; X < g.w * k; X++) expect(smoothValue(g, X, Y, k)?.cm, `${X},${Y}`).toBe(b * g.unitCm);
    }
  });

  it('(5) keeps the image within 4096 px per side', () => {
    expect(gridUpsample({ w: 358, h: 234 })).toBe(4); // today's grid: 1432 × 936
    expect(gridUpsample({ w: 1024, h: 600 })).toBe(4);
    expect(gridUpsample({ w: 1500, h: 10 })).toBe(2);
    expect(gridUpsample({ w: 2000, h: 1000 })).toBe(2);
    expect(gridUpsample({ w: 10, h: 2000 })).toBe(2);
    expect(gridUpsample({ w: 4096, h: 4096 })).toBe(1);
    for (const w of [1, 100, 358, 1024, 1025, 2000, 2049, 4096]) expect(w * gridUpsample({ w, h: 1 }), `w ${w}`).toBeLessThanOrEqual(4096);
    const wide = makeGrid('past24', new Array(2000 * 2).fill(5), { w: 2000, h: 2 });
    expect(gridRgba(wide)).toHaveLength(4000 * 4 * 4);
  });

  it('is outside the image only off its edges', () => {
    const g = grids[0];
    expect(smoothValue(g, -1, 0, 4)).toBeNull();
    expect(smoothValue(g, 0, g.h * 4, 4)).toBeNull();
    expect(smoothValue(g, g.w * 4, 0, 4)).toBeNull();
    expect(smoothValue(g, 0.5, 0, 4)).toBeNull();
    // the cap: a blend with a capped cell is "this or more"
    const capped = makeGrid('past24', [253, 200, 255, 255, ...new Array(8).fill(255)], { noValue: 254 });
    const v = smoothValue(capped, 4, 1, 4)!; // the 200 cell's left edge, next to the 253 one
    expect(v.col).toBe(1);
    expect(v.capped).toBe(true);
    expect(v.cm).toBeGreaterThan(200);
    expect(v.cm).toBeLessThan(253);
  });
});
