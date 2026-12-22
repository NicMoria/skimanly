import { describe, expect, it } from 'vitest';
import { compactBulletin } from '@/lib/bulletin';
import {
  DANGER_COLORS,
  DANGER_LABEL,
  PROBLEM_LABEL,
  RISK_COLORS,
  RISK_LABEL,
  classifyCell,
  fingerprintFromDetail,
  formatAspects,
  formatLevel,
  formatSlopeRange,
  gradeSlopeCap,
  problemLabel,
  rateAll,
  rateTour,
  rateTrack,
  regionDangerLevel,
  regionLevels,
  regionRangesFromDetail,
  sampleLength,
  summitRegionIdx,
} from '@/lib/risk';
import type { BulletinSummary, DangerLevel, DangerSubdivision, RiskClass, TourIndexEntry } from '@/lib/types';
import { REGION, cell, entryFromDetail, loadFixture, mkBulletin, mkEntry, mkTrack, rng } from './helpers';

const REGIONS = [REGION];
const N = 0; // aspect index: north (inside the default core zone N–NE ≥ 2000 m)
const S = 4; // south (outside)
const HIGH = 25; // band 2500–2600 m (inside core elevation)
const LOW = 15; // band 1500–1600 m (below the core zone)

/** Class of a tour made of a single 100 m cell. */
function one(level: DangerLevel, asp: number, sc: number, nc: number, sub?: DangerSubdivision, band = HIGH): RiskClass {
  const b = mkBulletin({ level, sub });
  return rateTour(mkEntry(cell(band, asp, sc, nc, 100)), REGIONS, b).cls;
}

describe('GRM threshold table (rule 5), 100 m cells', () => {
  it('Le 1: orange from class 4, never red', () => {
    expect(one(1, N, 3, 3)).toBe('green');
    expect(one(1, N, 4, 4)).toBe('orange');
    expect(one(1, N, 5, 5)).toBe('orange');
  });

  it('Le 2: orange from class 2, red from class 3', () => {
    expect(one(2, N, 1, 5)).toBe('green'); // nc does not matter at level 2
    expect(one(2, N, 2, 2)).toBe('orange');
    expect(one(2, N, 3, 3)).toBe('red');
  });

  it('Le 3: orange from class 1, red from class 2, nc ≥ 2 → orange', () => {
    expect(one(3, N, 0, 1)).toBe('green');
    expect(one(3, N, 0, 2)).toBe('orange');
    expect(one(3, N, 1, 1)).toBe('orange');
    expect(one(3, N, 2, 2)).toBe('red');
  });

  it('Le 4: red from class 1, nc ≥ 1 → orange', () => {
    expect(one(4, N, 0, 1)).toBe('orange');
    expect(one(4, N, 1, 1)).toBe('red');
    // classifier: gentle cell without exposure stays green (tour still orange via max level ≥ 4)
    expect(classifyCell(4, undefined, 0, 0).cls).toBe('green');
  });

  it('Le 5: red everywhere', () => {
    expect(one(5, N, 0, 1)).toBe('red');
    expect(one(5, S, 0, 1, undefined, LOW)).toBe('red');
    expect(classifyCell(5, undefined, 0, 0).cls).toBe('red');
  });

  it('outside the core zone the level drops by one (aspect and elevation)', () => {
    // L3 outside core → Le 2
    expect(one(3, S, 1, 2)).toBe('green');
    expect(one(3, S, 2, 2)).toBe('orange');
    expect(one(3, S, 3, 3)).toBe('red');
    expect(one(3, N, 1, 1, undefined, LOW)).toBe('green'); // below the problem's elevation bound
    expect(one(3, N, 2, 2, undefined, LOW)).toBe('orange');
    // L2 outside core → Le 1
    expect(one(2, S, 3, 3)).toBe('green');
    expect(one(2, S, 4, 4)).toBe('orange');
    // L1 outside core stays Le 1
    expect(one(1, S, 4, 4)).toBe('orange');
  });

  it('unknown aspect (−1) counts as any aspect: inside the core zone when the elevation fits', () => {
    expect(one(3, -1, 2, 2)).toBe('red'); // core zone N–NE ≥ 2000 m: an unresolved aspect may be N
    expect(one(3, -1, 2, 2, undefined, LOW)).toBe('orange'); // below 2000 m it is outside the core zone
    // Aspect-restricted danger ratings apply to unknown aspects too.
    const b = mkBulletin({ danger: [{ level: 2, period: 'all_day' }, { level: 3, period: 'all_day', aspects: ['N'] }] });
    expect(rateTour(mkEntry(cell(HIGH, -1, 0, 0, 100)), REGIONS, b).level).toBe(3);
  });

  it('subdivision plus lowers the orange threshold by one class', () => {
    expect(one(1, N, 3, 3, 'plus')).toBe('orange');
    expect(one(2, N, 1, 1, 'plus')).toBe('orange');
    expect(one(2, N, 1, 1, 'neutral')).toBe('green');
    expect(one(2, N, 3, 3, 'plus')).toBe('red');
    expect(one(3, N, 0, 1, 'plus')).toBe('orange'); // Le 3: exposure threshold nc ≥ 1
    expect(one(3, S, 1, 1, 'plus')).toBe('orange'); // outside core: Le 2+ → orange from class 1
  });

  it('subdivision minus raises the red threshold by one class at level 2 (SLF chart, left side of the column)', () => {
    // 2−: 40–45° is orange, 45° and steeper stays red
    expect(one(2, N, 3, 3, 'minus')).toBe('orange');
    expect(one(2, N, 3, 3, 'neutral')).toBe('red');
    expect(one(2, N, 3, 3)).toBe('red'); // no subdivision published: no relief
    expect(one(2, N, 4, 4, 'minus')).toBe('red');
  });

  it('subdivision minus gives no relief at level 3: the accident data does not support it', () => {
    // docs/research/avalanche-accidents/BACKTEST.md: 3− slopes of 35–40° are as risky as the red ones at level 2
    expect(one(3, N, 2, 2, 'minus')).toBe('red');
    expect(one(3, N, 3, 3, 'minus')).toBe('red');
    expect(one(3, S, 3, 3, 'minus')).toBe('red'); // outside the core zone too
  });

  it('subdivision minus never makes anything green', () => {
    expect(one(3, N, 1, 1, 'minus')).toBe('orange');
    expect(one(3, N, 0, 2, 'minus')).toBe('orange');
    expect(one(2, N, 2, 2, 'minus')).toBe('orange');
    for (const level of [1, 2, 3, 4, 5] as DangerLevel[])
      for (const asp of [N, S, -1])
        for (const band of [HIGH, LOW])
          for (let sc = 0; sc <= 5; sc++)
            for (let nc = sc; nc <= 5; nc++) {
              const minus = one(level, asp, sc, nc, 'minus', band);
              const neutral = one(level, asp, sc, nc, 'neutral', band);
              // the only change allowed is red → orange
              if (minus !== neutral) expect([level <= 2, neutral, minus]).toEqual([true, 'red', 'orange']);
            }
  });

  it('subdivision minus gives no relief at level 4, inside or outside the core zone', () => {
    expect(one(4, N, 1, 1, 'minus')).toBe('red');
    expect(one(4, S, 2, 2, 'minus')).toBe('red'); // Le 3, but large avalanches: no relief
  });

  it('subdivision minus gives no relief where an old-snow, wet-snow or gliding problem applies', () => {
    for (const type of ['persistent_weak_layers', 'wet_snow', 'gliding_snow'] as const) {
      const b = mkBulletin({
        level: 2,
        sub: 'minus',
        problems: [
          { type: 'wind_slab', aspects: ['N', 'NE'], period: 'all_day', lo: 2000 },
          { type, aspects: ['N'], period: 'all_day', lo: 2400 },
        ],
      });
      const at = (asp: number, band: number) => rateTour(mkEntry(cell(band, asp, 3, 3, 100)), REGIONS, b).cls;
      expect(at(N, HIGH)).toBe('red'); // inside that problem's zone
      expect(at(-1, HIGH)).toBe('red'); // unknown aspect: may be inside it
      expect(at(1, HIGH)).toBe('orange'); // NE: only the wind slab applies
      expect(at(N, 22)).toBe('orange'); // N below 2400 m: only the wind slab applies
    }
  });

  it('subdivision minus gives no relief where today’s bulletin has no level', () => {
    const f = cell(HIGH, N, 3, 3, 100, 1);
    const at = (regions: string[]) => rateTour(mkEntry(f), [REGION, 'CH-NEXT'], mkBulletin({ level: 2, sub: 'minus', regions }));
    expect(at([REGION, 'CH-NEXT']).cls).toBe('orange');
    expect(at([REGION])).toMatchObject({ cls: 'red', redM: 100 });
    expect(at([REGION]).reasons[0].text).not.toContain('upper limit');
  });

  it('subdivision minus never makes a tour favourable, however short the eased section is', () => {
    for (const m of [1, 10, 29, 30, 44, 45, 500])
      {
        const f = cell(HIGH, N, 3, 3, m);
        expect(rateTour(mkEntry(f), REGIONS, mkBulletin({ level: 2, sub: 'minus' })).cls).toBe('orange');
        // same where the grade caps the route below the mapped slope (ZS → 40–45°)
        expect(rateTour(mkEntry(f, { d: 'ZS' }), REGIONS, mkBulletin({ level: 2, sub: 'minus' })).cls).toBe('orange');
      }
  });

  it('subdivision minus does not add to the relief from the SAC grade', () => {
    // ZS goes up to 40–45°; the mapped line touches 45–50°. At level 2 that is red, and at 2− it stays red.
    const f = cell(HIGH, N, 4, 4, 100);
    const at = (sub: DangerSubdivision) => rateTour(mkEntry(f, { d: 'ZS' }), REGIONS, mkBulletin({ level: 2, sub }));
    expect(at('neutral').cls).toBe('red');
    expect(at('minus').cls).toBe('red');
    expect(at('minus').redM).toBe(100);
  });

  it('says so when a section is only orange because of the minus', () => {
    const r = rateTour(mkEntry(cell(HIGH, N, 3, 3, 200)), REGIONS, mkBulletin({ level: 2, sub: 'minus' }));
    expect(r.cls).toBe('orange');
    expect(r.redM).toBe(0);
    expect(r.orangeM).toBe(200);
    expect(r.reasons[0].text).toContain('level 2−');
    expect(r.reasons[0].text).toMatch(/at the upper limit for a “−” level/);
    // sections that would be orange anyway don't say it
    const plain = rateTour(mkEntry(cell(HIGH, N, 2, 2, 200)), REGIONS, mkBulletin({ level: 2, sub: 'minus' }));
    expect(plain.reasons[0].text).not.toContain('upper limit');
  });

  it('uses only ratings whose elevation range contains the cell; none → max − 1', () => {
    const b = mkBulletin({
      danger: [
        { level: 3, period: 'all_day', lo: 2000, treeline: true },
        { level: 2, period: 'all_day', hi: 2000, treeline: true },
      ],
    });
    // 1500 m south slope class 2: L 2 (below treeline) outside core → Le 1 → green
    expect(rateTour(mkEntry(cell(LOW, S, 2, 2, 100)), REGIONS, b).cls).toBe('green');
    // 2500 m north class 2: L 3 core → red
    expect(rateTour(mkEntry(cell(HIGH, N, 2, 2, 100)), REGIONS, b).cls).toBe('red');

    const onlyHigh = mkBulletin({ danger: [{ level: 3, period: 'all_day', lo: 2200 }], problems: [] });
    const r = rateTour(mkEntry(cell(LOW, N, 2, 2, 100), { lo: 1400, hi: 1900 }), REGIONS, onlyHigh);
    expect(r.level).toBe(2); // no rating contains 1550 m and the route stays below 2200 m → 3 − 1
    expect(r.cls).toBe('green'); // Le 1 (no problems → outside core), class 2 < 4
  });

  it('ratings restricted to aspects only apply to those aspects', () => {
    const b = mkBulletin({
      danger: [
        { level: 2, period: 'all_day' },
        { level: 4, period: 'all_day', aspects: ['N'] },
      ],
    });
    expect(rateTour(mkEntry(cell(HIGH, N, 1, 1, 100)), REGIONS, b).cls).toBe('red'); // L4 core class 1
    expect(rateTour(mkEntry(cell(HIGH, S, 1, 1, 100), { lo: 1500, hi: 2600 }), REGIONS, b).level).toBe(4); // range level
  });

  it('ignores no_distinct_avalanche_problem / favourable_situation for the core zone', () => {
    const b = mkBulletin({
      level: 3,
      problems: [
        { type: 'no_distinct_avalanche_problem', aspects: [], period: 'all_day' },
        { type: 'favourable_situation', aspects: [], period: 'all_day' },
      ],
    });
    const r = rateTour(mkEntry(cell(HIGH, N, 2, 2, 100)), REGIONS, b);
    expect(r.cls).toBe('orange'); // Le 2 → class 2 orange, not red
    expect(r.problems).toEqual([]);
  });
});

describe('each avalanche problem has its own danger level (rule 3)', () => {
  const slab = { type: 'wind_slab', aspects: ['N', 'NE'], period: 'all_day', lo: 2000, level: 3 } as const;
  /** Class of one 100 m cell on a level 3 day: wind slab N–NE ≥ 2000 m at level 3, gliding snow everywhere at `gliding`. */
  const day = (gliding: DangerLevel | undefined, asp: number, sc: number) => {
    const b = mkBulletin({
      level: 3,
      problems: [
        { ...slab, aspects: [...slab.aspects] },
        { type: 'gliding_snow', aspects: [], period: 'all_day', ...(gliding ? { level: gliding } : {}) },
      ],
    });
    return rateTour(mkEntry(cell(HIGH, asp, sc, sc, 100)), REGIONS, b);
  };

  it('slopes that only a lower-rated problem covers count one level lower, not as core zone', () => {
    expect(day(2, S, 2).cls).toBe('orange'); // 35–40° at effective level 2
    expect(day(2, S, 3).cls).toBe('red'); // 40–45°
  });

  it('the zone of the problem at the region’s level stays as strict as before', () => {
    expect(day(2, N, 2).cls).toBe('red');
  });

  it('a problem two levels lower still counts only one level lower', () => {
    expect(day(1, S, 2).cls).toBe('orange');
    expect(day(1, S, 3).cls).toBe('red');
  });

  it('a problem without its own level counts at the region’s level', () => {
    expect(day(undefined, S, 2).cls).toBe('red');
  });

  it('still names the lower-rated problem on the tour', () => {
    expect(day(2, S, 2).problems).toEqual(['gliding_snow']);
  });

  it('a lower-rated wet or gliding problem still rules out the relief of a minus level', () => {
    const rate = (gliding: boolean) =>
      rateTour(
        mkEntry(cell(HIGH, N, 3, 3, 100)),
        REGIONS,
        mkBulletin({
          level: 2,
          sub: 'minus',
          problems: [
            { type: 'wind_slab', aspects: ['N'], period: 'all_day', level: 2 },
            ...(gliding ? [{ type: 'gliding_snow' as const, aspects: [], period: 'all_day' as const, level: 1 as const }] : []),
          ],
        }),
      ).cls;
    expect(rate(false)).toBe('orange');
    expect(rate(true)).toBe('red');
  });

  it('slopes outside the core zone stay one reason, whatever lower-rated problem covers part of them', () => {
    const b = mkBulletin({
      level: 3,
      problems: [
        { ...slab, aspects: [...slab.aspects] },
        { type: 'gliding_snow', aspects: [], period: 'all_day', hi: 2400, level: 2 },
      ],
    });
    const r = rateTour(mkEntry([...cell(23, S, 2, 2, 60), ...cell(25, S, 2, 2, 60)]), REGIONS, b);
    expect(r.reasons.map((x) => x.text)).toEqual(['≈120 m of 35–40° S slopes at 2300–2600 m outside the core zone (level 3)']);
  });

  it('a danger zone given with "no distinct avalanche problem" is a core zone', () => {
    const b = mkBulletin({
      level: 2,
      problems: [{ type: 'no_distinct_avalanche_problem', aspects: ['N'], period: 'all_day', lo: 2000, level: 2 }],
    });
    const at = (asp: number, sc: number) => rateTour(mkEntry(cell(HIGH, asp, sc, sc, 100)), REGIONS, b).cls;
    expect([at(N, 2), at(N, 3)]).toEqual(['orange', 'red']);
    expect([at(S, 2), at(S, 3)]).toEqual(['green', 'green']);
  });

  it('the track marks only the core zone of the region’s level', () => {
    const b = mkBulletin({
      level: 3,
      problems: [
        { ...slab, aspects: [...slab.aspects] },
        { type: 'gliding_snow', aspects: [], period: 'all_day', level: 2 },
      ],
    });
    const t = mkTrack(3, 1);
    const expected = t.el.map((e, i) => Math.floor(e / 100) >= 20 && (t.asp[i] < 0 || t.asp[i] <= 1));
    expect(new Set(expected).size).toBe(2);
    expect(rateTrack(t, REGIONS, b).core).toEqual(expected);
  });
});

describe('tour aggregation (rule 6)', () => {
  const b3 = mkBulletin({ level: 3 });
  it('red when ≥ 45 m red', () => {
    expect(rateTour(mkEntry(cell(HIGH, N, 2, 2, 45)), REGIONS, b3).cls).toBe('red');
    const r = rateTour(mkEntry([...cell(HIGH, N, 2, 2, 25), ...cell(HIGH + 1, 1, 3, 3, 20)]), REGIONS, b3);
    expect(r.redM).toBe(45);
    expect(r.cls).toBe('red');
  });
  it('small red section → orange', () => {
    const r = rateTour(mkEntry(cell(HIGH, N, 2, 2, 44)), REGIONS, b3);
    expect(r).toMatchObject({ cls: 'orange', redM: 44, orangeM: 0 });
    expect(r.reasons[0].text).toMatch(/^Short section: ≈40 m of 35–40° N slopes/);
    expect(r.reasons[0].severity).toBe('orange');
  });
  it('orange when ≥ 30 m orange, green below', () => {
    expect(rateTour(mkEntry(cell(HIGH, N, 1, 1, 30)), REGIONS, b3).cls).toBe('orange');
    const g = rateTour(mkEntry(cell(HIGH, N, 1, 1, 29)), REGIONS, b3);
    expect(g).toMatchObject({ cls: 'green', orangeM: 29 });
  });
  it('max level ≥ 4 → at least orange even on gentle tours; level 5 → red', () => {
    expect(rateTour(mkEntry([]), REGIONS, mkBulletin({ level: 4 })).cls).toBe('orange');
    expect(rateTour(mkEntry([]), REGIONS, mkBulletin({ level: 5 })).cls).toBe('red');
    const g = rateTour(mkEntry([]), REGIONS, mkBulletin({ level: 2 }));
    expect(g).toMatchObject({ cls: 'green', level: 2, redM: 0, orangeM: 0 });
  });
  it('summit region decides when the fingerprint is empty or a cell is outside all regions', () => {
    const b = mkBulletin({ level: 3, regions: ['CH-A', 'CH-B'] });
    const e = mkEntry(cell(HIGH, N, 2, 2, 100, -1), { rg: 'CH-B' });
    expect(rateTour(e, ['CH-A'], b).cls).toBe('red');
  });
  it('unknown without a bulletin or a covered region', () => {
    const e = mkEntry(cell(HIGH, N, 2, 2, 100));
    const u = rateTour(e, REGIONS, null);
    expect(u).toMatchObject({ cls: 'unknown', level: 0, score: 0, redM: 0, orangeM: 0, problems: [] });
    expect(u.reasons[0].severity).toBe('unknown');
    expect(rateTour({ ...e, rg: 'CH-NOPE' }, ['CH-NOPE'], mkBulletin({ level: 3 })).cls).toBe('unknown');
  });
  it('score sorts red > orange > green', () => {
    const g = rateTour(mkEntry([]), REGIONS, mkBulletin({ level: 2 })).score;
    const o = rateTour(mkEntry(cell(HIGH, N, 1, 1, 100)), REGIONS, b3).score;
    const r = rateTour(mkEntry(cell(HIGH, N, 2, 2, 400)), REGIONS, b3).score;
    expect(g).toBeLessThan(o);
    expect(o).toBeLessThan(r);
    expect(r).toBeLessThanOrEqual(100);
  });
});

describe('reasons', () => {
  it('are concrete: metres rounded to 10, aspects grouped, elevations, problem, level', () => {
    const b = mkBulletin({
      level: 3,
      sub: 'plus',
      problems: [{ type: 'persistent_weak_layers', aspects: ['NW', 'N', 'NE'], period: 'all_day', lo: 2200 }],
    });
    const f = [...cell(24, 0, 2, 2, 104), ...cell(25, 1, 2, 3, 62), ...cell(26, 0, 2, 2, 51)];
    const r = rateTour(mkEntry(f), REGIONS, b);
    expect(r.cls).toBe('red');
    expect(r.problems).toEqual(['persistent_weak_layers']);
    expect(r.reasons[0]).toEqual({
      severity: 'red',
      text: "≈220 m of 35–40° N–NE slopes at 2400–2700 m in today's core zone (persistent weak layers, level 3+)",
    });
  });
  it('max 5 reasons, most severe first', () => {
    const b = mkBulletin({ level: 3 });
    const f: number[] = [];
    for (let band = 20; band < 30; band++) f.push(...cell(band, band % 8, (band % 3) + 1, 3, 40));
    const r = rateTour(mkEntry(f), REGIONS, b);
    expect(r.reasons.length).toBeLessThanOrEqual(5);
    const ranks = r.reasons.map((x) => ({ red: 3, orange: 2, unknown: 1, green: 0 })[x.severity]);
    expect([...ranks].sort((a, c) => c - a)).toEqual(ranks);
  });
  it('green tours get a positive reason', () => {
    const r = rateTour(mkEntry(cell(HIGH, S, 1, 1, 200)), REGIONS, mkBulletin({ level: 2 }));
    expect(r.cls).toBe('green');
    expect(r.reasons.some((x) => x.severity === 'green' && /within today's limits for level 2/.test(x.text))).toBe(true);
    const e = rateTour(mkEntry([]), REGIONS, mkBulletin({ level: 2 }));
    expect(e.reasons[0].text).toMatch(/No slopes over 30°/);
  });
  it('wet snow later in the day → start early (real spring bulletin)', () => {
    const s = compactBulletin(loadFixture('slf-2025-04-10-en.json'), 'en', 'now');
    const r = rateTour(mkEntry([], { rg: 'CH-7222', lo: 1500, hi: 2600 }), ['CH-7222'], s);
    expect(r.cls).toBe('green');
    expect(r.reasons.some((x) => /Wet-snow avalanches increase during the day.*start early/.test(x.text))).toBe(true);
    // low in the morning, moderate in the afternoon → level 2 and the rise is mentioned
    const r2 = rateTour(mkEntry([], { rg: 'CH-1213', lo: 1000, hi: 2000 }), ['CH-1213'], s);
    expect(r2.level).toBe(2);
    expect(r2.reasons.some((x) => /level 2 in the afternoon/.test(x.text))).toBe(true);
  });
  it('level 4 and 5 are explained', () => {
    expect(rateTour(mkEntry([]), REGIONS, mkBulletin({ level: 4, sub: 'minus' })).reasons[0].text).toMatch(
      /High avalanche danger \(level 4−\)/,
    );
    expect(rateTour(mkEntry([]), REGIONS, mkBulletin({ level: 5 })).reasons[0]).toMatchObject({ severity: 'red' });
  });
});

describe('real winter bulletin (SLF 2026-12-09)', () => {
  const s = compactBulletin(loadFixture('slf-2026-12-09-en.json'), 'en', 'now');
  it('regionDangerLevel / regionLevels', () => {
    expect(regionDangerLevel(s, 'CH-1243')).toEqual({ level: 4, sub: 'minus' });
    expect(regionDangerLevel(s, 'CH-6121')).toEqual({ level: 1 });
    expect(regionDangerLevel(s, 'CH-0000')).toBeNull();
    expect(regionDangerLevel(null, 'CH-1243')).toBeNull();
    expect(regionLevels(s)).toEqual({
      'CH-1243': 4,
      'CH-1213': 3,
      'CH-1223': 3,
      'CH-4116': 3,
      'CH-1112': 3,
      'CH-4222': 2,
      'CH-1122': 2,
      'CH-6121': 1,
    });
  });
  it('rates a steep north face in the core zone of Schreckhorn (4−) red', () => {
    const r = rateTour(mkEntry(cell(27, 0, 2, 2, 150), { rg: 'CH-1243' }), ['CH-1243'], s);
    expect(r.cls).toBe('red');
    expect(r.level).toBe(4);
    expect(r.sub).toBe('minus');
    expect(r.problems).toEqual(['new_snow', 'persistent_weak_layers']);
  });
});

describe('rateTrack ↔ rateTour consistency on synthetic tracks', () => {
  const live = compactBulletin(loadFixture('slf-2026-12-09-en.json'), 'en', 'now');
  const regions = ['CH-1243', 'CH-1213', 'CH-6121', 'CH-4222'];
  const bulletins: [string, BulletinSummary][] = [
    ['live', live],
    ...([1, 2, 3, 4, 5] as DangerLevel[]).map(
      (l) => [`L${l}`, mkBulletin({ level: l, sub: l === 3 ? 'plus' : undefined, regions })] as [string, BulletinSummary],
    ),
  ];

  it('rateTour(fingerprintFromDetail(detail)) equals rateTrack(detail).risk', () => {
    const seen = new Set<RiskClass>();
    for (const [, b] of bulletins) {
      for (let k = 0; k < 80; k++) {
        const detail = mkTrack((k >> 1) + 1, regions.length);
        // Odd k: the same track with every sample inside an SLF region (ground outside them can never be green).
        if (k & 1) detail.ri = detail.ri.map((ri) => (ri < 0 ? 0 : ri));
        const track = rateTrack(detail, regions, b);
        const entry = entryFromDetail(detail, regions, fingerprintFromDetail(detail));
        const tour = rateTour(entry, regions, b);
        expect(tour.cls).toBe(track.risk.cls);
        expect(tour).toEqual(track.risk);
        expect(track.samples).toHaveLength(detail.lat.length);
        expect(track.core).toHaveLength(detail.lat.length);
        seen.add(tour.cls);

        // Per-sample colours add up to the tour's red/orange metres (fingerprint samples only).
        let red = 0;
        let orange = 0;
        for (let i = 0; i < detail.lat.length; i++) {
          if (Math.max(detail.nc[i], detail.sc[i]) < 1) continue;
          const len = sampleLength(detail.d, i);
          if (track.samples[i] === 'red') red += len;
          else if (track.samples[i] === 'orange') orange += len;
        }
        // equal up to the per-cell rounding of the fingerprint metres
        const cells = fingerprintFromDetail(detail).length / 6;
        expect(Math.abs(red - track.risk.redM)).toBeLessThanOrEqual(cells * 0.5 + 1e-9);
        expect(Math.abs(orange - track.risk.orangeM)).toBeLessThanOrEqual(cells * 0.5 + 1e-9);
      }
    }
    expect(seen.has('red') && seen.has('orange') && seen.has('green')).toBe(true);
  });

  it('unknown everywhere without a bulletin', () => {
    const t = rateTrack(mkTrack(7, 2), regions, null);
    expect(t.risk.cls).toBe('unknown');
    expect(new Set(t.samples)).toEqual(new Set(['unknown']));
    expect(t.core.every((c) => !c)).toBe(true);
  });

  it('flags core samples by aspect + elevation', () => {
    const d = mkTrack(3, 1, 20);
    d.el = d.el.map((_, i) => 2100 + i * 20);
    d.asp = d.asp.map((_, i) => (i % 2 ? 0 : 4));
    const t = rateTrack(d, [REGION], mkBulletin({ level: 3 }));
    d.asp.forEach((a, i) => expect(t.core[i]).toBe(a === 0));
  });
});

describe('fingerprintFromDetail', () => {
  it('aggregates samples with nc ≥ 1 into sorted [ri, band, asp, sc, nc, m] cells with midpoint weights', () => {
    const d = mkTrack(1, 1, 5);
    d.d = [0, 30, 60, 100, 130];
    d.el = [2010, 2050, 2090, 2120, 2150];
    d.asp = [0, 0, 0, 0, 0];
    d.sc = [0, 1, 1, 2, 2];
    d.nc = [0, 1, 1, 2, 3];
    d.ri = [0, 0, 0, 0, -1];
    // weights: (prev + next) / 2 → 15, 30, 35, 35, 15 (sample 0 has nc 0 and is skipped)
    expect(fingerprintFromDetail(d)).toEqual([-1, 21, 0, 2, 3, 15, 0, 20, 0, 1, 1, 65, 0, 21, 0, 2, 2, 35]);
    expect([0, 1, 2, 3, 4].map((i) => sampleLength(d.d, i))).toEqual([15, 30, 35, 35, 15]);
    // weights sum to the track length
    const t = mkTrack(9, 2);
    const total = t.d.reduce((acc, _, i) => acc + sampleLength(t.d, i), 0);
    expect(total).toBeCloseTo(t.d[t.d.length - 1] - t.d[0], 6);
  });
});

describe('summitRegionIdx (same rule as the build script)', () => {
  it('uses the summit sample, falling back to the nearest sample within 1 km', () => {
    const d = mkTrack(5, 1, 6);
    d.d = [0, 300, 600, 900, 1200, 1500];
    d.ri = [0, 0, 1, 1, 2, -1];
    d.summit = { ...d.summit, lat: d.lat[5], lon: d.lon[5] };
    expect(summitRegionIdx(d)).toBe(2); // last sample outside → previous one (300 m away)
    d.summit = { ...d.summit, lat: d.lat[2], lon: d.lon[2] };
    expect(summitRegionIdx(d)).toBe(1); // summit inside the track
    d.ri = [0, -1, -1, -1, -1, -1];
    d.summit = { ...d.summit, lat: d.lat[5], lon: d.lon[5] };
    expect(summitRegionIdx(d)).toBe(-1); // nearest region > 1 km away
  });
});

describe('performance', () => {
  it('rates 2,700 tours in well under a quarter second (cold bulletin cache)', () => {
    const live = compactBulletin(loadFixture('slf-2026-12-09-en.json'), 'en', 'now');
    const regions = Object.keys(live.regionToBulletin);
    const r = rng(42);
    const tours: TourIndexEntry[] = [];
    for (let i = 0; i < 2700; i++) {
      const f: number[] = [];
      const groups = 5 + Math.floor(r() * 40);
      for (let g = 0; g < groups; g++) {
        const sc = Math.floor(r() * 4);
        f.push(Math.floor(r() * regions.length), 12 + Math.floor(r() * 20), Math.floor(r() * 9) - 1, sc, Math.min(5, sc + 1), 10 + Math.floor(r() * 200));
      }
      tours.push(mkEntry(f, { id: `t${i}`, rg: regions[i % regions.length] }));
    }
    let best = Infinity;
    for (let k = 0; k < 3; k++) {
      const b = structuredClone(live); // new object → cold compile cache
      const t0 = performance.now();
      const out = rateAll(tours, regions, b);
      best = Math.min(best, performance.now() - t0);
      expect(Object.keys(out)).toHaveLength(2700);
    }
    // Generous bound: vitest runs files in parallel, so wall-clock numbers are noisy (typically ~10–30 ms).
    expect(best).toBeLessThan(250);
  });
});

describe('labels and formatting', () => {
  it('constants', () => {
    expect(RISK_COLORS).toEqual({ green: '#16a34a', orange: '#f59e0b', red: '#e11d48', unknown: '#94a3b8' });
    expect(RISK_LABEL).toEqual({ green: 'Favourable', orange: 'Be careful', red: 'Not today', unknown: 'No verdict' });
    expect(DANGER_COLORS[3]).toBe('#ff9900');
    expect(DANGER_LABEL[5]).toBe('Very high');
    expect(Object.keys(PROBLEM_LABEL)).toHaveLength(8);
    expect(problemLabel('glide_cracks')).toBe('Glide cracks');
  });
  it('formatLevel', () => {
    expect(formatLevel(3, 'minus')).toBe('3−');
    expect(formatLevel(3, 'neutral')).toBe('3');
    expect(formatLevel(3)).toBe('3');
    expect(formatLevel(3, 'plus')).toBe('3+');
    expect(formatLevel(0)).toBe('–');
  });
  it('formatAspects / formatSlopeRange', () => {
    expect(formatAspects(0b11)).toBe('N–NE');
    expect(formatAspects(0b10000001)).toBe('NW–N');
    expect(formatAspects(0b11000111)).toBe('W–N–E');
    expect(formatAspects(0b11001111)).toBe('W–N–SE');
    expect(formatAspects(0b10001)).toBe('N, S');
    expect(formatAspects(0xff)).toBe('all aspects');
    expect(formatSlopeRange(2, 2)).toBe('35–40°');
    expect(formatSlopeRange(1, 3)).toBe('30–45°');
    expect(formatSlopeRange(3, 5)).toBe('≥ 40°');
  });
});

describe('SAC grade bounds the steepness of the route itself (steep terrain beside the mapped line)', () => {
  const b3 = mkBulletin({ level: 3 });
  const rate = (d: string, f: number[], b: BulletinSummary = b3) => rateTour(mkEntry(f, { d }), REGIONS, b);

  it('grade → highest slope class the route itself takes', () => {
    expect(['L', 'L+', 'WS-', 'WS', 'WS+', 'ZS-', 'ZS', 'ZS+', 'S', 'S+', 'SS-', 'SS', ''].map(gradeSlopeCap)).toEqual([
      1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 5, 5, 5,
    ]);
    expect(gradeSlopeCap('–')).toBe(5);
    expect(gradeSlopeCap(undefined)).toBe(5);
  });

  it('Rottälligrat case: a WS- line touching 45–50° below the core zone is orange, not red', () => {
    // Level 3, core zone N–NE ≥ 2000 m; 90 m at 1600 m, N, line on 45–50° (sc 4) → Le 2 would make it red.
    const f = cell(LOW, N, 4, 4, 90);
    expect(rate('', f).cls).toBe('red'); // unknown grade: plain GRM
    const r = rate('WS-', f);
    expect(r).toMatchObject({ cls: 'orange', redM: 0, orangeM: 90 });
    expect(r.reasons[0].text).toMatch(/^≈90 m right beside 45–50° N slopes at 1500–1600 m outside the core zone \(level 3\) — steeper than a WS- route goes/);
  });

  it('never turns a tour green: a would-be-red spot beside the route keeps it orange', () => {
    const r = rate('L', cell(LOW, N, 4, 4, 15));
    expect(r.cls).toBe('orange');
    expect(rate('L', cell(LOW, N, 3, 0, 100), mkBulletin({ level: 1 })).cls).toBe('green'); // Le 1: fine either way
  });

  it('what the route itself skis still counts: WS in the core zone at level 3 stays red (35–40° ≥ red)', () => {
    const r = rate('WS', cell(HIGH, N, 4, 4, 100));
    expect(r.cls).toBe('red');
    expect(r.reasons[0].text).toMatch(/≈100 m of 35–40° N slopes .* in today's core zone/);
  });

  it('no relief from level 4: large avalanches from the slopes beside reach the route', () => {
    expect(rate('L', cell(LOW, S, 3, 3, 100), mkBulletin({ level: 4 })).cls).toBe('red');
  });

  it('track colours follow the same rule (rateTrack ≡ rateTour)', () => {
    const detail = mkTrack(7, 1, 120);
    detail.difficulty = 'WS-';
    for (let i = 40; i < 44; i++) {
      detail.el[i] = 1550;
      detail.asp[i] = N;
      detail.sc[i] = 4;
      detail.nc[i] = 4;
    }
    const t = rateTrack(detail, REGIONS, b3);
    const e = entryFromDetail(detail, REGIONS, fingerprintFromDetail(detail));
    expect(rateTour(e, REGIONS, b3)).toEqual(t.risk);
    expect(t.samples.slice(40, 44)).toEqual(['orange', 'orange', 'orange', 'orange']);
  });
});

describe('short stretches of steep ground beside the route on low-danger days (rule 5c)', () => {
  const b1 = mkBulletin({ level: 1 });
  const rate = (f: number[], b: BulletinSummary = b1, d = 'WS-') => rateTour(mkEntry(f, { d }), REGIONS, b);
  /** `m` metres of a WS- line drawn on 45–50° ground: the route passes beside it. */
  const beside = (m: number, band = HIGH, asp = S) => cell(band, asp, 4, 4, m);

  it('up to 100 m at level 1 is favourable, and the warning stays on the tour', () => {
    const r = rate(beside(100));
    expect(r).toMatchObject({ cls: 'green', orangeM: 100, redM: 0 });
    expect(r.reasons[0]).toMatchObject({ severity: 'orange' });
    expect(r.reasons[0].text).toMatch(/^Short section: ≈100 m right beside 45–50° S slopes .*stay on the gentle line, off and away from them/);
  });

  it('more than 100 m, also in several stretches, is still "Be careful"', () => {
    expect(rate(beside(101)).cls).toBe('orange');
    expect(rate([...beside(60), ...beside(60, LOW)]).cls).toBe('orange');
  });

  it('counts at level 2 outside the core zone, not inside it, and never from level 3', () => {
    const b2 = mkBulletin({ level: 2 });
    expect(rate(beside(60), b2).cls).toBe('green');
    expect(rate(beside(60, HIGH, N), b2).cls).toBe('orange');
    expect(rate(beside(60), mkBulletin({ level: 3 })).cls).toBe('orange');
  });

  it('steep ground the route itself goes over still counts from 30 m', () => {
    expect(rate(cell(HIGH, S, 4, 4, 40), b1, 'S').cls).toBe('orange');
    expect(rate([...beside(60), ...cell(LOW, S, 3, 3, 40)], mkBulletin({ level: 1, sub: 'plus' }), 'ZS').cls).toBe('orange');
  });

  it.each(['persistent_weak_layers', 'wet_snow', 'gliding_snow'] as const)('not where %s is the problem', (type) => {
    const b = mkBulletin({ level: 1, problems: [{ type, aspects: [], period: 'all_day', level: 1 }] });
    expect(rate(beside(60), b).cls).toBe('orange');
  });

  it('list and detail view agree, and the map still marks the spot', () => {
    const detail = mkTrack(7, 1, 120);
    detail.difficulty = 'WS-';
    detail.sc = detail.sc.map(() => 0);
    detail.nc = detail.nc.map(() => 0);
    detail.sc[40] = detail.nc[40] = 4;
    detail.asp[40] = S;
    const t = rateTrack(detail, REGIONS, b1);
    expect(t.risk.cls).toBe('green');
    expect(rateTour(entryFromDetail(detail, REGIONS, fingerprintFromDetail(detail)), REGIONS, b1)).toEqual(t.risk);
    expect(t.samples[40]).toBe('orange');
  });
});

describe('regions crossed on gentle terrain (TourIndexEntry.rr)', () => {
  const two = (approach: DangerLevel): BulletinSummary => {
    const a = mkBulletin({ regions: ['CH-A'], level: 2 });
    const b = mkBulletin({ regions: ['CH-B'], level: approach });
    return {
      ...a,
      bulletins: { B1: a.bulletins.B1, B2: { ...b.bulletins.B1, key: 'B2' } },
      regionToBulletin: { 'CH-A': 'B1', 'CH-B': 'B2' },
    };
  };
  const regions = ['CH-A', 'CH-B'];
  const gentle = (rr?: number[]) => mkEntry([], { rg: 'CH-A', rr });

  it('a level-5 approach region makes the tour red, level 4 at least orange', () => {
    expect(rateTour(gentle(), regions, two(5)).cls).toBe('green'); // without rr the approach is invisible
    expect(rateTour(gentle([0, 20, 25, 1, 14, 18]), regions, two(5))).toMatchObject({ cls: 'red', level: 5 });
    expect(rateTour(gentle([0, 20, 25, 1, 14, 18]), regions, two(4))).toMatchObject({ cls: 'orange', level: 4 });
  });

  it('rateTrack derives the same ranges from the track (regionRangesFromDetail)', () => {
    const detail = mkTrack(11, 2, 80);
    const rr = regionRangesFromDetail(detail);
    expect(rr.length % 3).toBe(0);
    for (let i = 0; i < rr.length; i += 3) expect(rr[i + 1]).toBeLessThanOrEqual(rr[i + 2]);
    const e = { ...entryFromDetail(detail, regions, fingerprintFromDetail(detail)), rr };
    const b = two(4);
    expect(rateTour(e, regions, b)).toEqual(rateTrack(detail, regions, b).risk);
  });
});

describe('favourable verdict wording (no false reassurance)', () => {
  it('short sections over the caution limit stay visible as orange on a green tour', () => {
    const r = rateTour(mkEntry(cell(HIGH, N, 1, 1, 20)), REGIONS, mkBulletin({ level: 3 }));
    expect(r.cls).toBe('green');
    expect(r.reasons.some((x) => x.severity === 'orange' && /^Short section: ≈20 m of 30–35° N slopes/.test(x.text))).toBe(true);
    expect(r.reasons.some((x) => /within today's limits/.test(x.text))).toBe(false);
  });
  it('a gentle track does not claim the steep slopes nearby are fine', () => {
    const r = rateTour(mkEntry(cell(HIGH, S, 0, 3, 100)), REGIONS, mkBulletin({ level: 2 }));
    expect(r.cls).toBe('green');
    expect(r.reasons.map((x) => x.text).join(' ')).toMatch(/Track stays below 30° — fits today's level 2; keep away from the steeper slopes nearby/);
  });
});

describe('regions today’s bulletin does not rate (rule 1)', () => {
  // CH-B is a real SLF region that today's bulletin leaves out (e.g. no snow on low ground).
  const regions = ['CH-A', 'CH-B'];
  const b1 = mkBulletin({ level: 1, regions: ['CH-A'] });

  it('steep terrain in an unrated region turns a green verdict into "No verdict"', () => {
    expect(rateTour(mkEntry(cell(HIGH, S, 2, 2, 400, 0), { rg: 'CH-A' }), regions, b1).cls).toBe('green');
    const r = rateTour(mkEntry([...cell(HIGH, S, 1, 1, 100, 0), ...cell(HIGH, S, 2, 2, 400, 1)], { rg: 'CH-A' }), regions, b1);
    expect(r.cls).toBe('unknown');
    expect(r.reasons).toHaveLength(1);
    expect(r.reasons[0]).toMatchObject({ severity: 'unknown' });
    expect(r.reasons[0].text).toMatch(/region today's SLF bulletin doesn't rate/);
  });
  it('a summit in an unrated region gives no verdict instead of borrowing a neighbour’s bulletin', () => {
    expect(rateTour(mkEntry(cell(HIGH, S, 1, 1, 50, 0), { rg: 'CH-B' }), regions, b1).cls).toBe('unknown');
  });
  it('never makes an orange or red tour less cautious', () => {
    const b3 = mkBulletin({ level: 3, regions: ['CH-A'] });
    expect(rateTour(mkEntry(cell(HIGH, N, 2, 2, 400, 1), { rg: 'CH-A' }), regions, b3).cls).toBe('red');
    // Summit in the unrated region: steep terrain there is still rated with the neighbour's bulletin (only adds caution).
    const e = mkEntry([...cell(HIGH, S, 0, 0, 50, 0), ...cell(HIGH, N, 1, 1, 100, 1)], { rg: 'CH-B' });
    expect(rateTour(e, regions, b3).cls).toBe('orange');
    // Nothing on the route has a bulletin at all → no verdict.
    expect(rateTour(mkEntry(cell(HIGH, N, 2, 2, 400, 1), { rg: 'CH-B' }), regions, b3).cls).toBe('unknown');
  });
  it('steep terrain outside every SLF region (across the border) also gives no verdict instead of green', () => {
    const r = rateTour(mkEntry([...cell(HIGH, S, 1, 1, 100, 0), ...cell(HIGH, S, 2, 2, 40, -1)], { rg: 'CH-A' }), regions, b1);
    expect(r.cls).toBe('unknown');
    expect(r.reasons[0].text).toMatch(/outside the SLF bulletin area/);
  });
  it('a no-verdict tour keeps the level and the warnings from the rated part', () => {
    const b2 = mkBulletin({
      level: 2,
      regions: ['CH-A'],
      problems: [
        { type: 'wind_slab', aspects: ['N', 'NE'], period: 'all_day', lo: 2000 },
        { type: 'wet_snow', aspects: [], period: 'later' },
      ],
    });
    // 20 m of 35–40° N in the core zone at level 2: a short orange section on an otherwise green tour.
    const rated = mkEntry(cell(HIGH, N, 2, 2, 20, 0), { rg: 'CH-A' });
    const g = rateTour(rated, regions, b2);
    expect(g.cls).toBe('green');
    const u = rateTour({ ...rated, f: [...rated.f!, ...cell(HIGH, S, 1, 1, 50, 1)] }, regions, b2);
    expect(u).toMatchObject({ cls: 'unknown', level: 2, score: 0, orangeM: g.orangeM, uncovered: true });
    expect(u.reasons[0].severity).toBe('unknown');
    const warnings = g.reasons.filter((x) => x.severity !== 'green');
    expect(warnings.length).toBeGreaterThanOrEqual(2);
    for (const w of warnings) expect(u.reasons).toContainEqual(w);
    expect(u.reasons.some((x) => x.severity === 'green')).toBe(false);
  });
  it('a no-verdict tour with many short sections keeps the "start early" warning (≤ 5 reasons)', () => {
    const b: BulletinSummary = {
      ...mkBulletin({ regions: ['CH-A'] }),
      bulletins: {
        B1: {
          key: 'B1',
          danger: [
            { level: 2, period: 'all_day', lo: 2000 },
            { level: 2, sub: 'plus', period: 'all_day', lo: 2000, aspects: ['E'] },
            { level: 1, period: 'all_day', hi: 2000 },
          ],
          problems: [
            { type: 'wind_slab', aspects: ['N', 'NE', 'NW'], lo: 2000, period: 'all_day' },
            { type: 'gliding_snow', aspects: [], hi: 1600, period: 'later' },
          ],
        },
      },
    };
    // Four short (7 m) over-limit sections in different groups (28 m < 30 m) + 30 m near steep ground in unrated CH-B.
    const f = [...cell(18, 4, 4, 4, 7), ...cell(25, 0, 2, 2, 7), ...cell(25, 2, 3, 3, 7), ...cell(25, 4, 4, 4, 7)];
    const e = mkEntry(f, { rg: 'CH-A', lo: 1500, hi: 2800 });
    const rated = rateTour(e, regions, b);
    expect(rated.cls).toBe('green');
    const early = rated.reasons.find((x) => /start early/.test(x.text));
    expect(early).toBeTruthy();
    const u = rateTour({ ...e, f: [...f, ...cell(20, 0, 0, 1, 30, 1)] }, regions, b);
    expect(u).toMatchObject({ cls: 'unknown', uncovered: true });
    expect(u.reasons.length).toBeLessThanOrEqual(5);
    expect(u.reasons[0].severity).toBe('unknown');
    expect(u.reasons).toContainEqual(early);
  });
  it('a gentle crossing of an unrated region (no slope ≥ 30° on or near the track) keeps the verdict', () => {
    expect(rateTour(mkEntry(cell(HIGH, S, 1, 1, 100, 0), { rg: 'CH-A', rr: [1, 8, 11] }), regions, b1).cls).toBe('green');
  });
  it('rateTrack never draws terrain in an unrated region green, and agrees with rateTour', () => {
    const b3 = mkBulletin({ level: 3, regions: ['CH-A'] });
    let checked = 0;
    let rated = 0; // tracks with a real verdict and samples in the unrated region
    for (let seed = 1; seed <= 40; seed++) {
      const detail = mkTrack(seed, 2);
      const t = rateTrack(detail, regions, b3);
      expect(t.risk).toEqual(rateTour(entryFromDetail(detail, regions, fingerprintFromDetail(detail)), regions, b3));
      let inUnrated = 0;
      (detail.ri ?? []).forEach((ri, i) => {
        if (ri === 0) return;
        // Unrated region (1) or outside every SLF region (−1): never drawn green.
        expect(t.samples[i]).not.toBe('green');
        if (ri === 1) inUnrated++;
      });
      checked += inUnrated;
      if (inUnrated && (t.risk.cls === 'orange' || t.risk.cls === 'red')) rated++;
    }
    expect(checked).toBeGreaterThan(0);
    expect(rated).toBeGreaterThan(0);
  });
});

describe('green reason names the level where the steepest sections are', () => {
  it('not a higher level from a region the route only crosses on gentle terrain', () => {
    const a = mkBulletin({ level: 1, regions: ['CH-A'] });
    const c = mkBulletin({ level: 3, regions: ['CH-C'] });
    const b: BulletinSummary = {
      ...a,
      regionToBulletin: { 'CH-A': 'B1', 'CH-C': 'B3' },
      regionNames: { ...a.regionNames, ...c.regionNames },
      bulletins: { B1: a.bulletins.B1, B3: c.bulletins.B1 },
    };
    const r = rateTour(mkEntry(cell(HIGH, S, 2, 2, 200, 0), { rg: 'CH-A', rr: [1, 6, 8] }), ['CH-A', 'CH-C'], b);
    expect(r).toMatchObject({ cls: 'green', level: 3 });
    const steep = r.reasons.find((x) => /Steepest sections/.test(x.text));
    expect(steep?.text).toMatch(/within today's limits for level 1 where they lie/);
  });
});
