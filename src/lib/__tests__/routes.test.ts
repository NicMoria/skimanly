import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { FRESH_STEPS, SNOW_STEPS, difficultyRank, estimateSnow, estimateSnowDepth, sameSummitRoutes, summitKey } from '@/lib/routes';
import type { SnowStation, TourIndexFile } from '@/lib/types';

const idx = JSON.parse(readFileSync('public/data/tours-index.json', 'utf8')) as TourIndexFile;
const byId = (id: string) => idx.tours.find((t) => t.id === id)!;

describe('sameSummitRoutes', () => {
  it('groups every route to the Wildhorn, the open one included, easiest first', () => {
    const g = sameSummitRoutes(idx.tours, byId('st-2943'));
    expect(g.map((t) => t.id).sort()).toEqual(['st-1483', 'st-2943', 'st-2979'].sort());
    expect(g.map((t) => difficultyRank(t.d))).toEqual([...g.map((t) => difficultyRank(t.d))].sort((a, b) => a - b));
  });

  it('does not group different goals that share a high point (hut routes from the Jungfraujoch)', () => {
    const g = sameSummitRoutes(idx.tours, byId('st-416')); // Konkordiahütte vom Jungfraujoch
    expect(g.every((t) => summitKey(t.n) === summitKey('Konkordiahütte SAC'))).toBe(true);
    expect(g.some((t) => t.id === 'st-466')).toBe(false); // Berglihütte
  });

  it('a summit with one route is a group of one; the cap keeps the open route', () => {
    const lone = idx.tours.find((t) => sameSummitRoutes(idx.tours, t).length === 1)!;
    expect(sameSummitRoutes(idx.tours, lone)).toEqual([lone]);
    const g = sameSummitRoutes(idx.tours, byId('st-2943'), 1);
    expect(g.map((t) => t.id)).toEqual(['st-2943']);
  });
});

describe('difficultyRank', () => {
  it('orders SAC grades with modifiers; unknown last', () => {
    const order = ['L', 'WS-', 'WS', 'WS+', 'ZS-', 'ZS', 'S+', 'SS', 'AS', 'EX', ''];
    const ranks = order.map(difficultyRank);
    expect([...ranks].sort((a, b) => a - b)).toEqual(ranks);
    expect(difficultyRank('S')).toBeLessThan(difficultyRank('SS'));
  });
});

describe('estimateSnowDepth', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  const tour = { lat: 46.5, lon: 8.0, slat: 46.5, slon: 8.0, lo: 1800, hi: 2600 };
  const st = (code: string, dLatKm: number, elevation: number, hs: number | null, time = '2026-12-09T11:30:00Z'): SnowStation => ({
    code, label: code, lat: 46.5 + dLatKm / 111.2, lon: 8.0, elevation, hs, hs24: null, ta: null, vw: null, vwMax: null, time,
  });

  it('averages the two best stations by distance and elevation', () => {
    const e = estimateSnowDepth(tour, [st('A', 5, 2200, 100), st('B', 8, 2300, 60), st('C', 20, 1000, 0)], now)!;
    expect(e.stations.map((s) => s.code)).toEqual(['A', 'B']);
    expect(e.hs).toBe(80);
  });

  it('ignores stations that are far, stale or without a reading', () => {
    const stations = [st('far', 40, 2200, 150), st('old', 3, 2200, 150, '2026-12-01T00:00:00Z'), st('none', 2, 2200, null)];
    expect(estimateSnowDepth(tour, stations, now)).toBeNull();
  });
});

describe('estimateSnow', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  const tour = { lat: 46.5, lon: 8.0, slat: 46.5, slon: 8.0, lo: 1800, hi: 2600 };
  const DATES = ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'];
  const st = (code: string, dKm: number, elevation: number, hs: number | null, p: Partial<SnowStation> = {}): SnowStation => ({
    code, label: code, lat: 46.5 + dKm / 111.2, lon: 8.0, elevation, hs, hs24: null, ta: null, vw: null, vwMax: null,
    time: '2026-12-10T11:30:00Z', type: 'SNOW_FLAT', ...p,
  });

  it('skips slope stations and data older than 36 h; returns up to 3 ranked stations', () => {
    const e = estimateSnow(
      tour,
      {
        stations: [
          st('SLOPE', 1, 2200, 5, { type: 'SNOW_SLOPE' }),
          st('OLD', 1, 2200, 5, { time: '2026-12-08T22:00:00Z' }), // 38 h
          st('A', 5, 2200, 100),
          st('B', 8, 2300, 60),
          st('C', 10, 2100, 40),
          st('D', 20, 1000, 0),
        ],
        dailyDates: DATES,
      },
      now,
    )!;
    expect(e.stations.map((s) => s.code)).toEqual(['A', 'B', 'C']);
    expect(e.hs).toBe(80);
    expect([e.elMin, e.elMax]).toEqual([2200, 2300]);
    // the old wrapper keeps working: the best 2
    expect(estimateSnowDepth(tour, [st('A', 5, 2200, 100), st('B', 8, 2300, 60), st('C', 10, 2100, 40)], now)).toEqual({
      hs: 80,
      stations: [expect.objectContaining({ code: 'A' }), expect.objectContaining({ code: 'B' })],
    });
  });

  it('new snow per day is the mean of the best 2 (nulls left out, never read as 0)', () => {
    const e = estimateSnow(
      tour,
      {
        stations: [
          st('A', 5, 2200, 100, { hn: [0, 0, 4, 0, 10, null, 6] }),
          st('B', 8, 2300, 60, { hn: [0, 0, 6, 0, 20, 8, null] }),
          st('C', 10, 2100, 40, { hn: [0, 0, 0, 0, 30, 20, 10] }), // third: only for hnMax3
        ],
        dailyDates: DATES,
      },
      now,
    )!;
    expect(e.hnDays).toEqual([0, 0, 5, 0, 15, 8, 6]);
    expect(e.hn1).toBe(6);
    expect(e.hn3).toBe(29);
    expect(e.hn7).toBe(34);
    expect(e.hnMax3).toBe(60); // C's own 3 days
    expect(e.lastDate).toBe('2026-12-10');
    expect(e.lastSnowDate).toBe('2026-12-10');
  });

  it('a day with no value at either station makes the sums that need it null', () => {
    const e = estimateSnow(
      tour,
      {
        stations: [
          st('A', 5, 2200, 100, { hn: [null, 0, 0, 0, 2, 3, 4] }),
          st('B', 8, 2300, 60, { hn: [null, 0, 0, 0, null, 1, 2] }),
        ],
        dailyDates: DATES,
      },
      now,
    )!;
    expect(e.hn7).toBeNull();
    expect(e.hn3).toBe(7);
    expect(e.hnMax3).toBe(9);
    expect(e.lastSnowDate).toBeNull(); // no day with ≥ 5 cm
    const gap = estimateSnow(
      tour,
      { stations: [st('A', 5, 2200, 100, { hn: [0, 0, 0, 0, 0, null, 0] }), st('B', 8, 2300, 60, { hn: [0, 0, 0, 0, 0, null, 0] })], dailyDates: DATES },
      now,
    )!;
    expect(gap.hn3).toBeNull();
    expect(gap.hn1).toBe(0);
    expect(gap.hnMax3).toBe(0);
  });

  it('lastSnowDate is the latest day with a mean ≥ 5 cm', () => {
    const e = estimateSnow(
      tour,
      { stations: [st('A', 5, 2200, 100, { hn: [0, 12, 30, 2, 4, 0, 0] }), st('B', 8, 2300, 60, { hn: [0, 8, 20, 2, 6, 0, 0] })], dailyDates: DATES },
      now,
    )!;
    expect(e.lastSnowDate).toBe('2026-12-08');
  });

  it('without daily snow (or with misaligned values) all new-snow fields are null', () => {
    const none = estimateSnow(tour, { stations: [st('A', 5, 2200, 100, { hn: [1, 2, 3, 4, 5, 6, 7] })] }, now)!;
    expect(none.hs).toBe(100);
    expect([none.hn1, none.hn3, none.hn7, none.hnMax3, none.lastDate, none.lastSnowDate]).toEqual([null, null, null, null, null, null]);
    const bad = estimateSnow(tour, { stations: [st('A', 5, 2200, 100, { hn: [5, 6] })], dailyDates: DATES }, now)!;
    expect([bad.hn1, bad.hn7, bad.hnMax3, bad.lastSnowDate]).toEqual([null, null, null, null]);
    expect(bad.lastDate).toBe('2026-12-10');
  });

  it('null when no station is usable', () => {
    expect(estimateSnow(tour, { stations: [st('S', 1, 2200, 50, { type: 'SNOW_SLOPE' }), st('far', 40, 2200, 150)], dailyDates: DATES }, now)).toBeNull();
    expect(estimateSnow(tour, { stations: [] }, now)).toBeNull();
  });

  it('filter steps', () => {
    expect(FRESH_STEPS).toEqual([10, 20, 40]);
    expect(SNOW_STEPS).toEqual([30, 60, 100]);
  });
});
