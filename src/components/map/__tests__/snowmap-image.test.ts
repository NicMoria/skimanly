import { describe, expect, it } from 'vitest';
import { NEW_SNOW_COLORS, SNOW_DEPTH_COLORS } from '../colors';
import {
  GRID_NO_DATA,
  NO_VALUE_COLOR,
  NO_VALUE_SWATCH,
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
  overWhite,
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
    // row 0: 0 cm, 2 cm, 100 cm, no data; rows 1–2: no data
    const g = makeGrid('depth', [0, 1, 50, 255, ...new Array(8).fill(255)]);
    const px = gridRgba(g);
    expect(px).toHaveLength(4 * 3 * 4);
    const at = (i: number) => [...px.slice(i * 4, i * 4 + 4)];
    expect(at(0)).toEqual([0, 0, 0, 0]);
    expect(at(1)).toEqual([...rgb(SNOW_DEPTH_COLORS[1]), 255]);
    expect(at(2)).toEqual([...rgb(SNOW_DEPTH_COLORS[4]), 255]);
    expect(at(3)).toEqual([0, 0, 0, 0]);
    const n = gridRgba(makeGrid('next24', [0, 1, 25, 80, ...new Array(8).fill(255)]));
    expect([...n.slice(4, 8)]).toEqual([...rgb(NEW_SNOW_COLORS[0]), 255]);
    expect([...n.slice(8, 12)]).toEqual([...rgb(NEW_SNOW_COLORS[3]), 255]);
    expect([...n.slice(12, 16)]).toEqual([...rgb(NEW_SNOW_COLORS[6]), 255]);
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
        expect(gridValueAt(g, lon, lat)).toEqual({ col, row, cm: (row * g.w + col) * 10, missing: false, capped: false });
      }
    }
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

  it('paints no-value pixels a solid neutral grey (no per-pixel hatch), never like "under 1 cm" (transparent)', () => {
    const px = gridRgba(g);
    const at = (i: number) => [...px.slice(i * 4, i * 4 + 4)];
    const grey = [...rgb(NO_VALUE_COLOR), 255];
    for (let i = 0; i < bytes.length; i++) if (bytes[i] === 254) expect(at(i), `pixel ${i}`).toEqual(grey);
    // every no-value pixel the same: it reads as an area at any zoom, whatever the resampling
    expect(bytes.filter((b) => b === 254).length).toBeGreaterThan(1);
    expect(at(0)).toEqual([...rgb(NEW_SNOW_COLORS[0]), 255]);
    expect(at(3)).toEqual([0, 0, 0, 0]); // outside: nothing
    expect(gridHasMissing(g)).toBe(true);
    expect(gridHasMissing(makeGrid('past72', [4, 4, ...new Array(10).fill(255)], { noValue: 254 }))).toBe(false);
    // the legend swatch is the grey as the map shows it (at the raster's opacity over white)
    expect(NO_VALUE_SWATCH).toBe(overWhite(NO_VALUE_COLOR));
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
    expect(chroma(NO_VALUE_COLOR)).toBeLessThan(0.005);
    for (const layer of ['depth', 'past24'] as const) {
      for (const bg of [255, 235]) {
        const grey = oklab(blend(NO_VALUE_COLOR, SNOW_GRID_OPACITY, bg));
        for (const c of layerColors(layer).filter(Boolean)) {
          const cls = oklab(blend(c, SNOW_GRID_OPACITY, bg));
          expect(dist(grey, cls), `${layer} ${c} on ${bg}`).toBeGreaterThan(0.08);
        }
        // and clearly not "nothing drawn" (the white map)
        expect(dist(grey, oklab(blend('#ffffff', 1, bg))), `white ${bg}`).toBeGreaterThan(0.15);
      }
    }
  });
});
