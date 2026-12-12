import { describe, expect, it } from 'vitest';
import {
  DEPTH_BLEND,
  STATION_MAX_AGE_MS,
  blendDepthGrid,
  depthStations,
  estimateDepth,
  modelAtPixel,
  pixelIndex,
  prepareStations,
  type BlendGrid,
  type DepthStation,
} from '@/lib/server/depth-blend';
import type { SnowStation } from '@/lib/types';

// The snow depth map's correction of the MeteoSwiss model by SLF's flat-field stations (pure).

const NOW = Date.parse('2026-12-12T14:00:00Z');
const NO_ELEV = 0xffff;

const station = (code: string, extra: Partial<SnowStation> = {}): SnowStation => ({
  code,
  label: code,
  lat: 46.6,
  lon: 8,
  elevation: 2000,
  hs: 50,
  hs24: null,
  ta: null,
  vw: null,
  vwMax: null,
  time: new Date(NOW - 30 * 60_000).toISOString(),
  type: 'SNOW_FLAT',
  ...extra,
});

/** Stations as the blend gets them, with the model's value at each. */
const blendSet = (list: (DepthStation & { model: number })[]) =>
  prepareStations(list, () => 0).map((s, i) => ({ ...s, model: list[i].model }));

/** n stations on a ring of `km` around (46.6, 8), all at `z` with `hs`; the model says `model` at each. */
function ring(n: number, km: number, z: number, hs: number, model: number): (DepthStation & { model: number })[] {
  return Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    return {
      code: `R${i}`,
      lat: 46.6 + (km * Math.sin(a)) / 111.195,
      lon: 8 + (km * Math.cos(a)) / (111.195 * Math.cos((46.8 * Math.PI) / 180)),
      z,
      hs,
      model,
    };
  });
}

/** α ≈ 1: the station estimate alone, to check the regression. */
const STATIONS_ONLY = { ...DEPTH_BLEND, alphaPrior: 1e-30 };

describe('depthStations', () => {
  it('uses only recent flat-field readings with a position, a height and a plausible depth', () => {
    const report = {
      stations: [
        station('OK'),
        station('ZERO', { hs: 0 }),
        station('SLOPE', { type: 'SNOW_SLOPE' }),
        station('WIND', { type: 'FLOWCAPT' }),
        station('NOTYPE', { type: undefined }),
        station('NOHS', { hs: null }),
        station('NEG', { hs: -3 }),
        station('HUGE', { hs: 2000 }),
        station('OLD', { time: new Date(NOW - STATION_MAX_AGE_MS - 60_000).toISOString() }),
        station('EDGE', { time: new Date(NOW - STATION_MAX_AGE_MS + 60_000).toISOString() }),
        station('FUTURE', { time: new Date(NOW + 2 * 3600_000).toISOString() }),
        station('NOTIME', { time: null }),
        station('BADTIME', { time: 'soon' }),
        station('NOELEV', { elevation: 0 }),
        station('NOPOS', { lat: Number.NaN }),
      ],
    };
    expect(depthStations(report, NOW).map((s) => s.code)).toEqual(['OK', 'ZERO', 'EDGE']);
    expect(depthStations(report, NOW)[0]).toEqual({ code: 'OK', lat: 46.6, lon: 8, z: 2000, hs: 50 });
    expect(depthStations(null, NOW)).toEqual([]);
    expect(depthStations({ stations: [] }, NOW)).toEqual([]);
  });
});

describe('estimateDepth', () => {
  it('without stations: the model', () => {
    expect(estimateDepth([], { lat: 46.6, lon: 8, z: 2000, model: 87 })).toBe(87);
    expect(estimateDepth([], { lat: 46.6, lon: 8, z: 2000, model: -4 })).toBe(0);
  });

  it('near stations at the same height: close to what they measure, not the model', () => {
    // the model says 120 cm, five stations 10 km around measure 50
    const s = blendSet(ring(5, 10, 2000, 50, 120));
    const v = estimateDepth(s, { lat: 46.6, lon: 8, z: 2000, model: 120 });
    expect(v).toBeGreaterThan(50);
    expect(v).toBeLessThan(58);
  });

  it('far below the stations (lowlands, valley floors): the model', () => {
    const s = blendSet(ring(8, 10, 2000, 100, 100));
    expect(estimateDepth(s, { lat: 46.6, lon: 8, z: 500, model: 0 })).toBeLessThan(0.1);
    expect(estimateDepth(s, { lat: 46.6, lon: 8, z: 900, model: 4 })).toBeCloseTo(4, 0);
  });

  it('far from every station: the model', () => {
    const s = blendSet(ring(8, 10, 2000, 30, 150));
    // ~150 km away at the same height
    expect(estimateDepth(s, { lat: 46.6 + 150 / 111.195, lon: 8, z: 2000, model: 150 })).toBeCloseTo(150, 0);
  });

  it('snow never gets thinner with height, at most +20 cm per 100 m, and not beyond 200 m above the stations', () => {
    const at = (list: (DepthStation & { model: number })[], z: number) =>
      estimateDepth(blendSet(list), { lat: 46.6, lon: 8, z, model: 0 }, STATIONS_ONLY);
    const thinner = [...ring(4, 5, 1800, 100, 0), ...ring(4, 6, 2600, 20, 0).map((s) => ({ ...s, code: `H${s.code}` }))];
    expect(at(thinner, 2600)).toBeCloseTo(at(thinner, 1900), 6); // slope clamped to 0
    const steep = [...ring(4, 5, 1800, 0, 0), ...ring(4, 6, 2600, 800, 0).map((s) => ({ ...s, code: `H${s.code}` }))];
    expect(at(steep, 2200) - at(steep, 2000)).toBeCloseTo(40, 6); // 0.2 cm per m
    expect(at(steep, 3500)).toBeCloseTo(at(steep, 2800), 6); // held at 200 m above the highest station
  });

  it('keeps half of the model’s own local detail', () => {
    const s = blendSet(ring(6, 8, 2000, 60, 100));
    // the model has a local +60 cm here compared with its values at the stations
    expect(estimateDepth(s, { lat: 46.6, lon: 8, z: 2000, model: 160 }, STATIONS_ONLY)).toBeCloseTo(90, 6);
    // …and a local −200 cm (60 − 100 < 0): never below 0
    const deep = blendSet(ring(6, 8, 2000, 60, 200));
    expect(estimateDepth(deep, { lat: 46.6, lon: 8, z: 2000, model: 0 }, STATIONS_ONLY)).toBe(0);
    expect(estimateDepth(deep, { lat: 46.6, lon: 8, z: 2000, model: 0 })).toBe(0);
  });

  it('is continuous: no seams where the nearest stations change', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const list = Array.from({ length: 30 }, (_, i) => ({
      code: `S${i}`,
      lat: 46.2 + rnd() * 0.8,
      lon: 7 + rnd() * 2,
      z: 1500 + rnd() * 1300,
      hs: Math.round(rnd() * 200),
    }));
    const model = (lat: number) => 100 + 50 * Math.sin(lat * 10);
    const s = prepareStations(list, (lat) => model(lat));
    let prev: number | null = null;
    let maxJump = 0;
    for (let i = 0; i <= 400; i++) {
      const lat = 46.2 + (0.8 * i) / 400;
      const v = estimateDepth(s, { lat, lon: 7 + (2 * i) / 400, z: 2200, model: model(lat) });
      expect(Number.isFinite(v) && v >= 0).toBe(true);
      if (prev != null) maxJump = Math.max(maxJump, Math.abs(v - prev));
      prev = v;
    }
    expect(maxJump).toBeLessThan(3); // per ~0.4 km step
  });

  it('has no seam above the stations where a much higher one enters the nearest set (regression)', () => {
    // 9 stations 10 km around the transect, 1800 / 2200 m (snow +10 cm per 100 m); a high station 25 km east and a
    // low one 25 km west swap places as the 10th / 11th nearest at x = 0. Above them all, the height limit must not
    // jump when the high one enters at weight 0 (it did: +500 m of extrapolation, ~50 cm, over a few metres).
    const KX = 111.195 * Math.cos((46.8 * Math.PI) / 180);
    const at = (eastKm: number, northKm: number) => ({ lat: 46.6 + northKm / 111.195, lon: 8 + eastKm / KX });
    const list: (DepthStation & { model: number })[] = [
      ...Array.from({ length: 9 }, (_, i) => {
        const a = (2 * Math.PI * (i + 0.5)) / 9;
        const high = i % 2 === 0;
        return { code: `R${i}`, ...at(10 * Math.cos(a), 10 * Math.sin(a)), z: high ? 2200 : 1800, hs: high ? 120 : 80, model: 100 };
      }),
      { code: 'HIGH', ...at(25, 0), z: 2700, hs: 150, model: 100 },
      { code: 'LOW', ...at(-25, 0), z: 1900, hs: 90, model: 100 },
    ];
    const s = blendSet(list);
    for (const params of [STATIONS_ONLY, DEPTH_BLEND]) {
      for (const z of [2600, 3000]) {
        let prev: number | null = null;
        let maxStep = 0;
        for (let i = -100; i <= 100; i++) {
          const v = estimateDepth(s, { ...at(i * 0.005, 0), z, model: 100 }, params);
          if (prev != null) maxStep = Math.max(maxStep, Math.abs(v - prev));
          prev = v;
        }
        expect(maxStep, `z ${z}`).toBeLessThan(0.2); // per 5 m
      }
    }
  });

  it('copes with many stations at one spot (tied distances)', () => {
    const list = Array.from({ length: 14 }, (_, i) => ({ code: `T${i}`, lat: 46.7, lon: 8.1, z: 2000, hs: 40, model: 80 }));
    const v = estimateDepth(blendSet(list), { lat: 46.6, lon: 8, z: 2000, model: 80 });
    expect(Number.isFinite(v)).toBe(true);
    expect(v).toBeGreaterThan(40);
    expect(v).toBeLessThan(50);
  });
});

// A 4×3 grid of 1450 m pixels in Web Mercator, north-west corner near (46.65 N, 7.95 E).
const R = 6378137;
const mx = (lon: number) => (R * lon * Math.PI) / 180;
const my = (lat: number) => R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const META = { px: 1450, x0: mx(7.95), y0: my(46.65), w: 4, h: 3 };
const centre = (col: number, row: number) => ({
  lon: ((META.x0 + (col + 0.5) * META.px) / R) * (180 / Math.PI),
  lat: (2 * Math.atan(Math.exp((META.y0 - (row + 0.5) * META.px) / R)) - Math.PI / 2) * (180 / Math.PI),
});

describe('blendDepthGrid', () => {
  const grid: BlendGrid = {
    meta: META,
    // row 0: valley floor … ridge; row 1 with a pixel of unknown height; row 2 high
    elev: new Uint16Array([600, 1500, 2000, 2400, 2000, NO_ELEV, 2050, 2100, 2500, 2600, 2700, 2800]),
    noElev: NO_ELEV,
  };
  const model = new Float32Array([0, 60, 120, 140, 120, Number.NaN, 120, 130, 150, 150, 160, 170]);
  model[3] = Number.NaN; // no model value (grey): stays without a value

  it('finds the pixel of a position and the model there (or next to it)', () => {
    expect(pixelIndex(META, centre(2, 1).lat, centre(2, 1).lon)).toBe(6);
    expect(pixelIndex(META, 45, 8)).toBe(-1);
    expect(modelAtPixel(META, model, centre(1, 1).lat, centre(1, 1).lon)).toBe(120); // its own
    expect([60, 120, 120, 130]).toContain(modelAtPixel(META, model, centre(1, 1).lat + 0.0001, centre(1, 1).lon)); // edge
    expect(modelAtPixel(META, new Float32Array(12).fill(Number.NaN), centre(1, 1).lat, centre(1, 1).lon)).toBeNull();
    expect(modelAtPixel(META, model, 45, 8)).toBeNull();
  });

  it('pulls the model towards a station near it; keeps the model in the valley; leaves holes as they are', () => {
    const at = centre(2, 1);
    const { cm, used } = blendDepthGrid(grid, model, [
      { code: 'A', lat: at.lat, lon: at.lon, z: 2050, hs: 40 },
      { code: 'OUT', lat: 45.5, lon: 8, z: 2000, hs: 300 }, // outside the grid: no model value, not used
    ]);
    expect(used).toBe(1);
    expect(cm[6]).toBeGreaterThan(40);
    expect(cm[6]).toBeLessThan(65); // the model said 120
    expect(cm[0]).toBeCloseTo(0, 1); // 600 m, far below the station: the model
    expect(Number.isNaN(cm[3])).toBe(true); // no model value
    expect(Number.isNaN(cm[5])).toBe(true); // no height
    for (const v of cm) if (Number.isFinite(v)) expect(v).toBeGreaterThanOrEqual(0);
  });

  it('without usable stations: the model, unchanged', () => {
    const { cm, used } = blendDepthGrid(grid, model, []);
    expect(used).toBe(0);
    for (let i = 0; i < model.length; i++) {
      if (Number.isNaN(model[i]) || grid.elev[i] === NO_ELEV) expect(Number.isNaN(cm[i])).toBe(true);
      else expect(cm[i]).toBe(model[i]);
    }
  });
});
