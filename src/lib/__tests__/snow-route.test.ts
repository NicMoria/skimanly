import { afterEach, describe, expect, it, vi } from 'vitest';
import { IMIS_DAILY_SNOW_URL, IMIS_MEASUREMENTS_URL, IMIS_STATIONS_URL } from '@/lib/server/snow';

// GET /api/snow: a report without SLF's daily snow (that one upstream failed) must not be kept for the full live TTL,
// neither in the server memo nor at the CDN, so the next request soon retries the daily fetch (review C7).

const NOW = Date.parse('2026-12-10T09:00:00Z');
const stations = [{ code: 'ABC2', label: 'Testalp', lat: 46.5, lon: 8.0, elevation: 2400, type: 'SNOW_FLAT' }];
const measurements = Array.from({ length: 49 }, (_, i) => ({
  station_code: 'ABC2',
  measure_date: new Date(NOW - (48 - i) * 30 * 60_000).toISOString(),
  HS: i === 48 ? 103 : 100,
  TA_30MIN_MEAN: -8,
  VW_30MIN_MEAN: 2,
  VW_30MIN_MAX: 5,
}));
const daily = ['04', '05', '06', '07', '08', '09', '10'].map((d, i) => ({
  station_code: 'ABC2',
  measure_date: `2026-12-${d}T00:00:00`,
  HN_1D: [0, 0, 0, 0, 20, 15, 15][i],
}));

const LIVE = 'public, s-maxage=1800, stale-while-revalidate=3600';
const SHORT = 'public, s-maxage=60, stale-while-revalidate=60';

function upstream() {
  const state = { dailyOk: true, measOk: true, calls: { daily: 0, meas: 0 } };
  const fetchMock = vi.fn(async (input: unknown) => {
    const url = String(input);
    if (url === IMIS_STATIONS_URL) return new Response(JSON.stringify(stations));
    if (url === IMIS_MEASUREMENTS_URL) {
      state.calls.meas++;
      return state.measOk ? new Response(JSON.stringify(measurements)) : new Response('down', { status: 503 });
    }
    if (url === IMIS_DAILY_SNOW_URL) {
      state.calls.daily++;
      return state.dailyOk ? new Response(JSON.stringify(daily)) : new Response('busy', { status: 503 });
    }
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return state;
}

async function freshRoute() {
  vi.resetModules(); // the report memo lives per module instance
  return import('@/app/api/snow/route');
}

const at = (ms: number) => vi.setSystemTime(ms);

describe('GET /api/snow caching', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('caches a full report for the live TTL', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    at(NOW);
    const up = upstream();
    const { GET } = await freshRoute();
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe(LIVE);
    expect((await res.json()).dailyDates).toHaveLength(7);
    at(NOW + 9 * 60_000);
    await GET();
    expect(up.calls.meas).toBe(1); // still memoized
  });

  it('sends a short cache without daily snow and retries the daily fetch after a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    at(NOW);
    const up = upstream();
    up.dailyOk = false;
    const { GET } = await freshRoute();

    const r1 = await GET();
    expect(r1.status).toBe(200);
    expect(r1.headers.get('Cache-Control')).toBe(SHORT);
    const b1 = await r1.json();
    expect(b1.dailyDates).toBeUndefined();
    expect(b1.stations).toHaveLength(1);

    // Within the minute: served from the memo, upstream not hammered.
    up.dailyOk = true;
    at(NOW + 30_000);
    const r2 = await GET();
    expect(r2.headers.get('Cache-Control')).toBe(SHORT);
    expect(up.calls.meas).toBe(1);

    // After the minute: retried, now with daily snow, cached for the live TTL.
    at(NOW + 61_000);
    const r3 = await GET();
    expect(r3.headers.get('Cache-Control')).toBe(LIVE);
    expect((await r3.json()).dailyDates).toHaveLength(7);
    expect(up.calls.daily).toBe(2);
  });

  it('still serves the last report without daily snow when everything fails later', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    at(NOW);
    const up = upstream();
    up.dailyOk = false;
    const { GET } = await freshRoute();
    await GET();

    up.measOk = false;
    at(NOW + 11 * 60_000); // past the measurements' own 10 min
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe(SHORT);
    expect((await res.json()).stations).toHaveLength(1);
    expect(up.calls.meas).toBe(2);
  });

  it('while daily snow is down only it is retried each minute, not the 3.3 MB measurements', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    at(NOW);
    const up = upstream();
    up.dailyOk = false;
    const { GET } = await freshRoute();
    for (let s = 0; s < 10 * 60; s += 10) {
      at(NOW + s * 1000);
      const res = await GET();
      expect(res.status).toBe(200);
      expect(res.headers.get('Cache-Control')).toBe(SHORT);
    }
    expect(up.calls.meas).toBe(1); // once per 10 min, as with daily snow up
    expect(up.calls.daily).toBeGreaterThanOrEqual(9); // retried about every minute
    // back up: the next retry gives a full report, from the same measurements
    up.dailyOk = true;
    at(NOW + 10 * 60_000 - 1000 + 61_000);
    const res = await GET();
    expect(res.headers.get('Cache-Control')).toBe(LIVE);
    expect(up.calls.meas).toBe(2); // the measurements were 10 min old by then
  });

  it('after a failed load the last report without daily snow is served, retrying at most once a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    at(NOW);
    const up = upstream();
    up.dailyOk = false;
    const { GET } = await freshRoute();
    await GET();
    up.measOk = false; // the measurements break too, once their own 10 min are up
    const t0 = NOW + 11 * 60_000;
    const before = { ...up.calls };
    for (let s = 0; s < 10 * 60; s += 10) {
      at(t0 + s * 1000);
      const res = await GET();
      expect(res.status).toBe(200);
      expect((await res.json()).stations).toHaveLength(1);
    }
    // 60 requests in 10 min: about one try a minute, not one per request
    expect(up.calls.meas - before.meas).toBeLessThanOrEqual(11);
    expect(up.calls.daily - before.daily).toBeLessThanOrEqual(11);
  });

  it('after a failed load a stale full report is served, retrying at most once a minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    at(NOW);
    const up = upstream();
    const { GET } = await freshRoute();
    expect((await (await GET()).json()).dailyDates).toHaveLength(7);
    up.measOk = false;
    const t0 = NOW + 11 * 60_000;
    for (let s = 0; s < 10 * 60; s += 10) {
      at(t0 + s * 1000);
      const res = await GET();
      expect(res.status).toBe(200);
      expect((await res.json()).dailyDates).toHaveLength(7);
    }
    expect(up.calls.meas).toBeLessThanOrEqual(1 + 11);
    // back up: picked up within a minute
    up.measOk = true;
    at(t0 + 10 * 60_000 + 61_000);
    await GET();
    const calls = up.calls.meas;
    at(t0 + 10 * 60_000 + 62_000);
    await GET();
    expect(up.calls.meas).toBe(calls); // fresh again: memoized
  });

  it('fetchedAt is when the measurements were fetched, not when the report was rebuilt from them', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    at(NOW);
    const up = upstream();
    up.dailyOk = false;
    const { GET } = await freshRoute();
    expect((await (await GET()).json()).fetchedAt).toBe(new Date(NOW).toISOString());
    up.dailyOk = true;
    at(NOW + 9 * 60_000 + 30_000); // daily snow back: a full report from the measurements of 09:00
    const body = await (await GET()).json();
    expect(body.dailyDates).toHaveLength(7);
    expect(up.calls.meas).toBe(1);
    expect(body.fetchedAt).toBe(new Date(NOW).toISOString());
  });

  it('answers 502 when everything fails on a cold instance', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const up = upstream();
    up.measOk = false;
    const { GET } = await freshRoute();
    const res = await GET();
    expect(res.status).toBe(502);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });

  it('a fresh report without daily snow wins over an older full one (daily down past its own stale window)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    at(NOW);
    const up = upstream();
    const { GET } = await freshRoute();
    expect((await (await GET()).json()).dailyDates).toBeTruthy();
    up.dailyOk = false;
    at(NOW + 23 * 3600_000 + 55 * 60_000); // still a full report (daily memo serves its stale copy)
    expect((await (await GET()).json()).dailyDates).toBeTruthy();
    at(NOW + 24 * 3600_000 + 5 * 60_000); // the daily copy is now too old; the stations load fine
    const res = await GET();
    const body = await res.json();
    expect(body.dailyDates).toBeUndefined();
    expect(res.headers.get('Cache-Control')).toBe(SHORT);
    expect(Date.parse(body.fetchedAt)).toBeGreaterThan(NOW + 24 * 3600_000); // fresh, not the older full report
  });
});
