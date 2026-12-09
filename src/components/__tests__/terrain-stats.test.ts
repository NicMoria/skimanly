import { describe, expect, it } from 'vitest';
import type { RegionBulletin, SlopeClass, TourDetail, TrackRisk } from '@/lib/types';
import { terrainStats } from '../TourDetailPanel';

/** A 10-sample track, 30 m apart, climbing 2000 → 2450 m. Samples 4–6 are 40–45° (class 3). */
function mkDetail(asp: number[]): TourDetail {
  const n = asp.length;
  const idx = Array.from({ length: n }, (_, i) => i);
  return {
    id: 'st-test', name: 'Test', route: '', difficulty: 'WS', time: '', km: 0.3, gain: 450, sacUrl: '',
    start: { lat: 46, lon: 8, label: 'Start', el: 2000 },
    summit: { lat: 46.01, lon: 8, label: 'Top', el: 2450 },
    lat: idx.map((i) => 46 + i / 1000), lon: idx.map(() => 8),
    el: idx.map((i) => 2000 + i * 50), d: idx.map((i) => i * 30),
    asp, sc: idx.map((i) => (i >= 4 && i <= 6 ? 3 : 0) as SlopeClass), nc: idx.map(() => 0 as SlopeClass),
    ri: idx.map(() => 0), wz: [], stations: [],
  };
}

const flatTrack = (detail: TourDetail): TrackRisk => ({
  risk: { cls: 'green', score: 0, level: 2, redM: 0, orangeM: 0, problems: [], reasons: [] },
  samples: new Array(detail.lat.length).fill('green'),
  core: new Array(detail.lat.length).fill(false),
});

const region = (lo?: number, hi?: number) =>
  ({ problems: [{ type: 'persistent_weak_layers', aspects: ['N', 'NE'], lo, hi }] }) as unknown as RegionBulletin;

const UNKNOWN = [-1, -1, -1, -1, -1, -1, -1, -1, -1, -1];
const SOUTH = [4, 4, 4, 4, 4, 4, 4, 4, 4, 4];

describe('terrainStats (Terrain section of the tour card)', () => {
  it('counts steep track whose aspect is unknown, but keeps it off the aspect rose', () => {
    const d = mkDetail(UNKNOWN);
    const s = terrainStats(d, null, flatTrack(d));
    expect(s.steepM).toBeGreaterThan(60);
    expect(s.maxSc).toBe(3);
    expect(s.weights.reduce((a, b) => a + b, 0)).toBe(0);
  });

  it('treats unknown-aspect steep track inside a problem band as possibly in the core zone', () => {
    const d = mkDetail(UNKNOWN);
    expect(terrainStats(d, region(2100), flatTrack(d)).steepCoreM).toBeGreaterThan(0); // band covers 2200–2300 m
    expect(terrainStats(d, region(2500), flatTrack(d)).steepCoreM).toBe(0); // band starts above the steep part
  });

  it('follows the engine core flags for known aspects', () => {
    const d = mkDetail(SOUTH);
    const t = flatTrack(d);
    expect(terrainStats(d, region(0), t).steepCoreM).toBe(0); // S is not a problem aspect, engine says not core
    t.core[4] = t.core[5] = t.core[6] = true;
    const s = terrainStats(d, region(99999), t);
    expect(s.steepCoreM).toBeCloseTo(s.steepM);
    expect(s.weights[4]).toBeCloseTo(s.steepM);
  });
});
