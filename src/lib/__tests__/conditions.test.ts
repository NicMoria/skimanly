import { describe, expect, it } from 'vitest';
import { snowFlags, weatherFlags, weatherLabel } from '@/lib/conditions';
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

  it('new snow: ≥ 20 cm orange, ≥ 40 cm red', () => {
    expect(sev(weatherFlags(day({ snowfallCm: 19, precipMm: 13 }), TOUR))).toEqual(['green']);
    const o = weatherFlags(day({ snowfallCm: 20, precipMm: 14 }), TOUR);
    expect(o).toEqual([{ severity: 'orange', text: expect.stringMatching(/New snow: ≈20 cm/) }]);
    expect(sev(weatherFlags(day({ snowfallCm: 40, precipMm: 28 }), TOUR))).toEqual(['red']);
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
