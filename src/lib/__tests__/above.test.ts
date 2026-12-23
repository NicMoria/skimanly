/**
 * The slope right above the track (ARCHITECTURE.md rule 5d): 100 m of gentle track under a ≥ 35° slope are "Be careful" when
 * that slope is in play today, and a suggested turnaround never lies right below ground that is red today.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { compactBulletin } from '@/lib/bulletin';
import { aboveFromDetail, fingerprintFromDetail, rateTour, rateTrack } from '@/lib/risk';
import { suggestTurn } from '@/lib/trim';
import type { BulletinSummary, DangerLevel, DangerSubdivision, SlopeClass, TourDetail, TourIndexFile } from '@/lib/types';
import { REGION, cell, entryFromDetail, loadFixture, mkBulletin, mkEntry } from './helpers';
import { climbTrack } from './suggest-fixtures';

const [N, S] = [0, 4];
const HIGH = 25;
/** Directions the slope above faces, as a bit mask. */
const mask = (...aspects: number[]) => aspects.reduce((m, a) => m | (1 << a), 0);
const up = (cls: number, ...aspects: number[]) => cls + 8 * mask(...aspects);
/** `m` metres of a gentle, south-facing track (class sc) with a slope of class `cls` above it that faces `aspects`. */
const under = (cls: number, m: number, aspects = [N], sc = 0, asp = S, region = 0) =>
  mkEntry(cell(HIGH, asp, sc, cls, m, region), { fu: [region, HIGH, asp, sc, cls, mask(...aspects), m] });
const rate = (e: ReturnType<typeof under>, level: DangerLevel, sub?: DangerSubdivision) => rateTour(e, [REGION], mkBulletin({ level, sub }));

describe('the slope right above the track (rule 5d)', () => {
  it('level 2, in the core zone: 100 m below a 35° slope is Be careful, and the reason names that slope', () => {
    const r = rate(under(2, 200), 2);
    expect(r.cls).toBe('orange');
    expect(r.orangeM).toBe(200);
    expect(r.reasons[0].severity).toBe('orange');
    expect(r.reasons[0].text).toMatch(/^≈200 m of the route run right below 35–40° N slopes at 2500–2600 m in today's core zone \(wind slab, level 2\)/);
    expect(r.problems).toEqual(['wind_slab']);
    expect(rate(under(2, 100), 2).cls).toBe('orange');
  });

  it('a shorter stretch keeps the tour favourable, but it is said and drawn', () => {
    const r = rate(under(2, 99), 2);
    expect(r.cls).toBe('green');
    expect(r.reasons[0]).toMatchObject({ severity: 'orange' });
    expect(r.reasons[0].text).toMatch(/^Short section: ≈100 m of the route run right below 35–40° N slopes/);
    expect(r.reasons.some((x) => /rest of the route fits/.test(x.text))).toBe(true);
  });

  it('it neither hides nor adds to other steep sections of the route', () => {
    const plus = (m: number, own: number) => ({ ...under(2, m), f: [...cell(HIGH, S, 0, 2, m), ...cell(HIGH, N, 2, 2, own)] });
    expect(rate(plus(99, 29), 2).cls).toBe('green');
    expect(rate(plus(99, 30), 2).cls).toBe('orange'); // 30 m on a 35° slope in the core zone, as before
  });

  it('steep ground nearby that is not above changes nothing at level 2', () => {
    expect(rateTour(mkEntry(cell(HIGH, S, 0, 4, 300)), [REGION], mkBulletin({ level: 2 })).cls).toBe('green');
  });

  it('it is the direction the slope above faces that counts, not the track’s', () => {
    expect(rate(under(3, 300, [S], 0, N), 2).cls).toBe('green'); // the track is in the core zone, the slope above is not
    expect(rate(under(3, 300, [N], 0, S), 2).cls).toBe('orange');
    expect(rate(under(3, 300, [S, N]), 2).cls).toBe('orange'); // one of its directions is enough
  });

  it('level 1, and level 2 outside the core zone: no change', () => {
    expect(rate(under(5, 500), 1).cls).toBe('green');
    expect(rate(under(5, 500, [S]), 2).cls).toBe('green');
  });

  it('level 3: also outside the core zone, and said once, not again as “close to”', () => {
    expect(rate(under(2, 200, [S]), 3).cls).toBe('orange');
    const r = rate(under(2, 200), 3);
    expect(r.cls).toBe('orange');
    expect(r.orangeM).toBe(200);
    expect(r.reasons.filter((x) => /right below/.test(x.text))).toHaveLength(1);
    expect(r.reasons.some((x) => /close to/.test(x.text))).toBe(false);
  });

  it('level 3: what is close by but not above keeps its own line, with only its own metres', () => {
    const e = mkEntry(cell(HIGH, N, 0, 3, 500), { fu: [0, HIGH, N, 0, 3, mask(N), 200] });
    const r = rate(e, 3);
    expect(r.orangeM).toBe(500);
    expect(r.reasons.map((x) => x.text).join('\n')).toMatch(/≈200 m of the route run right below 40–45°[\s\S]*≈300 m of the route run close to 40–45°/);
  });

  it('never makes a tour red on its own, and never takes anything away', () => {
    for (const level of [1, 2, 3] as DangerLevel[]) for (const cls of [2, 3, 4, 5]) expect(rate(under(cls, 2000), level).cls).not.toBe('red');
    const red = { ...under(3, 200), f: cell(HIGH, N, 3, 3, 100) };
    expect(rate(red, 2).cls).toBe('red');
  });

  it('a region today’s bulletin leaves out: the warning counts, the tour is never favourable', () => {
    const at = (m: number) => rateTour(under(3, m, [N], 0, S, 1), [REGION, 'CH-NEXT'], mkBulletin({ level: 2 }));
    expect(at(200).cls).toBe('orange');
    expect(at(90).cls).toBe('unknown');
    expect(at(90).reasons.some((x) => /right below/.test(x.text))).toBe(true);
  });
});

/** A gentle climb with a slope above some samples: i → [up, up100]. */
function climb(above: (i: number) => [number, number], steep: (i: number) => SlopeClass = () => 0): TourDetail {
  const d = climbTrack({ steep, el0: 2100 });
  d.up = d.el.map((_, i) => above(i)[0]);
  d.up100 = d.el.map((_, i) => above(i)[1]);
  d.nc = d.nc.map((v, i) => Math.max(v, above(i)[0] & 7) as SlopeClass);
  return d;
}

describe('the slope above on the track', () => {
  const d = climb((i) => (i >= 10 && i < 16 ? [up(3, N), up(3, N)] : [0, 0]));

  it('list and tour page agree; the stretch below the slope is drawn orange', () => {
    for (const level of [1, 2, 3, 4] as DangerLevel[]) {
      const tr = rateTrack(d, [REGION], mkBulletin({ level }));
      expect(rateTour(entryFromDetail(d, [REGION], fingerprintFromDetail(d)), [REGION], mkBulletin({ level }))).toEqual(tr.risk);
    }
    const { samples, risk } = rateTrack(d, [REGION], mkBulletin({ level: 2 }));
    expect(risk.cls).toBe('orange');
    expect(samples.flatMap((c, i) => (c === 'orange' ? [i] : []))).toEqual([10, 11, 12, 13, 14, 15]);
  });

  it('groups: same cells as the build', () => expect(aboveFromDetail(d)).toEqual([0, 22, N, 0, 3, mask(N), 120, 0, 23, N, 0, 3, mask(N), 60]));

  it('a track file without the values counts all steep ground close by as above', () => {
    const { up: _u, up100: _v, ...old } = d;
    expect(rateTrack(old as TourDetail, [REGION], mkBulletin({ level: 2 })).risk.cls).toBe('orange');
  });
});

describe('a suggested turnaround is never right below a slope that is red today', () => {
  const RED = 60; // the red part starts at this sample
  const steep = (i: number): SlopeClass => (i >= RED ? 3 : 0);
  const turn = (d: TourDetail, b: BulletinSummary = mkBulletin({ level: 2 })) => suggestTurn(d, [REGION], b)?.turn;
  const plain = turn(climb(() => [0, 0], steep))!;
  const below = (cls: number, asp = N) => climb((i) => (i >= RED - 14 && i < RED ? [0, up(cls, asp)] : [0, 0]), steep);

  it('moves down until nothing red lies within 100 m above it', () => {
    expect(plain).toBeGreaterThan(RED - 14);
    const t = turn(below(3))!;
    expect(t).toBeLessThan(RED - 14);
    expect(rateTrack(below(3), [REGION], mkBulletin({ level: 2 })).risk.cls).toBe('red');
  });

  it('stays where it is when that slope is not red today: gentler, or facing a direction out of play', () => {
    expect(turn(below(2))).toBe(plain);
    expect(turn(below(3, S))).toBe(plain);
  });

  it('a “−” that lets a slope pass on the route does not let you wait below it', () => {
    const d = climb((i) => (i >= RED - 14 && i < RED ? [0, up(3, N)] : [0, 0]), (i) => (i >= RED ? 4 : 0));
    expect(turn(d, mkBulletin({ level: 2, sub: 'minus' }))!).toBeLessThan(RED - 14);
  });

  it('the warning never turns ground without a level today into a turnaround', () => {
    const b = mkBulletin({ level: 2, regions: [REGION] });
    const part = (above: boolean) => {
      const d = climb((i) => (above && i >= 5 && i < 12 ? [up(2, N), up(2, N)] : [0, 0]), steep);
      d.ri = d.ri.map((_, i) => (i >= 25 && i < 30 ? 1 : 0)); // crosses a region the bulletin leaves out
      return suggestTurn(d, [REGION, 'CH-NEXT'], b)?.turn;
    };
    expect(part(false)).toBeLessThan(25);
    expect(part(true)).toBe(part(false));
  });
});

describe('on the real tours', () => {
  const read = <T,>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
  const full = read<TourIndexFile>('src/data/tours-index.full.json');
  const path = (id: string) => `public/data/tours/${id}.json`;

  it('every tour has the values, and index and track give the same rating on a level 2 and a level 3 day', () => {
    const b = [mkBulletin({ level: 2, regions: full.regions }), compactBulletin(loadFixture('slf-2026-12-09-en.json'), 'en', '2026-12-09T12:00:00Z')];
    const wrong: string[] = [];
    let careful = 0;
    full.tours.filter((_, i) => i % 4 === 1).forEach((t) => {
      const d = existsSync(path(t.id)) ? read<TourDetail>(path(t.id)) : null;
      if (!d || d.up?.length !== d.el.length || d.up100?.length !== d.el.length) return void wrong.push(`${t.id}: no values`);
      if (JSON.stringify(aboveFromDetail(d)) !== JSON.stringify(t.fu ?? [])) wrong.push(`${t.id}: fu`);
      for (const day of b) {
        const a = rateTour(t, full.regions, day);
        if (JSON.stringify(a) !== JSON.stringify(rateTrack(d, full.regions, day).risk)) wrong.push(`${t.id}: index ≠ track`);
        const without = rateTour({ ...t, fu: undefined }, full.regions, day).cls;
        if (a.cls === without) continue;
        careful++;
        if (a.cls !== 'orange' || !['green', 'unknown'].includes(without)) wrong.push(`${t.id}: ${without} → ${a.cls}`);
      }
    });
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(careful).toBeGreaterThan(10);
  });
});
