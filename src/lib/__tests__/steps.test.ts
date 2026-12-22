/**
 * Avoidable steps (ARCHITECTURE.md rule 6b): one or two short steep steps with gentler ground beside them are "Be
 * careful" on a level 1–2 day, not "Not today". Anything longer, repeated, unavoidable or on a level 3 day stays red.
 */
import { describe, expect, it } from 'vitest';
import { STEP_METERS, fingerprintFromDetail, rateTour, rateTrack, stepsFromDetail } from '@/lib/risk';
import type { DangerLevel, DangerSubdivision, TourDetail } from '@/lib/types';
import { REGION, cell, entryFromDetail, mkBulletin, mkEntry, mkTrack } from './helpers';

const REGIONS = [REGION];
const N = 0;
const HIGH = 25;

/** A tour with `m` metres of class sc, of which `stepM` are an avoidable step from class st on. */
function tour(sc: number, m: number, stepM: number, st = 3, extra: number[] = [], d?: string) {
  return mkEntry([...cell(HIGH, N, sc, sc, m), ...extra], { ...(stepM ? { fs: [0, HIGH, N, sc, st, stepM] } : {}), ...(d ? { d } : {}) });
}
const rate = (e: ReturnType<typeof tour>, level: DangerLevel = 2, sub?: DangerSubdivision, type = 'wind_slab') =>
  rateTour(e, REGIONS, mkBulletin({ level, sub, problems: [{ type, period: 'all_day', lo: 2000, aspects: ['NW', 'N', 'NE'] }] } as never));

describe('avoidable steps (rule 6b)', () => {
  it('a single short step with a way around it is orange, the same metres without a way around are red', () => {
    expect(rate(tour(3, 60, 0)).cls).toBe('red');
    const r = rate(tour(3, 60, 60));
    expect(r.cls).toBe('orange');
    expect(r.redM).toBe(60); // still reported as red terrain
    expect(r.reasons[0]).toMatchObject({ severity: 'orange' });
    expect(r.reasons[0].text).toMatch(/^Short steep step: ≈60 m of 40–45° N slopes at 2500–2600 m .*gentler ground beside it.*go around/);
  });

  it('never makes a tour favourable, however short the step', () => {
    for (const m of [5, 15, 29, 44, 45, 60, STEP_METERS]) expect(rate(tour(3, m, m)).cls).toBe('orange');
  });

  it('exposure one after another stays red: more step metres than two steps, or any other red section', () => {
    expect(rate(tour(3, STEP_METERS, STEP_METERS)).cls).toBe('orange');
    expect(rate(tour(3, STEP_METERS + 10, STEP_METERS + 10)).cls).toBe('red');
    expect(rate(tour(3, 60, 60, 3, cell(HIGH, N, 4, 4, 30))).cls).toBe('red'); // 60 m step + 30 m of something else
    expect(rate(tour(3, 90, 60)).cls).toBe('red'); // only part of the red metres is a step
  });

  it('gives no relief on level 3, 4 or 5, inside or outside the core zone', () => {
    for (const level of [3, 4, 5] as DangerLevel[]) for (const sub of [undefined, 'minus', 'plus'] as const) expect(rate(tour(3, 60, 60), level, sub).cls).toBe('red');
    const south = mkEntry(cell(HIGH, 4, 3, 3, 60), { fs: [0, HIGH, 4, 3, 3, 60] });
    expect(rateTour(south, REGIONS, mkBulletin({ level: 3 })).cls).toBe('red');
  });

  it('gives no relief where an old-snow, wet-snow or gliding problem applies', () => {
    for (const t of ['persistent_weak_layers', 'wet_snow', 'gliding_snow']) expect(rate(tour(3, 60, 60), 2, undefined, t).cls).toBe('red');
    for (const t of ['new_snow', 'wind_slab']) expect(rate(tour(3, 60, 60), 2, undefined, t).cls).toBe('orange');
  });

  it('the way around must avoid the class that is red that day', () => {
    expect(rate(tour(4, 60, 60, 4)).cls).toBe('red'); // way around only avoids ≥ 45°, but red starts at 40° at level 2
    expect(rate(tour(4, 60, 60, 4), 2, 'minus').cls).toBe('orange'); // 2−: red starts at 45°
    expect(rate(tour(4, 60, 60, 3)).cls).toBe('orange');
  });

  it('works on top of the SAC grade cap, without adding a second relief', () => {
    // ZS caps the route at 40–45°: mapped 45–50° counts as 40–45°, red at level 2 → the step rule may ease it
    expect(rate(tour(4, 60, 60, 3, [], 'ZS')).cls).toBe('orange');
    expect(rate(tour(4, 60, 60, 4, [], 'ZS')).cls).toBe('red');
    // 2−: capped class would be eased twice → counts as red from 40°, so the way around must avoid 40°
    expect(rate(tour(4, 60, 60, 4, [], 'ZS'), 2, 'minus').cls).toBe('red');
  });

  it('gives no relief where today’s bulletin has no level for the step', () => {
    const e = mkEntry(cell(HIGH, N, 3, 3, 60, 1), { fs: [1, HIGH, N, 3, 3, 60] }); // summit region rated 2, the step's region not
    const at = (regions: string[]) => rateTour(e, [REGION, 'CH-NEXT'], mkBulletin({ level: 2, regions })).cls;
    expect(at([REGION, 'CH-NEXT'])).toBe('orange');
    expect(at([REGION])).toBe('red');
    const abroad = mkEntry(cell(HIGH, N, 3, 3, 60, -1), { fs: [-1, HIGH, N, 3, 3, 60] });
    expect(rateTour(abroad, REGIONS, mkBulletin({ level: 2 })).cls).toBe('red');
  });

  it('the ground beside the step must be fine too: next 100 m of height and next aspect', () => {
    const at = (danger: object[], problems: object[], asp = N, band = 24) =>
      rateTour(mkEntry(cell(band, asp, 3, 3, 60), { fs: [0, band, asp, 3, 3, 60] }), REGIONS, mkBulletin({ danger, problems } as never)).cls;
    const slab = { type: 'wind_slab', aspects: [], period: 'all_day' };
    const l2 = [{ level: 2, period: 'all_day' }];
    const l23 = [{ level: 2, period: 'all_day', hi: 2500, treeline: false }, { level: 3, period: 'all_day', lo: 2500 }];
    expect(at(l2, [slab])).toBe('orange');
    expect(at(l23, [slab], N, 24)).toBe('red'); // level 3 starts right above the step
    expect(at(l23, [slab], N, 22)).toBe('orange');
    const old = { type: 'persistent_weak_layers', aspects: ['NE'], period: 'all_day' };
    expect(at(l2, [slab, old], N)).toBe('red'); // old snow in the next aspect
    expect(at(l2, [slab, old], 4)).toBe('orange'); // S: far from it
    expect(at(l2, [slab, old], -1)).toBe('red'); // unknown aspect
    expect(at(l2, [slab, { ...old, lo: 2500 }], 1, 24)).toBe('red'); // old snow right above
  });

  it('never changes a tour that has no step data (older index or track)', () => {
    expect(rateTour(mkEntry(cell(HIGH, N, 3, 3, 60)), REGIONS, mkBulletin({ level: 2 })).cls).toBe('red');
  });

  it('list and detail agree, and the step keeps its red colour on the map', () => {
    const n = 40;
    const d: TourDetail = {
      ...mkTrack(1, 1, n),
      difficulty: '',
      el: new Array(n).fill(2550),
      d: Array.from({ length: n }, (_, i) => i * 30),
      asp: new Array(n).fill(N),
      sc: new Array(n).fill(0),
      nc: new Array(n).fill(0),
      ri: new Array(n).fill(0),
    };
    for (const i of [10, 11]) d.sc[i] = d.nc[i] = 3;
    const plain = rateTrack(d, REGIONS, mkBulletin({ level: 2 }));
    expect(plain.risk.cls).toBe('red');
    d.st = d.sc.map((c) => (c >= 3 ? 3 : 0));
    const e = entryFromDetail(d, REGIONS, fingerprintFromDetail(d));
    expect(e.fs).toEqual(stepsFromDetail(d));
    expect(e.fs).toEqual([0, 25, N, 3, 3, 60]);
    const tr = rateTrack(d, REGIONS, mkBulletin({ level: 2 }));
    expect(tr.risk.cls).toBe('orange');
    expect(rateTour(e, REGIONS, mkBulletin({ level: 2 }))).toEqual(tr.risk);
    expect(tr.samples[10]).toBe('red');
  });
});
