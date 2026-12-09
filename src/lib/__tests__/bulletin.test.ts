import { describe, expect, it } from 'vitest';
import {
  bulletinForRegion,
  compactBulletin,
  parseBound,
  parseLevel,
  stripHtml,
} from '@/lib/bulletin';
import { loadFixture } from './helpers';

const FETCHED = '2026-12-09T17:05:00Z';

describe('compactBulletin — live winter fixture (SLF 2026-12-09, one bulletin per region)', () => {
  const raw = loadFixture('slf-2026-12-09-en.json');
  const s = compactBulletin(raw, 'en', FETCHED);

  it('keeps header fields', () => {
    expect(s.source).toBe('SLF');
    expect(s.lang).toBe('en');
    expect(s.fetchedAt).toBe(FETCHED);
    expect(s.publicationTime).toBe('2026-12-09T16:00:00Z');
    expect(s.validFrom).toBe('2026-12-09T16:00:00Z');
    expect(s.validTo).toBe('2026-12-10T16:00:00Z');
    expect(s.nextUpdate).toBe('2026-12-10T07:00:00Z');
  });

  it('maps every region to its bulletin and keeps region names', () => {
    expect(Object.keys(s.regionToBulletin)).toHaveLength(8);
    expect(Object.keys(s.bulletins)).toHaveLength(8);
    expect(s.regionNames['CH-1243']).toBe('Schreckhorn');
    for (const key of Object.values(s.regionToBulletin)) expect(s.bulletins[key]?.key).toBe(key);
    expect(s.regionToBulletin['CH-1243']).toBe('5fe756c2-c8a7-4ac2-a597-a918da848469');
  });

  it('parses danger levels and subdivisions', () => {
    const lv = (r: string) => bulletinForRegion(s, r)!.danger[0];
    expect(lv('CH-1243')).toMatchObject({ level: 4, sub: 'minus', period: 'all_day' });
    expect(lv('CH-1213')).toMatchObject({ level: 3, sub: 'plus' });
    expect(lv('CH-1112')).toMatchObject({ level: 3, sub: 'neutral' });
    expect(lv('CH-4222')).toMatchObject({ level: 2, sub: 'plus' });
    expect(lv('CH-6121').level).toBe(1);
    expect(lv('CH-6121').sub).toBeUndefined();
    // No elevation split in the rating → no bounds
    expect(lv('CH-1243').lo).toBeUndefined();
    expect(lv('CH-1243').hi).toBeUndefined();
  });

  it('parses problems: type, aspects, bounds, level, core text, comments', () => {
    const b = bulletinForRegion(s, 'CH-1213')!;
    expect(b.problems.map((p) => p.type)).toEqual(['new_snow', 'persistent_weak_layers', 'wet_snow']);
    const [ns, pwl, wet] = b.problems;
    expect(ns.lo).toBe(1600);
    expect(ns.hi).toBeUndefined();
    expect(ns.aspects).toEqual(['N', 'NE', 'E', 'SE', 'SW', 'W', 'NW']);
    expect(ns.level).toBe(3);
    expect(ns.sub).toBe('plus');
    expect(ns.coreText).toMatch(/Danger level "considerable" \(3\+\)/);
    expect(wet.hi).toBe(1600);
    expect(wet.lo).toBeUndefined();
    expect(wet.aspects).toEqual(['N', 'NE', 'E', 'W', 'NW']);
    // HTML stripped
    expect(ns.comment).toBeTruthy();
    expect(ns.comment).not.toMatch(/<[a-z/]/i);
    expect(ns.comment).toContain('\n');
    // identical group text is kept once (on the first problem of the group)
    expect(pwl.comment).toBeUndefined();
  });

  it('strips HTML of the text blocks', () => {
    const b = bulletinForRegion(s, 'CH-1243')!;
    expect(b.weather).toMatch(/^09\.12\. 17:00 – 10\.12\. 17:00\n/);
    expect(b.weather).toContain('• Fresh snow at 2000 m: 39 cm');
    expect(b.weather).not.toMatch(/&nbsp;|<li>/);
    expect(b.snowpack).toMatch(/faceted/);
    expect(b.tendency).toBeTruthy();
    expect(b.unscheduled).toBeUndefined();
  });

  it('is much smaller than the upstream payload', () => {
    expect(JSON.stringify(s).length).toBeLessThan(JSON.stringify(raw).length * 0.7);
  });
});

describe('compactBulletin — spring fixture (SLF 2025-04-10, multi-region bulletins, afternoon rating)', () => {
  const s = compactBulletin(loadFixture('slf-2025-04-10-en.json'), 'en', FETCHED);

  it('maps all regions of grouped bulletins', () => {
    expect(Object.keys(s.bulletins)).toHaveLength(2);
    expect(Object.keys(s.regionToBulletin)).toHaveLength(40);
    expect(s.regionToBulletin['CH-7222']).toBe('04957e87-66e8-4df1-852a-6efd271eb2fc');
    expect(s.regionToBulletin['CH-1213']).toBe('adec55e5-4171-4731-8ece-c4f6d45e8aa3');
  });

  it('keeps all_day and later ratings and later problems without bounds', () => {
    const b = bulletinForRegion(s, 'CH-7222')!;
    expect(b.danger).toEqual([
      { level: 2, period: 'all_day', sub: 'minus' },
      { level: 2, period: 'later' },
    ]);
    const wet = b.problems.find((p) => p.type === 'wet_snow')!;
    expect(wet).toMatchObject({ period: 'later', aspects: [] });
    expect(wet.lo).toBeUndefined();
    expect(wet.hi).toBeUndefined();
    const b2 = bulletinForRegion(s, 'CH-1213')!;
    expect(b2.danger.map((d) => `${d.level}/${d.period}`)).toEqual(['1/all_day', '2/later']);
    expect(b2.problems[0].type).toBe('no_distinct_avalanche_problem');
  });
});

describe('compactBulletin — elevation-split ratings, treeline, merging, robustness', () => {
  const live = loadFixture('slf-2026-12-09-en.json');

  it('parses elevation-split ratings incl. "treeline"', () => {
    // SLF currently never splits ratings by elevation; this variant follows the CAAML v6 / EAWS format.
    const b = structuredClone(live.bulletins[0]);
    b.dangerRatings = [
      { mainValue: 'considerable', validTimePeriod: 'all_day', elevation: { lowerBound: 'treeline' }, customData: { CH: { subdivision: 'plus' } } },
      { mainValue: 'moderate', validTimePeriod: 'all_day', elevation: { upperBound: 'treeline' } },
      { mainValue: 'high', validTimePeriod: 'later', elevation: { lowerBound: '2800' }, aspects: ['N', 'NE'] },
    ];
    const s = compactBulletin({ bulletins: [b] }, 'en', FETCHED);
    const d = bulletinForRegion(s, b.regions[0].regionID)!.danger;
    expect(d[0]).toEqual({ level: 3, period: 'all_day', sub: 'plus', lo: 2000, treeline: true });
    expect(d[1]).toEqual({ level: 2, period: 'all_day', hi: 2000, treeline: true });
    expect(d[2]).toEqual({ level: 4, period: 'later', lo: 2800, aspects: ['N', 'NE'] });
  });

  it('merges identical bulletins so several regions share one key', () => {
    const a = live.bulletins[0];
    const copy = structuredClone(a);
    copy.bulletinID = 'copy';
    copy.regions = [{ regionID: 'CH-9999', name: 'Copy' }];
    const s = compactBulletin({ bulletins: [a, copy] }, 'en', FETCHED);
    expect(Object.keys(s.bulletins)).toHaveLength(1);
    expect(s.regionToBulletin['CH-9999']).toBe(s.regionToBulletin[a.regions[0].regionID]);
    expect(s.regionNames['CH-9999']).toBe('Copy');
  });

  it('does not crash on missing / odd fields and passes unknown problem types through', () => {
    expect(compactBulletin(null, 'en', FETCHED).bulletins).toEqual({});
    expect(compactBulletin({}, 'en', FETCHED).regionToBulletin).toEqual({});
    expect(compactBulletin({ bulletins: [{}, null, 3, { regions: 'x' }] }, 'en', FETCHED).bulletins).toEqual({});
    const s = compactBulletin(
      {
        bulletins: [
          {
            regions: [{ regionID: 'CH-1' }],
            dangerRatings: [{ mainValue: 'no_rating' }, { mainValue: 'very_high' }, null],
            avalancheProblems: [
              { problemType: 'glide_cracks', aspects: ['N', 'XX', 7], elevation: { lowerBound: 'abc' } },
              { aspects: ['N'] },
            ],
            tendency: { comment: '<p>Rising</p>' },
          },
        ],
      },
      'de',
      FETCHED,
    );
    const b = bulletinForRegion(s, 'CH-1')!;
    expect(b.key).toBe('b0');
    expect(b.danger).toEqual([{ level: 5, period: 'all_day' }]);
    expect(b.problems).toEqual([{ type: 'glide_cracks', aspects: ['N'], period: 'all_day' }]);
    expect(b.tendency).toBe('Rising');
    expect(s.publicationTime).toBe('');
    expect(s.nextUpdate).toBeUndefined();
  });
});

describe('parsers', () => {
  it('parseLevel', () => {
    expect(parseLevel('low')).toBe(1);
    expect(parseLevel('very_high')).toBe(5);
    expect(parseLevel('3')).toBe(3);
    expect(parseLevel('no_snow')).toBeNull();
    expect(parseLevel(undefined)).toBeNull();
  });
  it('parseBound', () => {
    expect(parseBound('2200')).toEqual({ m: 2200 });
    expect(parseBound('treeline')).toEqual({ m: 2000, treeline: true });
    expect(parseBound('')).toBeNull();
  });
  it('stripHtml', () => {
    expect(stripHtml('a<br/>b')).toBe('a\nb');
    expect(stripHtml('<h2>T</h2><ul><li>x&nbsp;1</li><li>y &amp; z</li></ul>')).toBe('T\n• x 1\n• y & z');
    expect(stripHtml('<p>&#8211; &uuml;</p>')).toBe('– ü');
    expect(stripHtml(42)).toBe('');
  });
});
