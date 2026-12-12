import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SnowMapGrid, SnowStation } from '@/lib/types';
import type { SnowGrid } from '@/lib/server/snowgrid';

// The depth layer: the model (mocked) corrected by SLF's stations, or the model alone when they don't load.

vi.mock('@/lib/server/meteoswiss', () => ({ buildModelDepthLayer: vi.fn() }));
vi.mock('@/lib/server/snow', () => ({ getSnowReport: vi.fn() }));

const { buildModelDepthLayer } = await import('@/lib/server/meteoswiss');
const { getSnowReport } = await import('@/lib/server/snow');
const { buildDepthLayer, STATION_WAIT_MS } = await import('@/lib/server/snowmap-depth');
const { snowGridTimeText, snowSpotLines } = await import('@/components/map/snowmap-text');
const { stationCurrent } = await import('@/components/map/snow-layer');

const NOW = new Date('2026-12-12T14:00:00Z');
const NO_ELEV = 0xffff;

// A 4×3 grid of 1450 m Web Mercator pixels, north-west corner near (46.65 N, 7.95 E).
const R = 6378137;
const mx = (lon: number) => (R * lon * Math.PI) / 180;
const my = (lat: number) => R * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360));
const META = { px: 1450, x0: mx(7.95), y0: my(46.65), w: 4, h: 3 };
const centre = (col: number, row: number) => ({
  lon: ((META.x0 + (col + 0.5) * META.px) / R) * (180 / Math.PI),
  lat: (2 * Math.atan(Math.exp((META.y0 - (row + 0.5) * META.px) / R)) - Math.PI / 2) * (180 / Math.PI),
});

const GRID: SnowGrid = {
  meta: {
    version: 1,
    crs: 'EPSG:3857',
    ...META,
    bbox: [7.95, 46.6, 8.01, 46.65],
    regions: ['CH-1111'],
    models: { 'icon-ch1': { uuid: 'a'.repeat(32), cells: 12 }, 'icon-ch2': { uuid: 'b'.repeat(32), cells: 12 } },
    built: '2026-12-12',
  },
  region: new Uint8Array([0, 0, 0, 255, 0, 0, 0, 0, 0, 0, 0, 0]),
  elev: new Uint16Array([600, 1500, 2000, 0, 2000, NO_ELEV, 2050, 2100, 2500, 2600, 2700, 2800]),
  lookup: { 'icon-ch1': new Uint32Array(12), 'icon-ch2': new Uint32Array(12) },
};

// The model in 2 cm steps: 255 outside Switzerland, 254 no model value.
const MODEL_BYTES = [0, 30, 60, 255, 60, 60, 60, 65, 75, 75, 254, 85];
const MODEL: SnowMapGrid = {
  layer: 'depth',
  w: 4,
  h: 3,
  bbox: [7.95, 46.6, 8.01, 46.65],
  values: Buffer.from(MODEL_BYTES).toString('base64'),
  unitCm: 2,
  noValue: 254,
  from: '2026-12-12T13:00:00.000Z',
  to: '2026-12-12T13:00:00.000Z',
  source: 'meteoswiss-kenda-ch1',
  run: '2026-12-12T13:00:00.000Z',
  fetchedAt: '2026-12-12T14:00:00.000Z',
};
const decode = (b64: string) => Array.from(Buffer.from(b64, 'base64'));

const station = (code: string, extra: Partial<SnowStation> = {}): SnowStation => ({
  code,
  label: code,
  ...centre(2, 1),
  elevation: 2050,
  hs: 40,
  hs24: null,
  ta: null,
  vw: null,
  vwMax: null,
  time: new Date(NOW.getTime() - 30 * 60_000).toISOString(),
  type: 'SNOW_FLAT',
  ...extra,
});
const report = (stations: SnowStation[]) => ({ stations });

beforeEach(() => {
  vi.mocked(buildModelDepthLayer).mockReset().mockImplementation(async () => ({ ...MODEL }));
  vi.mocked(getSnowReport).mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('buildDepthLayer', () => {
  it('corrects the model with the stations: says so, keeps reserved bytes, valley floor stays the model', async () => {
    const g = await buildDepthLayer({ now: NOW, grid: GRID, loadStations: async () => report([station('A'), station('S', { type: 'SNOW_SLOPE', hs: 300 })]) });
    expect(g.source).toBe('slf-imis+meteoswiss-kenda-ch1');
    expect(g.stations).toBe(1); // the slope station is not used
    expect([g.from, g.to, g.run, g.unitCm, g.noValue]).toEqual([MODEL.from, MODEL.to, MODEL.run, 2, 254]);
    const b = decode(g.values);
    expect(b[3]).toBe(255); // outside Switzerland
    expect(b[10]).toBe(254); // no model value: stays grey
    expect(b[5]).toBe(60); // no terrain height: the model's byte
    expect(b[0]).toBe(0); // 600 m, far below the station: the model
    expect(b[6] * 2).toBeGreaterThan(40); // the station's pixel: the model said 120 cm, the station measures 40
    expect(b[6] * 2).toBeLessThan(65);
    for (const v of b) expect(v).toBeLessThanOrEqual(255);
    expect(buildModelDepthLayer).toHaveBeenCalledWith({ now: NOW, grid: GRID });
  });

  it('uses getSnowReport by default', async () => {
    vi.mocked(getSnowReport).mockResolvedValue(report([station('A')]) as never);
    const g = await buildDepthLayer({ now: NOW, grid: GRID });
    expect(getSnowReport).toHaveBeenCalledTimes(1);
    expect(g.stations).toBe(1);
  });

  it('stations fail: the model alone, unchanged, marked stations: 0', async () => {
    const g = await buildDepthLayer({ now: NOW, grid: GRID, loadStations: async () => Promise.reject(new Error('SLF down')) });
    expect(g).toEqual({ ...MODEL, stations: 0 });
    const sync = await buildDepthLayer({
      now: NOW,
      grid: GRID,
      loadStations: () => {
        throw new Error('boom');
      },
    });
    expect(sync).toEqual({ ...MODEL, stations: 0 });
  });

  it('only old, slope or empty readings: the model alone', async () => {
    const old = station('OLD', { time: '2026-12-12T07:00:00Z' });
    for (const r of [report([old]), report([station('S', { type: 'SNOW_SLOPE' })]), report([station('N', { hs: null })]), report([])]) {
      const g = await buildDepthLayer({ now: NOW, grid: GRID, loadStations: async () => r });
      expect(g).toEqual({ ...MODEL, stations: 0 });
    }
  });

  it('readings over 6 h old: the model alone, and the legend never says the stations didn’t load (regression)', async () => {
    // SLF's feed is 7 h late: it answers, every reading is 7 h old. The server leaves them out (6 h), the map's discs
    // still draw them (stationCurrent allows 36 h), so the legend must not claim they didn't load.
    const late = station('SLF2', { time: new Date(NOW.getTime() - 7 * 3600_000).toISOString() });
    const g = await buildDepthLayer({ now: NOW, grid: GRID, loadStations: async () => report([late]) });
    expect(g).toEqual({ ...MODEL, stations: 0 });
    expect(stationCurrent(late, NOW.getTime())).toBe(true);
    const line = snowGridTimeText(g);
    expect(line).toMatch(/^Model only — not corrected by stations/);
    expect(line).not.toMatch(/didn’t load|didn't load/);
    expect(snowSpotLines({ layer: 'depth', state: 'ok', cm: 40, source: g.source, stations: g.stations }).join(' ')).not.toMatch(
      /didn’t load|didn't load/,
    );
  });

  it('does not wait for slow stations past the wait: the model alone, in time', async () => {
    expect(STATION_WAIT_MS).toBeLessThan(45_000); // inside the model's build budget
    const t0 = Date.now();
    const g = await buildDepthLayer({ now: NOW, grid: GRID, stationWaitMs: 30, loadStations: () => new Promise(() => undefined) });
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(g).toEqual({ ...MODEL, stations: 0 });
  });

  it('the stations load while the model does: a slow model gives them its time', async () => {
    vi.mocked(buildModelDepthLayer).mockImplementation(() => new Promise((r) => setTimeout(() => r({ ...MODEL }), 60)));
    const g = await buildDepthLayer({
      now: NOW,
      grid: GRID,
      stationWaitMs: 200,
      loadStations: () => new Promise((r) => setTimeout(() => r(report([station('A')])), 40)),
    });
    expect(g.stations).toBe(1);
  });

  it('the model fails: the layer fails (no stations-only map: the valleys would be wrong)', async () => {
    vi.mocked(buildModelDepthLayer).mockRejectedValue(new Error('No KENDA-CH1 analysis'));
    await expect(buildDepthLayer({ now: NOW, grid: GRID, loadStations: async () => report([station('A')]) })).rejects.toThrow(
      /KENDA/,
    );
  });
});
