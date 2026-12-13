import { describe, expect, it } from 'vitest';
import {
  JOIN_M,
  MAX_JOINS,
  SECTION_TEXT_DENY,
  SECTION_TEXT_MAX,
  describeSections,
  sectionTextProblems,
  shortName,
} from './section-text.mjs';

// Synthetic tracks in local metres (x east, y north) around 7.8° E / 46.6° N, converted to degrees the way the module
// converts them back, so distances come out as written here.
const RAD = Math.PI / 180;
const KX = 111320 * Math.cos(46.6 * RAD);
const KY = 110574;
const X0 = 600000;
const Y0 = 5150000;

/** Samples every ~30 m from (x0, y0, el0) to (x1, y1, el1). */
const line = (x0, y0, e0, x1, y1, e1, step = 30) => {
  const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / step));
  return Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n, Math.round(e0 + ((e1 - e0) * i) / n)]);
};

/** { e, d } for a tour (st-…) or a section (sn-…); the summit is the last sample unless `summitAt`. */
function item(id, pts, { n = 'Testhorn', sac = true, label = 'Start', summitAt } = {}) {
  const lat = pts.map(([, y]) => (Y0 + y) / KY);
  const lon = pts.map(([x]) => (X0 + x) / KX);
  const el = pts.map((p) => p[2]);
  const d = [0];
  for (let i = 1; i < pts.length; i++) d.push(d[i - 1] + Math.round(Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])));
  const si = summitAt ?? pts.length - 1;
  const section = id.startsWith('sn-');
  return {
    e: { id, n: section ? 'Ski route section' : n, d: sac && !section ? 'WS' : '', t: '', el: el[si] },
    d: { lat, lon, el, d, summit: { lat: lat[si], lon: lon[si], el: el[si] }, start: { label: section ? 'Low end' : label }, sacUrl: '' },
  };
}

const one = (tours, section) => describeSections(tours, [section])[0];

describe('describeSections: joins at the ends', () => {
  const tourA = item('st-1', line(0, 0, 1500, 3000, 0, 2500));

  it('an end 5 m from a tour track branches off it', () => {
    const r = one([tourA], item('sn-1', line(1500, 5, 2000, 1500, 1000, 2300)));
    expect(r).toEqual({ id: 'sn-1', kind: 'branch', text: 'Branches off the Testhorn route at 2000 m', joins: ['st-1'] });
  });

  it('an end 30 m away does not branch, and joins nothing', () => {
    const r = one([tourA], item('sn-1', line(1500, 30, 2000, 1500, 1000, 2300)));
    expect(30).toBeGreaterThan(JOIN_M);
    expect(r.kind).not.toBe('branch');
    expect(r.text).not.toMatch(/^Branches/);
    expect(r.text).toBe('2000–2300 m, 100 m N of the Testhorn route');
    expect(r.joins).toEqual([]);
  });

  it('an end at an SAC tour’s start place says so and joins it', () => {
    const p = item('st-5', line(0, 0, 1200, 3000, 0, 2600), { label: 'Testdorf SAC' });
    const r = one([p], item('sn-2', line(150, 150, 1230, 150, 1500, 1700)));
    expect(r).toEqual({ id: 'sn-2', kind: 'from-place', text: 'From Testdorf at 1230 m', joins: ['st-5'] });
  });

  it('joins at most 3 tours, SAC tours first, then nearest; all st- ids', () => {
    const tours = [
      item('st-10', line(-1500, 0, 1500, 1500, 0, 2500), { n: 'Unnamed', sac: false }),
      item('st-11', line(-1500, 8, 1500, 1500, 8, 2500), { n: 'Dhorn' }),
      item('st-12', line(-1500, 6, 1500, 1500, 6, 2500), { n: 'Chorn' }),
      item('st-13', line(-1500, 4, 1500, 1500, 4, 2500), { n: 'Bhorn' }),
      item('st-14', line(-1500, 2, 1500, 1500, 2, 2500), { n: 'Ahorn' }),
    ];
    const r = one(tours, item('sn-3', line(0, 0, 2000, 0, -1000, 2300)));
    expect(r.joins).toEqual(['st-14', 'st-13', 'st-12']);
    expect(r.joins.length).toBeLessThanOrEqual(MAX_JOINS);
    expect(r.text).toBe('Branches off the Ahorn route at 2000 m');
  });
});

describe('describeSections: the routes the text names are in joins, first', () => {
  it('a traverse between two routes joins both, even when 3 nearer tours of the first touch it (sn-3652)', () => {
    // the low end touches three Rossstock tracks (2, 4, 6 m), the far end one Blüemberg track (8 m)
    const ross = [2, 4, 6].map((dx, k) => item(`st-${10 + k}`, line(dx, -1500, 1300, dx, 1500, 1600), { n: 'Rossstock' }));
    const blue = item('st-20', line(608, -1500, 1300, 608, 1500, 1900), { n: 'Blüemberg' });
    const r = one([...ross, blue], item('sn-1', line(0, 0, 1450, 600, 0, 1455)));
    expect(r.text).toBe('Traverse at 1450 m between the Rossstock and Blüemberg routes');
    expect(r.joins).toEqual(['st-10', 'st-20', 'st-11']);
  });

  it('a section that meets a route on the way joins it', () => {
    const tour = item('st-5', line(-1000, 500, 1500, 1000, 500, 2000), { n: 'Mitte' });
    const r = one([tour], item('sn-2', line(0, 0, 1700, 0, 1000, 1900)));
    expect(r).toEqual({ id: 'sn-2', kind: 'meets', text: '1700–1900 m, meets the Mitte route', joins: ['st-5'] });
  });

  it('over a top between two bare heights: says they are the ends, never a range', () => {
    const up = line(0, 0, 2520, 500, 0, 2720);
    const down = line(500, 0, 2720, 1000, 0, 2520).slice(1);
    const same = describeSections([], [item('sn-3', [...up, ...down], { summitAt: up.length - 1 })])[0];
    expect(same.text).toBe('Over a 2720 m top, both ends at 2520 m');
    const down2 = line(500, 0, 2720, 1000, 0, 2580).slice(1);
    const diff = describeSections([], [item('sn-4', [...up, ...down2], { summitAt: up.length - 1 })])[0];
    expect(diff.text).toBe('Over a 2720 m top, ends at 2520 m and 2580 m');
  });
});

describe('describeSections: claims', () => {
  it('a track that dips 40 m or more is never a traverse', () => {
    const dip = item('sn-4', [
      [0, 0, 2000],
      [30, 0, 1980],
      [60, 0, 1960],
      [90, 0, 1955],
      [120, 0, 1970],
      [150, 0, 1990],
      [180, 0, 2005],
    ]);
    expect(one([], dip).kind).not.toBe('traverse');
    const flat = item('sn-5', [
      [0, 0, 2000],
      [30, 0, 1995],
      [60, 0, 1990],
      [90, 0, 1992],
      [120, 0, 1998],
      [150, 0, 2003],
      [180, 0, 2005],
    ]);
    expect(one([], flat)).toEqual({ id: 'sn-5', kind: 'traverse', text: 'Traverse at 2000 m', joins: [] });
  });

  it('an unnamed tour’s top is never a summit claim', () => {
    const pts = line(-3000, 0, 1500, 0, 0, 2500);
    const section = item('sn-6', line(0, -1000, 2000, 0, -10, 2490));
    const sac = one([item('st-7', pts, { n: 'Gipfel' })], section);
    expect(sac).toEqual({ id: 'sn-6', kind: 'to-summit', text: 'Up to Gipfel from 2000 m', joins: ['st-7'] });
    const unnamed = one([item('st-7', pts, { n: 'Gipfel', sac: false })], section);
    expect(unnamed.kind).not.toMatch(/summit/);
    expect(unnamed.text).not.toMatch(/Up to/);
    // only that it meets the track (10 m), and that route opens from the sheet
    expect(unnamed).toEqual({ id: 'sn-6', kind: 'meets', text: '2000–2490 m, meets the Gipfel route', joins: ['st-7'] });
  });

  it('two SAC summits at the same spot: the lower fid wins, whatever the order', () => {
    const alpha = item('st-20', line(5000, -3000, 1500, 5000, 0, 2500), { n: 'Alpha' });
    const beta = item('st-3', line(8000, 0, 1500, 5000, 0, 2500), { n: 'Beta' });
    const s = item('sn-8', line(5000, 1000, 2000, 5000, 10, 2490));
    expect(one([alpha, beta], s)).toEqual({ id: 'sn-8', kind: 'to-summit', text: 'Up to Beta from 2000 m', joins: ['st-3'] });
    expect(one([beta, alpha], s)).toEqual(one([alpha, beta], s));
  });
});

describe('describeSections: output', () => {
  const tours = [
    item('st-1', line(0, 0, 1500, 3000, 0, 2500), { n: 'Testhorn (Nordgrat / Ost)' }),
    item('st-2', line(0, 2000, 1400, 0, 5000, 2900), { n: 'Piz Test', label: 'Sur' }),
    item('st-3', line(3000, 0, 2500, 3000, 3000, 1800), { n: 'Anderhorn', sac: false }),
    item('st-4', line(-2000, -2000, 1300, 0, 0, 1500), { n: 'Testhorn SAC' }),
    item('st-5', line(8000, 0, 1500, 5000, 0, 2500), { n: 'Beta' }),
    item('st-25', line(5000, -3000, 1500, 5000, 0, 2500), { n: 'Alpha' }),
  ];
  const sections = [
    item('sn-1', line(1500, 5, 2000, 1500, 1000, 2300)),
    item('sn-2', line(1500, 30, 2000, 1500, 1000, 2300)),
    item('sn-3', line(0, 2005, 1400, -500, 2500, 1700)),
    item('sn-4', line(1500, 0, 2000, 3000, 1500, 2150)),
    item('sn-5', line(5000, 1000, 2000, 5000, 10, 2490)),
    item('sn-6', line(20000, 0, 2000, 21000, 0, 2200)),
    item('sn-7', [...line(1000, 0, 1830, 1500, 400, 2100), ...line(1500, 400, 2100, 2000, 0, 2000).slice(1)], { summitAt: undefined }),
    item('sn-8', line(3000, 2990, 1800, 3500, 3500, 1810)),
  ];

  it('is the same, by id, whatever the order of tours and sections', () => {
    const base = describeSections(tours, sections);
    let seed = 3;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const shuffle = (a) => {
      const b = [...a];
      for (let i = b.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        [b[i], b[j]] = [b[j], b[i]];
      }
      return b;
    };
    for (let k = 0; k < 5; k++) {
      const got = new Map(describeSections(shuffle(tours), shuffle(sections)).map((r) => [r.id, r]));
      for (const r of base) expect(got.get(r.id)).toEqual(r);
    }
    expect(describeSections([...tours].reverse(), sections)).toEqual(base);
  });

  it('every route a text names is in its joins', () => {
    const names = new Map(tours.map((t) => [t.e.id, shortName(t.e.n)]));
    for (const r of describeSections(tours, sections)) {
      if (r.kind === 'near' || r.kind === 'alone') continue;
      const named = [...r.text.matchAll(/the (.+?) (?:route|and)\b/g), ...r.text.matchAll(/and (.+?) routes/g)].map((m) => m[1]);
      const joined = new Set(r.joins.map((id) => names.get(id)));
      for (const n of named) expect(joined.has(n), `${r.id}: ${r.text} → ${r.joins}`).toBe(true);
    }
  });

  it('every text is non-empty, at most 120 characters and free of denied words; joins ≤ 3 st- ids', () => {
    const out = describeSections(tours, sections);
    expect(out.map((r) => r.id)).toEqual(sections.map((s) => s.e.id));
    for (const r of out) {
      expect(sectionTextProblems(r.text)).toEqual([]);
      expect(r.text.length).toBeGreaterThan(0);
      expect(r.text.length).toBeLessThanOrEqual(SECTION_TEXT_MAX);
      expect(r.text).not.toMatch(SECTION_TEXT_DENY);
      expect(r.text).not.toMatch(/undefined|NaN|null/);
      expect(r.joins.length).toBeLessThanOrEqual(MAX_JOINS);
      for (const id of r.joins) expect(id).toMatch(/^st-\d+$/);
    }
    // the cases above, as a reader sees them
    const text = Object.fromEntries(out.map((r) => [r.id, r.text]));
    expect(text['sn-1']).toBe('Branches off the Testhorn route at 2000 m');
    expect(text['sn-5']).toBe('Up to Beta from 2000 m');
    expect(text['sn-6']).toBe('2000–2200 m, no described route within 1.5 km');
  });

  it('flags empty, long and denied texts', () => {
    expect(sectionTextProblems('')).toEqual(['empty']);
    expect(sectionTextProblems('  ')).toEqual(['empty']);
    expect(sectionTextProblems(undefined)).toEqual(['empty']);
    expect(sectionTextProblems('x'.repeat(SECTION_TEXT_MAX))).toEqual([]);
    expect(sectionTextProblems('x'.repeat(SECTION_TEXT_MAX + 1))[0]).toMatch(/over 120/);
    for (const w of ['safe', 'Easy', 'recommended', 'best', 'Avalanche'])
      expect(sectionTextProblems(`Branches off the ${w} route at 2000 m`)[0]).toMatch(/denied word/);
    expect(sectionTextProblems('Branches off the Bestia route at 2000 m')).toEqual([]);
  });

  it('shortens route names', () => {
    expect(shortName('Piz Alv (Val Minor / Fain)')).toBe('Piz Alv');
    expect(shortName('Wildhornhütte SAC')).toBe('Wildhornhütte');
    expect(shortName('Bishorn / Pointe Burnaby')).toBe('Bishorn');
    expect(shortName('Sés du Coeur/Pointe d’Arvouin')).toBe('Sés du Coeur');
  });
});
