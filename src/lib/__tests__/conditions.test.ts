import { describe, expect, it } from 'vitest';
import { dailySnowCurrent, forecastNewSnowCm, snowFlags, weatherFlags, weatherLabel } from '@/lib/conditions';
import type { DayWeather, SnowStation, WeatherForecast } from '@/lib/types';

const TOUR = { el: 3000, lo: 1500, hi: 3000 };

function day(p: Partial<DayWeather> = {}): DayWeather {
  return {
    date: '2026-12-10',
    tMin: -8,
    tMax: -2,
    snowfallCm: 0,
    precipMm: 0,
    windMax: 15,
    gustMax: 30,
    freezingLevelMax: 1800,
    weatherCode: 1,
    sunrise: '2026-12-10T08:05',
    sunset: '2026-12-10T16:40',
    ...p,
  };
}

const sev = (flags: { severity: string }[]) => flags.map((f) => f.severity);
const texts = (flags: { text: string }[]) => flags.map((f) => f.text).join(' | ');

describe('weatherFlags', () => {
  it('one green "good conditions" flag when nothing is flagged', () => {
    const f = weatherFlags(day(), TOUR);
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe('green');
    expect(f[0].text).toMatch(/^Good conditions: Mainly clear, −8 °C to −2 °C, gusts 30 km\/h/);
  });

  it('new snow: ≥ 20 cm orange, ≥ 40 cm red (near 0 °C the model figure stands)', () => {
    const mild = { tMin: 0, tMax: 2 };
    expect(sev(weatherFlags(day({ ...mild, snowfallCm: 19, precipMm: 13 }), TOUR))).toEqual(['green']);
    const o = weatherFlags(day({ ...mild, snowfallCm: 20, precipMm: 14 }), TOUR);
    expect(o).toEqual([{ severity: 'orange', text: expect.stringMatching(/New snow: ≈20 cm/) }]);
    expect(sev(weatherFlags(day({ ...mild, snowfallCm: 40, precipMm: 28 }), TOUR))).toEqual(['red']);
  });

  it('new snow: cold snow is lighter, so the model figure is raised (warns earlier)', () => {
    // −8…−2 °C: 11 cm by Open-Meteo's 0.7 cm/mm ≈ 21 cm of new snow
    const o = weatherFlags(day({ snowfallCm: 11, precipMm: 15.7 }), TOUR);
    expect(o).toEqual([{ severity: 'orange', text: expect.stringMatching(/New snow: ≈21 cm/) }]);
    expect(sev(weatherFlags(day({ snowfallCm: 22, precipMm: 31.4 }), TOUR))).toEqual(['red']);
    // the rain split keeps the model's own snowfall: no rain here
    expect(texts(o)).not.toMatch(/Rain/);
  });

  it('heavy daytime cloud is not flagged separately when the raised new snow is already flagged', () => {
    const hourly: WeatherForecast['hourly'] = {
      time: ['2026-12-10T08:00', '2026-12-10T12:00'],
      temp: [-5, -4],
      wind: [10, 10],
      gust: [20, 20],
      freezingLevel: [1500, 1500],
      snowfall: [1, 1],
      cloud: [100, 100],
      weatherCode: [71, 71],
    };
    const f = weatherFlags(day({ snowfallCm: 12, precipMm: 17, weatherCode: 71 }), TOUR, hourly);
    expect(texts(f)).toMatch(/New snow: ≈23 cm/);
    expect(texts(f)).not.toMatch(/Poor visibility/);
  });

  it('wind: gusts ≥ 60 km/h orange, ≥ 90 km/h red; daytime hourly gusts can raise it', () => {
    expect(sev(weatherFlags(day({ gustMax: 59 }), TOUR))).toEqual(['green']);
    expect(texts(weatherFlags(day({ gustMax: 60 }), TOUR))).toMatch(/Strong wind: gusts up to 60 km\/h/);
    expect(sev(weatherFlags(day({ gustMax: 90 }), TOUR))).toEqual(['red']);
    const hourly: WeatherForecast['hourly'] = {
      time: ['2026-12-10T06:00', '2026-12-10T11:00', '2026-12-11T11:00'],
      temp: [-5, -3, -1],
      wind: [10, 30, 10],
      gust: [120, 70, 120],
      freezingLevel: [1500, 1600, 1700],
      snowfall: [0, 0, 0],
      cloud: [10, 10, 10],
      weatherCode: [1, 1, 1],
    };
    // 06:00 and the next day are outside the daytime window → 70 km/h
    expect(texts(weatherFlags(day({ gustMax: 40 }), TOUR, hourly))).toMatch(/gusts up to 70 km\/h/);
  });

  it('warming: freezing level above the route high point with tMax > 0 → start early', () => {
    const f = weatherFlags(day({ freezingLevelMax: 3320, tMax: 3 }), TOUR);
    expect(f).toEqual([{ severity: 'orange', text: expect.stringMatching(/freezing level up to ≈3300 m.*start early/) }]);
    expect(sev(weatherFlags(day({ freezingLevelMax: 2900, tMax: 3 }), TOUR))).toEqual(['green']);
    expect(sev(weatherFlags(day({ freezingLevelMax: 3320, tMax: 0 }), TOUR))).toEqual(['green']);
  });

  it('rain on snow below the freezing level → orange', () => {
    const f = weatherFlags(day({ precipMm: 12, snowfallCm: 2, freezingLevelMax: 2400, tMax: 1 }), TOUR);
    expect(texts(f)).toMatch(/Rain on snow up to ≈2400 m \(9 mm\)/);
    // all precipitation fell as snow → no rain flag
    expect(texts(weatherFlags(day({ precipMm: 7, snowfallCm: 5, freezingLevelMax: 2400 }), TOUR))).not.toMatch(/Rain/);
    // freezing level below the route → no rain on the route
    expect(texts(weatherFlags(day({ precipMm: 12, freezingLevelMax: 1200 }), TOUR))).not.toMatch(/Rain/);
  });

  it('poor visibility: fog / heavy snowfall codes or heavy daytime cloud', () => {
    expect(texts(weatherFlags(day({ weatherCode: 45 }), TOUR))).toMatch(/Poor visibility: fog/);
    expect(texts(weatherFlags(day({ weatherCode: 75 }), TOUR))).toMatch(/Poor visibility: heavy snowfall/);
    const hourly: WeatherForecast['hourly'] = {
      time: ['2026-12-10T08:00', '2026-12-10T12:00', '2026-12-10T15:00'],
      temp: [-5, -3, -4],
      wind: [10, 10, 10],
      gust: [20, 20, 20],
      freezingLevel: [1500, 1500, 1500],
      snowfall: [0, 0, 0],
      cloud: [95, 100, 90],
      weatherCode: [3, 3, 3],
    };
    expect(texts(weatherFlags(day({ weatherCode: 3 }), TOUR, hourly))).toMatch(/Poor visibility likely: 100 % cloud cover/);
  });

  it('very cold at ≤ −20 °C', () => {
    expect(texts(weatherFlags(day({ tMin: -20 }), TOUR))).toMatch(/Very cold: down to −20 °C/);
    expect(sev(weatherFlags(day({ tMin: -19 }), TOUR))).toEqual(['green']);
  });

  it('sorts red before orange', () => {
    const f = weatherFlags(day({ tMin: -25, gustMax: 95 }), TOUR);
    expect(sev(f)).toEqual(['red', 'orange']);
  });
});

describe('snowFlags', () => {
  const NOW = Date.parse('2026-12-10T08:00:00Z');
  const st = (p: Partial<SnowStation>): SnowStation => ({
    code: 'WFJ2',
    label: 'Weissfluhjoch',
    lat: 46.83,
    lon: 9.81,
    elevation: 2536,
    hs: 120,
    hs24: 5,
    ta: -6,
    vw: 10,
    vwMax: 30,
    time: '2026-12-10T07:30:00Z',
    ...p,
  });

  it('≥ 20 cm new snow in 24 h at the nearest station → orange (≥ 40 red)', () => {
    expect(snowFlags([st({ hs24: 25 })], NOW)).toEqual([
      { severity: 'orange', text: '+25 cm of new snow in 24 h at Weissfluhjoch (2536 m)' },
    ]);
    expect(sev(snowFlags([st({ hs24: 45 })], NOW))).toEqual(['red']);
    expect(sev(snowFlags([st({ hs24: 19 })], NOW))).toEqual(['green']);
  });

  it('falls back to the next station when the nearest has no value; ignores stale data', () => {
    const f = snowFlags([st({ code: 'A', label: 'Near', hs24: null }), st({ code: 'B', label: 'Far', hs24: 30 })], NOW);
    expect(texts(f)).toMatch(/at Far/);
    expect(snowFlags([st({ hs24: 50, time: '2026-12-07T08:00:00Z' })], NOW)).toEqual([]);
  });

  it('strong measured wind and thin snow cover', () => {
    expect(texts(snowFlags([st({ vwMax: 72 })], NOW))).toMatch(/gusts 72 km\/h at Weissfluhjoch/);
    expect(texts(snowFlags([st({ hs: 12 })], NOW))).toMatch(/Thin snow cover: 12 cm/);
  });

  it('green snow-depth info when nothing is flagged', () => {
    expect(snowFlags([st({})], NOW)).toEqual([
      { severity: 'green', text: 'Snow depth 120 cm at Weissfluhjoch (2536 m), +5 cm in 24 h' },
    ]);
    expect(snowFlags([], NOW)).toEqual([]);
    // the same 24 h figure as the flag and the station rows: SLF's daily value when it is higher than the change
    expect(snowFlags([st({ hs24: 3, hn: [0, 0, 0, 0, 0, 0, 12] })], NOW)).toEqual([
      { severity: 'green', text: 'Snow depth 120 cm at Weissfluhjoch (2536 m), +12 cm in 24 h' },
    ]);
  });
});

describe('snowFlags: cautious station choice', () => {
  const NOW = Date.parse('2026-12-10T08:00:00Z');
  const st = (p: Partial<SnowStation>): SnowStation => ({
    code: 'X',
    label: 'X',
    lat: 46.8,
    lon: 9.8,
    elevation: 2300,
    hs: 100,
    hs24: 0,
    ta: -6,
    vw: 10,
    vwMax: 20,
    time: '2026-12-10T07:30:00Z',
    type: 'SNOW_FLAT',
    ...p,
  });

  it('24 h new snow: the higher of the depth change and SLF daily new snow, the most of any station', () => {
    const f = snowFlags(
      [st({ label: 'Near', hs24: 8, hn: [0, 0, 0, 0, 0, 0, 12] }), st({ label: 'Far', hs24: 4, hn: [0, 0, 0, 0, 0, 0, 26] })],
      NOW,
    );
    expect(f).toEqual([{ severity: 'orange', text: '+26 cm of new snow in 24 h at Far (2300 m)' }]);
    expect(texts(snowFlags([st({ hs24: 42, hn: [0, 0, 0, 0, 0, 0, 30] })], NOW))).toMatch(/^\+42 cm of new snow in 24 h/);
    // a null last day is not 0: the depth change still counts
    expect(texts(snowFlags([st({ hs24: 21, hn: [0, 0, 0, 0, 0, 0, null] })], NOW))).toMatch(/\+21 cm of new snow in 24 h/);
  });

  it('3-day new snow is flagged only when it is more severe than the 24 h flag', () => {
    const three = snowFlags([st({ label: 'A', hs24: 5, hn: [0, 0, 0, 0, 10, 8, 4] })], NOW);
    expect(three).toEqual([
      {
        severity: 'orange',
        text: '+22 cm of new snow in 3 days at A (2300 m) — fresh snow and drifts are easy to trigger',
      },
    ]);
    // 24 h already orange, 3 days red → both
    const both = snowFlags([st({ label: 'A', hs24: 0, hn: [0, 0, 0, 0, 12, 10, 22] })], NOW);
    expect(sev(both)).toEqual(['red', 'orange']);
    expect(texts(both)).toMatch(/\+44 cm of new snow in 3 days at A/);
    // 24 h and 3 days both orange → the 24 h flag only
    const same = snowFlags([st({ label: 'A', hs24: 0, hn: [0, 0, 0, 0, 0, 2, 22] })], NOW);
    expect(same).toEqual([{ severity: 'orange', text: '+22 cm of new snow in 24 h at A (2300 m)' }]);
    // nulls are left out of the sum (a lower bound), the highest station wins
    const f = snowFlags([st({ label: 'A', hn: [null, null, null, null, 12, null, 9] }), st({ label: 'B', hn: [0, 0, 0, 0, 1, 1, 1] })], NOW);
    expect(texts(f)).toMatch(/\+21 cm of new snow in 3 days at A/);
  });

  it('wind: the strongest of the 30-min and 24 h gusts at any fresh station', () => {
    const f = snowFlags([st({ label: 'Calm', vwMax: 20, gustMax: 30 }), st({ label: 'Gusty', vwMax: 40, gustMax: 66 })], NOW);
    expect(f).toEqual([{ severity: 'orange', text: 'Strong wind measured: gusts 66 km/h at Gusty (2300 m) — snow is being drifted' }]);
    expect(sev(snowFlags([st({ gustMax: 59 })], NOW))).toEqual(['green']);
  });

  it('thin snow: the lowest of the flat-field stations and the nearest station, whatever its type', () => {
    const f = snowFlags([st({ label: 'High', elevation: 2600, hs: 90 }), st({ label: 'Low', elevation: 1700, hs: 18 })], NOW);
    expect(texts(f)).toMatch(/Thin snow cover: 18 cm at Low \(1700 m\)/);
    // the nearest station is a slope station: its thin reading counts, a flat-field depth further away doesn't cancel it
    const nearSlope = snowFlags(
      [st({ label: 'SLOPE', type: 'SNOW_SLOPE', hs: 8, elevation: 2500 }), st({ label: 'FLAT', hs: 80, elevation: 2100 })],
      NOW,
    );
    expect(nearSlope).toEqual([{ severity: 'orange', text: 'Thin snow cover: 8 cm at SLOPE (2500 m) — watch for rocks' }]);
    // a slope station that isn't the nearest (with a depth) doesn't count: slopes read bare ground on sunny days
    const farSlope = snowFlags([st({ label: 'Flat', hs: 80 }), st({ label: 'Slope', type: 'SNOW_SLOPE', hs: 0 })], NOW);
    expect(farSlope).toEqual([{ severity: 'green', text: 'Snow depth 80 cm at Flat (2300 m)' }]);
    // the nearest without a depth is skipped: the next one with a depth is the nearest
    const skip = snowFlags(
      [st({ label: 'NoHs', type: 'SNOW_SLOPE', hs: null }), st({ label: 'Slope', type: 'SNOW_SLOPE', hs: 5 }), st({ label: 'Flat', hs: 80 })],
      NOW,
    );
    expect(texts(skip)).toMatch(/^Thin snow cover: 5 cm at Slope/);
    // only slope stations: they all count, never a green line for a thin reading
    const onlySlope = snowFlags([st({ label: 'Slope', type: 'SNOW_SLOPE', hs: 12 })], NOW);
    expect(onlySlope).toEqual([{ severity: 'orange', text: 'Thin snow cover: 12 cm at Slope (2300 m) — watch for rocks' }]);
    const slopes = snowFlags([st({ label: 'S1', type: 'SNOW_SLOPE', hs: 80 }), st({ label: 'S2', type: 'SNOW_SLOPE', hs: 12 })], NOW);
    expect(texts(slopes)).toMatch(/^Thin snow cover: 12 cm at S2/);
  });

  it('never a green line next to a warning; stale stations are ignored for every flag', () => {
    const f = snowFlags([st({ hs: 120, hs24: 2 }), st({ label: 'Old', hs24: 60, vwMax: 99, hs: 5, time: '2026-12-08T12:00:00Z' })], NOW);
    expect(f).toEqual([{ severity: 'green', text: 'Snow depth 120 cm at X (2300 m), +2 cm in 24 h' }]);
    const w = snowFlags([st({ hs: 120, hs24: 25 })], NOW);
    expect(sev(w)).toEqual(['orange']);
  });
});

describe('dailySnowCurrent', () => {
  // 2026-12-10 13:00 Zurich
  const NOW = Date.parse('2026-12-10T12:00:00Z');
  const week = (last: string) => Array.from({ length: 7 }, (_, i) => new Date(Date.parse(`${last}T00:00:00Z`) - (6 - i) * 864e5).toISOString().slice(0, 10));

  it('is current when SLF’s last day is today or yesterday (Europe/Zurich)', () => {
    expect(dailySnowCurrent(week('2026-12-10'), NOW)).toBe(true);
    expect(dailySnowCurrent(week('2026-12-09'), NOW)).toBe(true);
  });

  it('is out of date from 2 days back, and missing data is never current', () => {
    expect(dailySnowCurrent(week('2026-12-08'), NOW)).toBe(false);
    expect(dailySnowCurrent(week('2026-12-07'), NOW)).toBe(false);
    expect(dailySnowCurrent([], NOW)).toBe(false);
    expect(dailySnowCurrent(undefined, NOW)).toBe(false);
    expect(dailySnowCurrent(null, NOW)).toBe(false);
    expect(dailySnowCurrent(['garbage'], NOW)).toBe(false);
  });

  it('uses the Zurich date, not UTC', () => {
    // 2026-12-10 23:30 UTC = 2026-12-11 00:30 Zurich: the 9th is now 2 days back
    const lateUtc = Date.parse('2026-12-10T23:30:00Z');
    expect(dailySnowCurrent(week('2026-12-09'), lateUtc)).toBe(false);
    expect(dailySnowCurrent(week('2026-12-10'), lateUtc)).toBe(true);
  });
});

describe('forecastNewSnowCm', () => {
  it('raises Open-Meteo snowfall for cold snow (Hedstrom & Pomeroy density), never lowers it', () => {
    // −5 °C: ρ ≈ 75 kg/m³ → 10 cm (14.3 mm) ≈ 19 cm
    expect(forecastNewSnowCm(day({ snowfallCm: 10, tMin: -8, tMax: -2 }))).toBeCloseTo(18.96, 1);
    // colder than −20 °C is clamped: ≈ 2.1×
    expect(forecastNewSnowCm(day({ snowfallCm: 10, tMin: -30, tMax: -25 }))).toBeCloseTo(21.03, 1);
    // near 0 °C and warmer the model figure stands
    expect(forecastNewSnowCm(day({ snowfallCm: 10, tMin: 0, tMax: 4 }))).toBe(10);
    expect(forecastNewSnowCm(day({ snowfallCm: 0 }))).toBe(0);
    expect(forecastNewSnowCm(day({ snowfallCm: NaN }))).toBe(0);
    expect(forecastNewSnowCm(day({ snowfallCm: 10, tMin: NaN, tMax: NaN }))).toBe(10);
  });
});

describe('weatherLabel', () => {
  it('maps WMO codes', () => {
    expect(weatherLabel(0)).toBe('Clear sky');
    expect(weatherLabel(3)).toBe('Overcast');
    expect(weatherLabel(45)).toBe('Fog');
    expect(weatherLabel(75)).toBe('Heavy snow');
    expect(weatherLabel(86)).toBe('Heavy snow showers');
    expect(weatherLabel(95)).toBe('Thunderstorm');
    expect(weatherLabel(42)).toBe('Unsettled');
  });
});
