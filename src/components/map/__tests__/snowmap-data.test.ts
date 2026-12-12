import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUILD_BUDGET_MS } from '@/lib/server/meteoswiss';
import {
  SNOW_MAP_MODEL_ONLY_TTL_MS,
  SNOW_MAP_TIMEOUT_MS,
  SNOW_MAP_TTL_MS,
  isSnowMapLayer,
  loadSnowMap,
  parseSnowMapGrid,
  peekSnowMap,
  snowMapStatus,
  snowMapUrl,
} from '../snowmap-data';
import { DEFAULT_LAYERS, validateLayers } from '../layer-prefs';
import { makeGrid } from './snowmap-fixtures';

const ok = makeGrid('past24', new Array(12).fill(3));

describe('parseSnowMapGrid', () => {
  it('accepts a grid of the asked layer', () => {
    expect(parseSnowMapGrid(ok, 'past24')).toBe(ok);
    expect(parseSnowMapGrid(makeGrid('depth', new Array(12).fill(0)), 'depth').layer).toBe('depth');
    // depth corrected by SLF's stations, and the model alone when they didn't load
    const blended = makeGrid('depth', new Array(12).fill(0), { source: 'slf-imis+meteoswiss-kenda-ch1', stations: 126 });
    expect(parseSnowMapGrid(blended, 'depth')).toBe(blended);
    expect(parseSnowMapGrid(makeGrid('depth', new Array(12).fill(0), { stations: 0 }), 'depth').stations).toBe(0);
  });

  it('refuses anything it can’t draw right', () => {
    const bad: [unknown, RegExp][] = [
      [null, /no grid/],
      ['x', /no grid/],
      [{ ...ok, layer: 'past72' }, /got layer past72/], // another layer: never drawn under this one's legend
      [{ ...ok, w: 0 }, /size/],
      [{ ...ok, w: 2.5 }, /size/],
      [{ ...ok, h: 5000 }, /size/],
      [{ ...ok, bbox: [7, 46, 8] }, /bbox/],
      [{ ...ok, bbox: [8, 46, 7, 47] }, /bbox/],
      [{ ...ok, bbox: [7, 46, 8, NaN] }, /bbox/],
      [{ ...ok, unitCm: 0 }, /unit/],
      [{ ...ok, unitCm: '1' }, /unit/],
      [{ ...ok, values: 12 }, /values/],
      [{ ...ok, values: makeGrid('past24', new Array(11).fill(3)).values }, /values/], // not w·h bytes
      [{ ...ok, values: '%%%' }, /values/],
      [{ ...ok, from: 'yesterday' }, /times/],
      [{ ...ok, to: undefined }, /times/],
      [{ ...ok, source: undefined }, /source/],
      [{ ...ok, noValue: 255 }, /noValue/], // 255 is "outside Switzerland"
      [{ ...ok, noValue: '254' }, /noValue/],
      [{ ...ok, stations: -1 }, /stations/],
      [{ ...ok, stations: 2.5 }, /stations/],
      [{ ...ok, stations: '120' }, /stations/],
    ];
    for (const [v, re] of bad) expect(() => parseSnowMapGrid(v, 'past24'), String(re)).toThrow(re);
  });
});

describe('snow map layers', () => {
  it('knows the five layers and their URL', () => {
    for (const l of ['depth', 'past24', 'past72', 'next24', 'next48']) expect(isSnowMapLayer(l)).toBe(true);
    for (const l of ['Depth', 'next72', '', null, 3]) expect(isSnowMapLayer(l)).toBe(false);
    expect(snowMapUrl('next48')).toBe('/api/snowmap?layer=next48');
  });

  it('says loading / ok / error for the legend', () => {
    expect(snowMapStatus({ data: null, error: null })).toBe('loading');
    expect(snowMapStatus({ data: ok, error: null })).toBe('ok');
    expect(snowMapStatus({ data: ok, error: new Error('x') })).toBe('ok'); // an older grid is still shown
    expect(snowMapStatus({ data: null, error: new Error('x') })).toBe('error');
  });
});

describe('loadSnowMap', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const respond = (body: unknown, status = 200) =>
    ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;

  it('fetches a layer once per TTL and keeps the last good grid', async () => {
    const grid = makeGrid('next24', new Array(12).fill(7));
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toBe('/api/snowmap?layer=next24');
      return respond(grid);
    });
    vi.stubGlobal('fetch', fetchMock);
    const t0 = Date.parse('2026-12-12T10:00:00Z');
    expect(await loadSnowMap('next24', t0)).toBe(grid);
    expect(await loadSnowMap('next24', t0 + 60_000)).toBe(grid);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(peekSnowMap('next24')).toBe(grid);
    await loadSnowMap('next24', t0 + SNOW_MAP_TTL_MS + 1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fetches a model-only depth grid (stations didn’t load) again sooner', async () => {
    const modelOnly = makeGrid('depth', new Array(12).fill(7), { stations: 0 });
    const blended = makeGrid('depth', new Array(12).fill(7), { source: 'slf-imis+meteoswiss-kenda-ch1', stations: 120 });
    const fetchMock = vi.fn(async () => respond(fetchMock.mock.calls.length === 1 ? modelOnly : blended));
    vi.stubGlobal('fetch', fetchMock);
    const t0 = Date.parse('2026-12-12T12:00:00Z');
    expect(await loadSnowMap('depth', t0)).toBe(modelOnly);
    expect(await loadSnowMap('depth', t0 + 60_000)).toBe(modelOnly);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(SNOW_MAP_MODEL_ONLY_TTL_MS).toBeLessThan(SNOW_MAP_TTL_MS);
    expect(await loadSnowMap('depth', t0 + SNOW_MAP_MODEL_ONLY_TTL_MS + 1)).toBe(blended);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(await loadSnowMap('depth', t0 + SNOW_MAP_MODEL_ONLY_TTL_MS + 5 * 60_000)).toBe(blended); // the usual TTL again
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('never caches a failure (Try again fetches), and refuses a grid of another layer', async () => {
    let n = 0;
    const fetchMock = vi.fn(async () => {
      n++;
      if (n === 1) return respond({ error: 'upstream' }, 502);
      if (n === 2) return respond(makeGrid('past24', new Array(12).fill(1)));
      return respond(makeGrid('next48', new Array(12).fill(1)));
    });
    vi.stubGlobal('fetch', fetchMock);
    const t0 = Date.parse('2026-12-12T11:00:00Z');
    await expect(loadSnowMap('next48', t0)).rejects.toThrow(/HTTP 502/);
    await expect(loadSnowMap('next48', t0 + 1000)).rejects.toThrow(/got layer past24/);
    expect(peekSnowMap('next48')).toBeNull();
    expect((await loadSnowMap('next48', t0 + 2000)).layer).toBe('next48');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});

describe('LayerPrefs', () => {
  it('defaults the snow map layer to depth', () => {
    expect(DEFAULT_LAYERS.snowLayer).toBe('depth');
    expect(validateLayers(undefined).snowLayer).toBe('depth');
    expect(validateLayers({ v: 2, overlays: { snow: true } }).snowLayer).toBe('depth');
  });

  it('keeps a valid saved layer and repairs anything else', () => {
    for (const l of ['depth', 'past24', 'past72', 'next24', 'next48'] as const) {
      expect(validateLayers({ v: 2, snowLayer: l }).snowLayer).toBe(l);
    }
    for (const bad of ['next72', 'Past24', 3, null, {}, ['depth']]) {
      expect(validateLayers({ v: 2, snowLayer: bad }).snowLayer, String(bad)).toBe('depth');
    }
  });

  it('keeps the other choices as before', () => {
    const v = validateLayers({
      v: 2,
      overlays: { danger: false, slope: true, skiRoutes: false, restricted: false, access: true, snow: true },
      terrain3d: true,
      snowLayer: 'next48',
    });
    expect(v).toEqual({
      v: 2,
      overlays: { danger: false, slope: true, skiRoutes: false, restricted: false, access: true, snow: true },
      terrain3d: true,
      snowLayer: 'next48',
    });
    // before v2 the route lines come back on
    expect(validateLayers({ overlays: { skiRoutes: false } }).overlays.skiRoutes).toBe(true);
    expect(validateLayers('garbage')).toEqual(DEFAULT_LAYERS);
  });
});

describe('client timeout', () => {
  it('waits longer than the server’s build budget, so a slow upstream still gets the server’s (often stale) layer', () => {
    expect(SNOW_MAP_TIMEOUT_MS).toBeGreaterThanOrEqual(BUILD_BUDGET_MS + 8000);
    expect(SNOW_MAP_TIMEOUT_MS).toBeLessThan(60_000); // the route's maxDuration
  });
});
