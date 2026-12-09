import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { difficultyRank, estimateSnowDepth, sameSummitRoutes, summitKey } from '@/lib/routes';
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
