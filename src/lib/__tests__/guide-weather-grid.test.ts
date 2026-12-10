import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WEATHER_GRID, createSummitLookup, getForecast, snapWeatherQuery } from '@/lib/server/weather';

// Lives under the guide-* name because that is the test area of the AI guide + weather proxy work.
const openMeteo = {
  elevation: 3250,
  daily: { time: ['2026-12-09'], temperature_2m_max: [-5], temperature_2m_min: [-9], sunrise: ['2026-12-09T08:01'], sunset: ['2026-12-09T16:43'] },
  hourly: { time: ['2026-12-09T00:00'], temperature_2m: [-8], freezing_level_height: [1800] },
};

// The forecast starts at today (Europe/Zurich): pin the clock to the fixture's day.
beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-09T10:00:00Z') }));
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('weather grid', () => {
  it('snaps to 0.01° and 50 m', () => {
    expect(WEATHER_GRID).toEqual({ deg: 0.01, elM: 50 });
    expect(snapWeatherQuery({ lat: 46.355, lon: 7.361, elevation: 3248 })).toEqual({ lat: 46.36, lon: 7.36, elevation: 3250 });
    expect(snapWeatherQuery({ lat: 46.3549, lon: 7.3649, elevation: 3224 })).toEqual({ lat: 46.35, lon: 7.36, elevation: 3200 });
    expect(snapWeatherQuery({ lat: 46.3, lon: 7.3, elevation: null })).toEqual({ lat: 46.3, lon: 7.3, elevation: null });
    expect(snapWeatherQuery({ lat: 46.3, lon: 7.3, elevation: 4790 }).elevation).toBe(4800);
    expect(snapWeatherQuery({ lat: 46.3, lon: 7.3, elevation: 10 }).elevation).toBe(0);
  });

  it('serves nearby requests from one upstream call, with the same response shape', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(openMeteo), { status: 200 }));
    const a = await getForecast({ lat: 45.501, lon: 6.001, elevation: 3248 });
    const b = await getForecast({ lat: 45.502, lon: 6.003, elevation: 3262 });
    expect(spy).toHaveBeenCalledTimes(1);
    const url = new URL(String(spy.mock.calls[0][0]));
    expect(url.searchParams.get('latitude')).toBe('45.5');
    expect(url.searchParams.get('longitude')).toBe('6');
    expect(url.searchParams.get('elevation')).toBe('3250');
    expect(b).toBe(a);
    expect(Object.keys(a).sort()).toEqual(['days', 'elevation', 'fetchedAt', 'hourly', 'lat', 'lon']);
    expect(a).toMatchObject({ lat: 45.5, lon: 6, elevation: 3250 });
    await getForecast({ lat: 45.52, lon: 6.003, elevation: 3248 });
    expect(spy).toHaveBeenCalledTimes(2);
  });
});

describe('summit lookup', () => {
  const lookup = createSummitLookup([
    { lat: 46.35476, lon: 7.36082, el: 3248 },
    { lat: 46.356, lon: 7.362, el: 3120 }, // fore-summit in the same cell
    { lat: 46.83102, lon: 8.68046, el: 2415 },
  ]);

  it('serves known summits, whatever precision the client sends', () => {
    expect(lookup({ lat: 46.355, lon: 7.361, elevation: 3248 })).toEqual({ lat: 46.35, lon: 7.36, elevation: 3250 });
    expect(lookup({ lat: 46.35, lon: 7.36, elevation: 3250 })).toEqual({ lat: 46.35, lon: 7.36, elevation: 3250 });
    expect(lookup({ lat: 46.356, lon: 7.362, elevation: 3120 })).toEqual({ lat: 46.36, lon: 7.36, elevation: 3100 });
    expect(lookup({ lat: 46.831, lon: 8.68, elevation: null })).toEqual({ lat: 46.83, lon: 8.68, elevation: 2400 });
  });

  it('maps every variation near a summit to one query and refuses other points', () => {
    const a = lookup({ lat: 46.832, lon: 8.681, elevation: 10 });
    const b = lookup({ lat: 46.8305, lon: 8.6799, elevation: 4000 });
    expect(a).toEqual(b);
    expect(lookup({ lat: 46.84, lon: 8.68, elevation: 2415 })).toBeNull();
    expect(lookup({ lat: 46.0, lon: 7.0, elevation: 2000 })).toBeNull();
  });

  it('covers every summit of the real tour index', async () => {
    const { default: idx } = await import('@/data/tours-index.full.json');
    const tours = (idx as unknown as { tours: { lat: number; lon: number; el: number }[] }).tours;
    const real = createSummitLookup(tours);
    const missed = tours.filter(
      (t) =>
        !real({ lat: Number(t.lat.toFixed(3)), lon: Number(t.lon.toFixed(3)), elevation: Math.round(t.el) }) ||
        !real({ lat: Number(t.lat.toFixed(2)), lon: Number(t.lon.toFixed(2)), elevation: Math.round(t.el / 50) * 50 }),
    );
    expect(missed).toEqual([]);
  });
});

describe('GET /api/weather', () => {
  const get = async (qs: string, ip = '198.51.100.50') => {
    const { GET } = await import('@/app/api/weather/route');
    const url = new URL(`https://skimanly.com/api/weather?${qs}`);
    const req = Object.assign(new Request(url, { headers: { 'x-forwarded-for': ip } }), { nextUrl: url });
    return GET(req as never);
  };

  it('serves summits only and limits upstream calls per IP', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(openMeteo), { status: 200 }));
    expect((await get('lat=46.0&lon=7.0&elevation=2000')).status).toBe(400);
    expect(spy).not.toHaveBeenCalled();

    const { default: idx } = await import('@/data/tours-index.full.json');
    const tours = (idx as unknown as { tours: { lat: number; lon: number; el: number }[] }).tours;
    const seen = new Set<string>();
    const distinct = tours.filter((t) => {
      const k = `${t.lat.toFixed(2)},${t.lon.toFixed(2)},${Math.round(t.el / 50)}`;
      return seen.has(k) ? false : (seen.add(k), true);
    });
    const qs = (t: { lat: number; lon: number; el: number }) => `lat=${t.lat.toFixed(4)}&lon=${t.lon.toFixed(4)}&elevation=${Math.round(t.el)}`;
    const ok = await get(qs(distinct[0]));
    expect(ok.status).toBe(200);
    // A memo hit is free: the same summit again does not count.
    for (let i = 0; i < 5; i++) expect((await get(qs(distinct[0]))).status).toBe(200);
    const statuses: number[] = [];
    for (let i = 1; i <= 60; i++) statuses.push((await get(qs(distinct[i]))).status);
    expect(statuses.slice(0, 59).every((s) => s === 200)).toBe(true);
    expect(statuses[59]).toBe(429);
    // Another client is not affected.
    expect((await get(qs(distinct[61]), '198.51.100.51')).status).toBe(200);
  });
});
