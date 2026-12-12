import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SnowMapGrid, SnowMapLayerId } from '@/lib/types';

// GET /api/snowmap with the layer builders mocked: input validation, dispatch, cache headers, failure, memo.

vi.mock('@/lib/server/meteoswiss', () => ({
  buildForecastLayer: vi.fn(),
}));
vi.mock('@/lib/server/snowmap-depth', () => ({
  buildDepthLayer: vi.fn(),
}));
vi.mock('@/lib/server/snowmap-past', () => ({
  buildPastLayer: vi.fn(),
}));

const { buildForecastLayer } = await import('@/lib/server/meteoswiss');
const { buildDepthLayer } = await import('@/lib/server/snowmap-depth');
const { buildPastLayer } = await import('@/lib/server/snowmap-past');
const { GET } = await import('@/app/api/snowmap/route');
const { clearSnowMapCache, parseSnowMapLayer } = await import('@/lib/server/snowmap');

const OK = 'public, s-maxage=900, stale-while-revalidate=3600, stale-if-error=21600';
const FAIL = 'public, s-maxage=60';
const MODEL_ONLY = 'public, s-maxage=120, stale-while-revalidate=60';
const NOW = Date.parse('2026-12-12T14:00:00Z');

function grid(layer: SnowMapLayerId, tag = 'a'): SnowMapGrid {
  return {
    layer,
    w: 2,
    h: 1,
    bbox: [5.9, 45.78, 10.55, 47.86],
    values: Buffer.from([tag === 'a' ? 10 : 20, 255]).toString('base64'),
    unitCm: layer === 'depth' ? 2 : 1,
    from: '2026-12-12T11:00:00.000Z',
    to: '2026-12-12T11:00:00.000Z',
    source: layer.startsWith('past') ? 'slf-bulletin' : layer === 'depth' ? 'slf-imis+meteoswiss-kenda-ch1' : 'meteoswiss-icon-ch2',
    ...(layer === 'depth' ? { stations: 120 } : {}),
    fetchedAt: '2026-12-12T14:00:00.000Z',
  };
}
/** The depth layer when SLF's stations didn't load: the model alone. */
const modelOnly = (tag = 'a'): SnowMapGrid => ({ ...grid('depth', tag), source: 'meteoswiss-kenda-ch1', stations: 0 });

const get = (q: string) => GET(new Request(`https://skimanly.com/api/snowmap${q}`));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  clearSnowMapCache();
  vi.mocked(buildDepthLayer).mockReset().mockImplementation(async () => grid('depth'));
  vi.mocked(buildForecastLayer).mockReset().mockImplementation(async (layer) => grid(layer));
  vi.mocked(buildPastLayer).mockReset().mockImplementation(async (layer) => grid(layer));
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('GET /api/snowmap', () => {
  it('parses layer ids strictly', () => {
    expect(parseSnowMapLayer('next48')).toBe('next48');
    expect(parseSnowMapLayer(' depth ')).toBe('depth');
    expect(parseSnowMapLayer('DEPTH')).toBeNull();
    expect(parseSnowMapLayer('toString')).toBeNull();
    expect(parseSnowMapLayer(null)).toBeNull();
  });

  it.each(['', '?layer=', '?layer=foo', '?layer=past96', '?layer=__proto__'])('400 for %j', async (q) => {
    const res = await get(q);
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/layer/i);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(buildDepthLayer).not.toHaveBeenCalled();
  });

  it.each(['depth', 'past24', 'past72', 'next24', 'next48'] as const)('200 + CDN cache for %s', async (layer) => {
    const res = await get(`?layer=${layer}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe(OK);
    expect(res.headers.get('Content-Type')).toMatch(/application\/json/);
    expect(await res.json()).toEqual(grid(layer));
  });

  it('dispatches each layer to its builder', async () => {
    await get('?layer=depth');
    await get('?layer=next24');
    await get('?layer=next48');
    await get('?layer=past24');
    await get('?layer=past72');
    expect(buildDepthLayer).toHaveBeenCalledTimes(1);
    expect(vi.mocked(buildForecastLayer).mock.calls.map((c) => c[0])).toEqual(['next24', 'next48']);
    expect(vi.mocked(buildPastLayer).mock.calls.map((c) => c[0])).toEqual(['past24', 'past72']);
  });

  it('502 with a short cache when the layer cannot be built', async () => {
    vi.mocked(buildForecastLayer).mockRejectedValue(new Error('ICON-CH2 run incomplete'));
    const res = await get('?layer=next24');
    expect(res.status).toBe(502);
    expect(res.headers.get('Cache-Control')).toBe(FAIL);
    const body = await res.json();
    expect(typeof body.error).toBe('string');
    expect(body.error).not.toMatch(/ICON-CH2 run incomplete/); // internal detail stays in the log
  });

  it('memoizes a layer for 15 min (model) and rebuilds after', async () => {
    await get('?layer=depth');
    vi.setSystemTime(NOW + 14 * 60_000);
    await get('?layer=depth');
    expect(buildDepthLayer).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + 16 * 60_000);
    vi.mocked(buildDepthLayer).mockImplementation(async () => grid('depth', 'b'));
    const res = await get('?layer=depth');
    expect(buildDepthLayer).toHaveBeenCalledTimes(2);
    expect((await res.json()).values).toBe(grid('depth', 'b').values);
  });

  it('memoizes past layers for 10 min', async () => {
    await get('?layer=past24');
    vi.setSystemTime(NOW + 11 * 60_000);
    await get('?layer=past24');
    expect(buildPastLayer).toHaveBeenCalledTimes(2);
  });

  it('serves the last good layer for up to 6 h when a rebuild fails, then 502', async () => {
    await get('?layer=next48');
    vi.mocked(buildForecastLayer).mockRejectedValue(new Error('down'));
    vi.setSystemTime(NOW + 5 * 3600_000);
    const stale = await get('?layer=next48');
    expect(stale.status).toBe(200);
    expect(await stale.json()).toEqual(grid('next48'));
    vi.setSystemTime(NOW + 6 * 3600_000 + 60_000);
    expect((await get('?layer=next48')).status).toBe(502);
  });

  it('remembers a failure for 2 min: Vercel does not cache a 502, so the upstream is not hit by every request', async () => {
    vi.mocked(buildForecastLayer).mockRejectedValue(new Error('down'));
    expect((await get('?layer=next24')).status).toBe(502);
    vi.setSystemTime(NOW + 60_000);
    expect((await get('?layer=next24')).status).toBe(502);
    expect(buildForecastLayer).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + 2 * 60_000 + 1000);
    vi.mocked(buildForecastLayer).mockImplementation(async (layer) => grid(layer));
    expect((await get('?layer=next24')).status).toBe(200);
    expect(buildForecastLayer).toHaveBeenCalledTimes(2);
  });

  it('after a failed rebuild, serves the old layer at once for 5 min before trying again', async () => {
    await get('?layer=depth');
    vi.setSystemTime(NOW + 16 * 60_000);
    vi.mocked(buildDepthLayer).mockRejectedValue(new Error('hangs, then fails'));
    expect((await get('?layer=depth')).status).toBe(200);
    vi.setSystemTime(NOW + 20 * 60_000);
    const res = await get('?layer=depth');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(grid('depth'));
    expect(buildDepthLayer).toHaveBeenCalledTimes(2); // the 20 min request did not wait for another build
    vi.setSystemTime(NOW + 22 * 60_000);
    await get('?layer=depth');
    expect(buildDepthLayer).toHaveBeenCalledTimes(3);
  });

  it('depth without the stations (model only): served, but memoized and CDN-cached for 2 min only', async () => {
    vi.mocked(buildDepthLayer).mockImplementation(async () => modelOnly());
    const res = await get('?layer=depth');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe(MODEL_ONLY);
    expect(await res.json()).toEqual(modelOnly());
    vi.setSystemTime(NOW + 60_000);
    expect((await get('?layer=depth')).headers.get('Cache-Control')).toBe(MODEL_ONLY);
    expect(buildDepthLayer).toHaveBeenCalledTimes(1);
    // the stations are back: the next build after 2 min has them, cached as usual
    vi.mocked(buildDepthLayer).mockImplementation(async () => grid('depth', 'b'));
    vi.setSystemTime(NOW + 2 * 60_000 + 1000);
    const back = await get('?layer=depth');
    expect(buildDepthLayer).toHaveBeenCalledTimes(2);
    expect(back.headers.get('Cache-Control')).toBe(OK);
    expect(await back.json()).toMatchObject({ source: 'slf-imis+meteoswiss-kenda-ch1', stations: 120 });
    vi.setSystemTime(NOW + 10 * 60_000);
    await get('?layer=depth');
    expect(buildDepthLayer).toHaveBeenCalledTimes(2); // 15 min again
  });

  it('a stale model-only depth layer (rebuild failed) keeps the short CDN cache', async () => {
    vi.mocked(buildDepthLayer).mockImplementation(async () => modelOnly());
    await get('?layer=depth');
    vi.mocked(buildDepthLayer).mockRejectedValue(new Error('down'));
    vi.setSystemTime(NOW + 3 * 60_000);
    const res = await get('?layer=depth');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe(MODEL_ONLY);
  });

  it('keeps the layers apart', async () => {
    vi.mocked(buildForecastLayer).mockRejectedValue(new Error('down'));
    expect((await get('?layer=next24')).status).toBe(502);
    expect((await get('?layer=depth')).status).toBe(200);
  });
});
