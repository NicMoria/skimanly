import { afterEach, describe, expect, it, vi } from 'vitest';
import { addDays } from '@/lib/format';
import { PAST_DAYS, getForecast, openMeteoUrl, toWeatherForecast, type OpenMeteoResponse } from '@/lib/server/weather';

const Q = { lat: 46.36, lon: 7.36, elevation: 3250 };

/** Open-Meteo-like response: `nDays` days from `first`, hourly local times; values vary by hour index. */
function fixture(first: string, nDays: number, opts: { precipSun?: boolean } = {}): OpenMeteoResponse {
  const dates = Array.from({ length: nDays }, (_, i) => addDays(first, i));
  const time = dates.flatMap((d) => Array.from({ length: 24 }, (_, h) => `${d}T${String(h).padStart(2, '0')}:00`));
  const hourly: Record<string, unknown> = {
    time,
    temperature_2m: time.map((_, i) => -10 + i / 100),
    wind_speed_10m: time.map((_, i) => i % 30),
    wind_gusts_10m: time.map((_, i) => (i % 30) + 10),
    freezing_level_height: time.map((t) => (t.endsWith('T12:00') ? 2600 : 1500)),
    snowfall: time.map((_, i) => (i % 4) * 0.11),
    cloud_cover: time.map(() => 50),
    weather_code: time.map(() => 3),
  };
  if (opts.precipSun !== false) {
    hourly.precipitation = time.map((_, i) => (i % 5) * 0.13);
    hourly.sunshine_duration = time.map((_, i) => (i % 3) * 1234);
  }
  return {
    elevation: 3250,
    daily: {
      time: dates,
      temperature_2m_max: dates.map((_, i) => i),
      temperature_2m_min: dates.map((_, i) => -i),
      snowfall_sum: dates.map(() => 1),
      precipitation_sum: dates.map(() => 2),
      wind_speed_10m_max: dates.map(() => 20),
      wind_gusts_10m_max: dates.map(() => 40),
      weather_code: dates.map(() => 3),
      sunrise: dates.map((d) => `${d}T08:00`),
      sunset: dates.map((d) => `${d}T16:40`),
    },
    hourly,
  };
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;

describe('Open-Meteo request', () => {
  it('asks for 3 past days, precipitation and sunshine', () => {
    const u = new URL(openMeteoUrl(Q));
    expect(PAST_DAYS).toBe(3);
    expect(u.searchParams.get('past_days')).toBe('3');
    expect(u.searchParams.get('forecast_days')).toBe('7');
    expect(u.searchParams.get('hourly')!.split(',')).toEqual(expect.arrayContaining(['precipitation', 'sunshine_duration']));
  });
});

describe('toWeatherForecast with past_days', () => {
  it('starts days and hourly today and moves the 72 h before to past', () => {
    const raw = fixture('2026-12-07', 10); // past_days=3 + 7 forecast days, today = Dec 10
    const f = toWeatherForecast(raw, Q, new Date('2026-12-10T10:00:00Z'));
    expect(f.days).toHaveLength(7);
    expect(f.days[0]).toMatchObject({ date: '2026-12-10', tMax: 3, tMin: -3, sunrise: '2026-12-10T08:00', freezingLevelMax: 2600 });
    expect(f.days[6].date).toBe('2026-12-16');

    expect(f.hourly.time).toHaveLength(168);
    expect(f.hourly.time[0]).toBe('2026-12-10T00:00');
    for (const k of ['temp', 'wind', 'gust', 'freezingLevel', 'snowfall', 'cloud', 'weatherCode', 'precip', 'sun'] as const) {
      expect(f.hourly[k]).toHaveLength(168);
    }
    const H = raw.hourly as Record<string, number[]>;
    expect(f.hourly.temp[0]).toBe(r1(H.temperature_2m[72]));
    expect(f.hourly.precip![1]).toBe(r1(H.precipitation[73]));
    expect(f.hourly.sun![2]).toBe(r2(H.sunshine_duration[74] / 3600));

    const p = f.past!;
    expect(p.time).toHaveLength(72);
    expect(p.time[0]).toBe('2026-12-07T00:00');
    expect(p.time[71]).toBe('2026-12-09T23:00');
    expect(Object.keys(p).sort()).toEqual(['freezingLevel', 'gust', 'precip', 'snowfall', 'sun', 'temp', 'time']);
    for (const k of ['temp', 'gust', 'freezingLevel', 'snowfall', 'precip', 'sun'] as const) expect(p[k]).toHaveLength(72);
    expect(p.temp[5]).toBe(r1(H.temperature_2m[5]));
    expect(p.gust[29]).toBe(H.wind_gusts_10m[29]);
    expect(p.freezingLevel[12]).toBe(2600);
    expect(p.snowfall[3]).toBe(r1(0.33));
    expect(p.precip.slice(0, 5)).toEqual([0, 0.1, 0.3, 0.4, 0.5]);
    expect(p.sun.slice(0, 3)).toEqual([0, 0.34, 0.69]); // 1234 s, 2468 s
  });

  it('uses the Zurich date just after local midnight, while UTC is still on the day before', () => {
    // 23:30 UTC on Dec 10 = 00:30 CET on Dec 11. Open-Meteo already answers for Dec 11 (from Dec 8).
    const f = toWeatherForecast(fixture('2026-12-08', 10), Q, new Date('2026-12-10T23:30:00Z'));
    expect(f.days[0].date).toBe('2026-12-11');
    expect(f.days).toHaveLength(7);
    expect(f.hourly.time[0]).toBe('2026-12-11T00:00');
    expect(f.past!.time).toHaveLength(72);
    expect(f.past!.time[71]).toBe('2026-12-10T23:00');
  });

  it('uses the Zurich date in summer time too', () => {
    // 22:30 UTC on Jun 30 = 00:30 CEST on Jul 1.
    const f = toWeatherForecast(fixture('2026-06-28', 10), Q, new Date('2026-06-30T22:30:00Z'));
    expect(f.days[0].date).toBe('2026-07-01');
    expect(f.hourly.time[0]).toBe('2026-07-01T00:00');
    expect(f.past!.time).toHaveLength(72);
  });

  it('fills a gap at today 00:00 from the last past hour; the history is left out (a gap before now)', () => {
    const raw = fixture('2026-12-07', 10);
    const temps = (raw.hourly as Record<string, (number | null)[]>).temperature_2m;
    temps[72] = null;
    const f = toWeatherForecast(raw, Q, new Date('2026-12-10T10:00:00Z'));
    expect(f.hourly.temp[0]).toBeCloseTo(temps[71] as number, 1); // the last past hour, rounded
    expect('past' in f).toBe(false);
  });

  it('a gap later today (beyond 3 h after now) keeps the history; within 3 h it does not', () => {
    const at = (h: number) => {
      const raw = fixture('2026-12-07', 10);
      (raw.hourly as Record<string, (number | null)[]>).wind_gusts_10m[72 + h] = null;
      return toWeatherForecast(raw, Q, new Date('2026-12-10T10:00:00Z')); // 11:00 local
    };
    expect(at(20).past!.time).toHaveLength(72);
    expect(at(15).past!.time).toHaveLength(72);
    expect('past' in at(14)).toBe(false); // 14:00: within the 3 h a cached forecast may be read in
    expect('past' in at(11)).toBe(false); // the hour in progress
  });

  it('leaves past out when the upstream has no past hours', () => {
    const f = toWeatherForecast(fixture('2026-12-10', 7), Q, new Date('2026-12-10T10:00:00Z'));
    expect('past' in f).toBe(false);
    expect(f.days[0].date).toBe('2026-12-10');
    expect(f.hourly.time).toHaveLength(168);
    expect(f.hourly.precip).toHaveLength(168);
    expect(f.hourly.sun).toHaveLength(168);
  });

  it('leaves past, precip and sun out when the upstream has no precipitation or sunshine', () => {
    const f = toWeatherForecast(fixture('2026-12-07', 10, { precipSun: false }), Q, new Date('2026-12-10T10:00:00Z'));
    expect('past' in f).toBe(false);
    expect('precip' in f.hourly).toBe(false);
    expect('sun' in f.hourly).toBe(false);
    expect(f.hourly.time[0]).toBe('2026-12-10T00:00');
  });

  // Open-Meteo sends a variable it can't give as an array of nulls; filled with 0 it would read as calm, dry, sunless.
  const NOW_DEC10 = new Date('2026-12-10T10:00:00Z');
  const withSeries = (key: string, at: (i: number, t: string) => number | null) => {
    const raw = fixture('2026-12-07', 10);
    const h = raw.hourly as Record<string, unknown[]> & { time: string[] };
    h[key] = h.time.map((t, i) => at(i, t));
    return raw;
  };

  it('leaves past out when the gust series is all null (C6)', () => {
    const f = toWeatherForecast(withSeries('wind_gusts_10m', () => null), Q, NOW_DEC10);
    expect('past' in f).toBe(false);
    expect(f.hourly.time[0]).toBe('2026-12-10T00:00');
  });

  it.each(['temperature_2m', 'freezing_level_height', 'snowfall'])('leaves past out when %s is all null (C6)', (key) => {
    expect('past' in toWeatherForecast(withSeries(key, () => null), Q, NOW_DEC10)).toBe(false);
  });

  it('leaves past and hourly precip out when precipitation is all null (C6)', () => {
    const f = toWeatherForecast(withSeries('precipitation', () => null), Q, NOW_DEC10);
    expect('past' in f).toBe(false);
    expect('precip' in f.hourly).toBe(false);
    expect(f.hourly.sun).toHaveLength(168);
  });

  it('leaves past and hourly sun out when sunshine is all null (C6)', () => {
    const f = toWeatherForecast(withSeries('sunshine_duration', () => null), Q, NOW_DEC10);
    expect('past' in f).toBe(false);
    expect('sun' in f.hourly).toBe(false);
    expect(f.hourly.precip).toHaveLength(168);
  });

  it('leaves past out when a past series misses even one hour up to now (C6)', () => {
    // A filled gap could hide the gust peak: one null hour among 72 is enough.
    expect('past' in toWeatherForecast(withSeries('wind_gusts_10m', (i) => (i === 40 ? null : 50)), Q, NOW_DEC10)).toBe(false);
    expect('past' in toWeatherForecast(withSeries('wind_gusts_10m', (i) => (i === 72 + 3 ? null : 50)), Q, NOW_DEC10)).toBe(false);
    expect(toWeatherForecast(withSeries('wind_gusts_10m', () => 50), Q, NOW_DEC10).past!.time).toHaveLength(72);
  });

  it('leaves hourly precip and past out when precipitation is null from today on (C6)', () => {
    const f = toWeatherForecast(withSeries('precipitation', (i) => (i < 72 ? 0.2 : null)), Q, NOW_DEC10);
    expect('precip' in f.hourly).toBe(false);
    expect('past' in f).toBe(false); // today's hours would read as "no rain"
  });

  it('keeps hourly precip and sun with a few gaps, but not the history (C6)', () => {
    const gap = (i: number) => i % 24 === 5; // one null hour a day (96 %)
    const raw = withSeries('precipitation', (i) => (gap(i) ? null : 0.1));
    const h = raw.hourly as Record<string, unknown[]>;
    for (const k of ['sunshine_duration', 'wind_gusts_10m', 'temperature_2m', 'freezing_level_height', 'snowfall']) {
      h[k] = h[k].map((v, i) => (gap(i) ? null : v));
    }
    const f = toWeatherForecast(raw, Q, NOW_DEC10);
    expect('past' in f).toBe(false);
    expect(f.hourly.precip).toHaveLength(168);
    expect(f.hourly.sun).toHaveLength(168);
  });

  it('turns sunshine seconds into hours between 0 and 1', () => {
    const raw = fixture('2026-12-10', 1);
    (raw.hourly as Record<string, (number | null)[]>).sunshine_duration = [3600, 4000, -5, null, 1800, ...Array(19).fill(0)];
    const f = toWeatherForecast(raw, Q, new Date('2026-12-10T10:00:00Z'));
    expect(f.hourly.sun!.slice(0, 5)).toEqual([1, 1, 0, 0, 0.5]);
  });
});

describe('getForecast', () => {
  afterEach(() => vi.restoreAllMocks());

  it('refuses an upstream answer without today', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(fixture('2020-01-01', 3))));
    await expect(getForecast({ lat: 46.01, lon: 7.01, elevation: 2000 })).rejects.toThrow('no data from today');
  });
});
