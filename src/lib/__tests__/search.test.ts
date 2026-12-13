import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import {
  buildSectionSearch,
  buildTourSearch,
  compass8,
  searchSections,
  searchTours,
  sectionsView,
} from '@/lib/search';
import type { SectionSearchFile, TourIndexEntry, TourIndexFile, TourLinesFile } from '@/lib/types';
import {
  groupLine,
  keepsSearchOpen,
  refocusAfterPick,
  rowFocusProps,
  searchItems,
  searchKeyAction,
  sectionLine,
  sectionWhere,
  type SearchItem,
} from '@/components/SearchPanel';
import { distanceKm } from '@/lib/format';

const tour = (id: string, n: string, lat: number, lon: number, el: number, r = ''): TourIndexEntry => ({
  id,
  n,
  r,
  d: 'WS',
  lat,
  lon,
  slat: lat - 0.02,
  slon: lon,
  el,
  g: 1000,
  km: 5,
  t: '',
  lo: el - 1000,
  hi: el,
  rg: '',
  mx: 0,
  wz: 0,
});

/** An unnamed tour: a name from a place near its top, maybe a "Von …" route text, never an SAC grade or time. */
const unnamed = (id: string, n: string, lat: number, lon: number, el: number, r = ''): TourIndexEntry => ({
  ...tour(id, n, lat, lon, el, r),
  d: '',
  t: '',
});

// La Rosablanche summit at 46.0600, 7.3600; Schärhorn twice (the higher one is the summit used).
const TOURS = [
  tour('st-1', 'La Rosablanche', 46.06, 7.36, 3336, 'Von Siviez'),
  tour('st-2', 'Schärhorn', 46.8, 8.8, 3295),
  tour('st-3', 'Schärhorn', 46.81, 8.81, 3000),
  tour('st-4', 'Rosa Blanche Est', 46.1, 7.4, 3100),
  tour('st-5', 'Piz Ela', 46.6, 9.7, 3339),
];

const FILE: SectionSearchFile = {
  v: 1,
  generatedAt: 'T',
  names: ['La Rosablanche', 'Schärhorn', 'Piz Ela', 'Rosa Blanche Est', 'Nowhere'],
  s: [
    [10, 0, 46.07, 7.36, 2900, 2600, 300], // ~1.1 km N
    [11, 0, 46.0636, 7.355, 3160, 3000, 160], // ~0.55 km NW
    [12, 0, 46.05, 7.36, 1820, 1500, 320], // ~1.1 km S
    [13, 0, 46.06, 7.39, 2500, 2200, 300], // ~2.3 km E
    [20, 1, 46.8, 8.8, 3200, 2900, 300],
    [30, 2, 46.6, 9.69, 3000, 2600, 400],
    [31, 2, 46.6, 9.71, 3100, 2800, 300],
    [40, 3, 46.1, 7.4, 3000, 2700, 300],
    [50, 4, 46.5, 8.0, 2200, 2000, 200],
    [51, 4, 46.51, 8.0, 2400, 2000, 400],
  ],
};

const idx = buildSectionSearch(FILE, TOURS);

describe('section search', () => {
  it('groups the sections by summit, nearest to the summit first, with distance and direction', () => {
    const [g] = searchSections(idx, 'la rosablanche');
    expect(g.name).toBe('La Rosablanche');
    expect(g.summit).toEqual({ lat: 46.06, lon: 7.36 });
    expect(g.members.map((m) => m.id)).toEqual(['sn-11', 'sn-10', 'sn-12', 'sn-13']);
    expect(g.members.map((m) => m.dir)).toEqual(['NW', 'N', 'S', 'E']);
    expect(g.members[0].distKm).toBeCloseTo(0.55, 1);
    expect(g.members[3].distKm).toBeCloseTo(2.3, 1);
    expect([g.elMin, g.elMax]).toEqual([1820, 3160]);
    expect(g.members[0]).toMatchObject({ lat: 46.0636, lon: 7.355, el: 3160, lo: 3000, g: 160 });
  });

  it('takes the highest tour of that exact name as the summit; without one, highest top first', () => {
    const [s] = searchSections(idx, 'scharhorn');
    expect(s.summit).toEqual({ lat: 46.8, lon: 8.8 });
    const [n] = searchSections(idx, 'nowhere');
    expect(n.summit).toBeUndefined();
    expect(n.members.map((m) => m.id)).toEqual(['sn-51', 'sn-50']);
    expect(n.members[0].distKm).toBeUndefined();
    expect(n.members[0].dir).toBeUndefined();
  });

  it('measures each section from its own nearest peak of that name; no distance when none is in reach', () => {
    const tours = [
      tour('st-1', 'Sasso Rosso', 46.32753, 8.75097, 2449),
      tour('st-2', 'Sasso Rosso', 46.36933, 9.95781, 3512), // another peak, 93 km away
      tour('st-3', 'Witi P. 2623', 46.74729, 9.86854, 2623),
      tour('st-4', 'Witi P. 2623', 46.77214, 9.8486, 2623), // same height, 3 km apart
    ];
    const si = buildSectionSearch(
      {
        v: 1,
        generatedAt: 'T',
        names: ['Sasso Rosso', 'Witi P. 2623'],
        s: [
          [1, 0, 46.33291, 8.74355, 2329, 2005, 330],
          [2, 0, 46.37, 9.96, 3400, 3000, 400], // near the other peak
          [3, 0, 46.34, 8.75, 2300, 2000, 300],
          [4, 1, 46.77189, 9.84935, 2538, 2300, 238],
          [5, 0, 46.0, 9.3, 2500, 2000, 500], // > 8.5 km from every Sasso Rosso
        ],
      },
      tours,
    );
    const [sasso] = searchSections(si, 'sasso rosso');
    // the group's summit: the peak most of its sections lie near
    expect(sasso.summit).toEqual({ lat: 46.32753, lon: 8.75097 });
    // sn-2 lies 0.2 km from the other Sasso Rosso: measured from that one, not "out of reach" of the first
    expect(sasso.members.map((m) => m.id)).toEqual(['sn-2', 'sn-1', 'sn-3', 'sn-5']);
    expect(sasso.members[0].distKm).toBeCloseTo(distanceKm(46.36933, 9.95781, 46.37, 9.96), 6);
    expect(sasso.members[0].dir).toBe('NE');
    expect(sasso.members[1].distKm).toBeCloseTo(distanceKm(46.32753, 8.75097, 46.33291, 8.74355), 6);
    expect(sasso.members[3].distKm).toBeUndefined();
    expect(sasso.members[3].dir).toBeUndefined();
    const [witi] = searchSections(si, 'witi');
    expect(witi.summit).toEqual({ lat: 46.77214, lon: 9.8486 });
    expect(witi.members[0].distKm).toBeLessThan(0.1);
  });

  it('measures from the SAC summit, not a higher unnamed tour of the same name (C11)', () => {
    // Giglistock: three SAC routes end at 46.70966/8.38657 (2897 m); an unnamed tour of that name ends 1.8 km away,
    // higher (2950 m), and has a "Von …" route text from its start: it must not become "the summit".
    const tours = [
      tour('st-1', 'Gigli', 46.70966, 8.38657, 2897, 'Von Obermad'),
      { ...tour('st-2', 'Gigli', 46.70966, 8.38657, 2897, 'Von Steingletscher'), d: '', t: '3:30 h' }, // SAC: time only
      unnamed('st-3', 'Gigli', 46.6976, 8.40243, 2950, 'Von Steingletscher'),
    ];
    const si = buildSectionSearch(
      {
        v: 1,
        generatedAt: 'T',
        names: ['Gigli'],
        s: [
          [1, 0, 46.70462, 8.39242, 2637, 2064, 660], // 0.7 km SE of the SAC summit
          [2, 0, 46.70966, 8.38657, 2843, 2752, 90], // at the SAC summit
          [3, 0, 46.72781, 8.39694, 1787, 1590, 200], // 2.2 km N
          [5, 0, 46.6976, 8.6, 2100, 1800, 300], // out of reach of both
        ],
      },
      tours,
    );
    const [g] = searchSections(si, 'gigli');
    // as many sections near each: the SAC tour is the group's summit, not the higher unnamed one
    expect(g.summit).toEqual({ lat: 46.70966, lon: 8.38657 });
    expect(g.members.map((m) => m.id)).toEqual(['sn-2', 'sn-1', 'sn-3', 'sn-5']);
    expect(g.members.map(sectionWhere)).toEqual([
      'At the summit',
      '0.7 km SE of the summit',
      '2.2 km N of the summit',
      '',
    ]);
    expect(g.members[0].distKm).toBe(0);
  });

  it('falls back to an unnamed tour of that name only when no SAC tour of it is in reach (C11)', () => {
    const tours = [
      tour('st-1', 'Gigli', 46.70966, 8.38657, 2897, 'Von Obermad'),
      unnamed('st-3', 'Gigli', 46.6976, 8.40243, 2950),
    ];
    const si = buildSectionSearch(
      {
        v: 1,
        generatedAt: 'T',
        names: ['Gigli'],
        s: [
          [1, 0, 46.70462, 8.39242, 2637, 2064, 660], // 0.7 km SE of the SAC summit, 0.8 km from the unnamed tour
          [4, 0, 46.6976, 8.51, 2100, 1800, 300], // 8.2 km from the unnamed tour, 9.6 km from the SAC summit
        ],
      },
      tours,
    );
    const [g] = searchSections(si, 'gigli');
    expect(g.members.map((m) => m.id)).toEqual(['sn-1', 'sn-4']);
    expect(g.members.map(sectionWhere)).toEqual([
      '0.7 km SE of the summit',
      `${distanceKm(46.6976, 8.40243, 46.6976, 8.51).toFixed(1)} km E of the summit`,
    ]);
    expect(g.members[1].distKm).toBeLessThanOrEqual(8.5);
  });

  it('measures each section from the nearest of several SAC tours of that name (C11)', () => {
    // La Berthe: two SAC routes of the same height end 2.8 km apart; a section tops out at the second.
    const tours = [
      tour('st-1', 'Berthe', 46.17017, 6.81128, 1989, 'Du col'),
      tour('st-2', 'Berthe', 46.14776, 6.79451, 1989, 'De Le Grand Paradis'),
    ];
    const si = buildSectionSearch(
      {
        v: 1,
        generatedAt: 'T',
        names: ['Berthe'],
        s: [
          [1, 0, 46.1857, 6.83863, 1661, 1506, 150], // 2.7 km NE of st-1
          [2, 0, 46.14776, 6.79451, 1961, 1703, 260], // at st-2
          [3, 0, 46.15014, 6.80899, 1811, 1485, 320], // 1.1 km E of st-2
        ],
      },
      tours,
    );
    const [g] = searchSections(si, 'berthe');
    expect(g.members.map((m) => m.id)).toEqual(['sn-2', 'sn-3', 'sn-1']);
    expect(g.members.map(sectionWhere)).toEqual([
      'At the summit',
      '1.1 km E of the summit',
      '2.7 km NE of the summit',
    ]);
  });

  it('folds umlauts both ways', () => {
    for (const q of ['Schärhorn', 'scharhorn', 'Schaerhorn', 'SCHÄR']) {
      expect(searchSections(idx, q).map((g) => g.name)).toEqual(['Schärhorn']);
    }
  });

  it('needs 3 characters (normalised) and every word in the summit name', () => {
    expect(searchSections(idx, 'pi')).toEqual([]);
    expect(searchSections(idx, ' é! ')).toEqual([]);
    expect(searchSections(idx, 'piz').map((g) => g.name)).toEqual(['Piz Ela']);
    expect(searchSections(idx, 'piz bernina')).toEqual([]);
    // route text of the tour is not searched for sections
    expect(searchSections(idx, 'siviez')).toEqual([]);
  });

  it('ranks like tours (name start first) and puts the bigger group first on a tie', () => {
    // "rosa" is a word start in "Rosa Blanche Est" (+name start bonus) and only a substring in "La Rosablanche"
    expect(searchSections(idx, 'rosa').map((g) => g.name)).toEqual(['Rosa Blanche Est', 'La Rosablanche']);
    expect(searchSections(idx, 'rosablanche').map((g) => g.name)).toEqual(['La Rosablanche']);
    // equal scores: 4 sections before 1
    const tie = buildSectionSearch(
      {
        v: 1,
        generatedAt: 'T',
        names: ['Gross Horn', 'Klein Horn'],
        s: [
          [1, 0, 46, 8, 2000, 1800, 200],
          [2, 1, 46, 8, 2000, 1800, 200],
          [3, 1, 46, 8, 2000, 1800, 200],
        ],
      },
      [],
    );
    expect(searchSections(tie, 'horn').map((g) => g.name)).toEqual(['Klein Horn', 'Gross Horn']);
  });

  it('returns at most `limit` groups (3 by default)', () => {
    const many = buildSectionSearch(
      {
        v: 1,
        generatedAt: 'T',
        names: ['Horn A', 'Horn B', 'Horn C', 'Horn D', 'Horn E'],
        s: [0, 1, 2, 3, 4].map((k) => [k, k, 46, 8, 2000, 1800, 200]) as SectionSearchFile['s'],
      },
      [],
    );
    expect(searchSections(many, 'horn')).toHaveLength(3);
    expect(searchSections(many, 'horn', 1)).toHaveLength(1);
    expect(searchSections(many, 'horn', 10)).toHaveLength(5);
  });

  it('skips rows with a bad name index or values', () => {
    const bad = buildSectionSearch(
      {
        v: 1,
        generatedAt: 'T',
        names: ['Horn'],
        s: [
          [1, 0, 46, 8, 2000, 1800, 200],
          [2, 7, 46, 8, 2000, 1800, 200],
          [3, 0, NaN, 8, 2000, 1800, 200],
        ],
      },
      [],
    );
    expect(searchSections(bad, 'horn')[0].members.map((m) => m.id)).toEqual(['sn-1']);
  });

  it('tours still search as before', () => {
    const t = buildTourSearch(TOURS);
    expect(searchTours(t, 'rosa').map((e) => e.id)).toEqual(['st-4', 'st-1']);
    expect(searchTours(t, 'schaerhorn').map((e) => e.id)).toEqual(['st-2', 'st-3']);
    expect(searchTours(t, 'siviez').map((e) => e.id)).toEqual(['st-1']);
  });
});

describe('compass8 and sectionsView', () => {
  it('names the 8 directions', () => {
    const c = [46, 8] as const;
    expect(compass8(c[0], c[1], 46.01, 8)).toBe('N');
    expect(compass8(c[0], c[1], 46.01, 8.0144)).toBe('NE');
    expect(compass8(c[0], c[1], 46, 8.01)).toBe('E');
    expect(compass8(c[0], c[1], 45.99, 8.0144)).toBe('SE');
    expect(compass8(c[0], c[1], 45.99, 8)).toBe('S');
    expect(compass8(c[0], c[1], 45.99, 7.9856)).toBe('SW');
    expect(compass8(c[0], c[1], 46, 7.99)).toBe('W');
    expect(compass8(c[0], c[1], 46.01, 7.9856)).toBe('NW');
  });

  it('frames the tops between zoom 10 and 13', () => {
    const [g] = searchSections(idx, 'la rosablanche');
    const v = sectionsView(g.members, 375, 500)!;
    expect(v.lat).toBeGreaterThan(46.05);
    expect(v.lat).toBeLessThan(46.07);
    expect(v.lon).toBeGreaterThan(7.355);
    expect(v.lon).toBeLessThan(7.39);
    expect(v.zoom).toBeGreaterThanOrEqual(10);
    expect(v.zoom).toBeLessThanOrEqual(13);
    // the box fits: ~3.2 km wide at 375 px needs zoom ≤ ~12.2
    expect(v.zoom).toBeLessThan(12.3);
    // one top: close in, capped at 13
    expect(sectionsView([{ lat: 46, lon: 8 }], 1200, 900)!.zoom).toBe(13);
    // far apart: never below 10, where the lines are still drawn
    expect(sectionsView([{ lat: 46, lon: 6 }, { lat: 47, lon: 10 }], 375, 500)!.zoom).toBe(10);
    expect(sectionsView([], 375, 500)).toBeNull();
  });
});

describe('search rows (SearchPanel)', () => {
  const big = buildSectionSearch(
    {
      v: 1,
      generatedAt: 'T',
      names: ['Big Horn', 'Mid Horn', 'One Horn'],
      s: [
        ...Array.from({ length: 12 }, (_, i) => [100 + i, 0, 46 + i / 1000, 8, 2000 + i * 10, 1800, 200]),
        ...Array.from({ length: 9 }, (_, i) => [200 + i, 1, 46.5 + i / 1000, 8, 2500, 2300, 200]),
        [300, 2, 46.9, 8, 2700, 2500, 200],
      ] as SectionSearchFile['s'],
    },
    [tour('st-9', 'Big Horn', 46, 8, 2200)],
  );
  const groups = searchSections(big, 'horn');
  const place = { label: 'Hornberg', lat: 46, lon: 8, kind: 'place' };
  const kinds = (items: ReturnType<typeof searchItems>) =>
    items.map((it) => (it.kind === 'section' ? (it.nested ? 'member' : 'section') : it.kind));

  it('lists tours, then section groups (closed), then places; a group of one as its section', () => {
    const t = tour('st-1', 'Hornli', 46, 8, 2000);
    expect(groups.map((g) => g.name)).toEqual(['Big Horn', 'Mid Horn', 'One Horn']);
    expect(kinds(searchItems([t], groups, [place], new Set(), new Set()))).toEqual([
      'tour',
      'group',
      'group',
      'section',
      'place',
    ]);
  });

  it('opens a group with its first 8 sections, "Show all N" and "Show all on map"', () => {
    const open = searchItems([], groups, [], new Set(['Big Horn']), new Set());
    expect(kinds(open)).toEqual(['group', ...Array(8).fill('member'), 'more', 'sectionsMap', 'group', 'section']);
    expect(open[0]).toMatchObject({ kind: 'group', open: true });
    const all = searchItems([], groups, [], new Set(['Big Horn']), new Set(['Big Horn']));
    expect(kinds(all).filter((k) => k === 'member')).toHaveLength(12);
    expect(kinds(all)).not.toContain('more');
    // 9 sections: all shown, no "Show all 9" for a single row
    const mid = searchItems([], groups, [], new Set(['Mid Horn']), new Set());
    expect(kinds(mid)).toEqual(['group', 'group', ...Array(9).fill('member'), 'sectionsMap', 'section']);
  });

  it('words the rows', () => {
    const [g] = groups;
    expect(groupLine(g)).toBe('12 sections · 2000–2110 m');
    expect(sectionLine(g.members[0])).toBe('Top 2000 m · 200 m up');
    expect(sectionWhere(g.members[0])).toBe('At the summit');
    expect(sectionWhere({ ...g.members[0], distKm: 0.43, dir: 'SW' })).toBe('0.4 km SW of the summit');
    expect(sectionWhere({ ...g.members[0], distKm: undefined, dir: undefined })).toBe('');
    expect(groupLine({ ...g, elMin: 2500, elMax: 2500 })).toBe('12 sections · 2500 m');
  });
});

describe('a matching place comes first (B10)', () => {
  const davos = { label: 'Davos (GR)', lat: 46.8, lon: 9.83, kind: 'place' };
  const glaris = { label: 'Davos Glaris (GR)', lat: 46.74, lon: 9.78, kind: 'place' };
  const kinds = (items: SearchItem[]) => items.map((it) => (it.kind === 'place' ? `place:${it.place.label}` : it.kind));
  const near = tour('st-1', 'Jakobshorn', 46.77, 9.85, 2590, 'Von Davos');

  it('“davos” with no tour named Davos…: the place first, the rest unchanged', () => {
    const items = searchItems([near], [], [davos, glaris], new Set(), new Set(), 'davos');
    expect(kinds(items)).toEqual(['place:Davos (GR)', 'tour', 'place:Davos Glaris (GR)']);
    // accents, case and spaces don't matter
    expect(kinds(searchItems([near], [], [{ ...davos, label: 'Dávos' }], new Set(), new Set(), '  DAVOS ')))
      .toEqual(['place:Dávos', 'tour']);
  });

  it('a tour named “Davoser…” keeps the order', () => {
    const davoser = tour('st-2', 'Davoser Schwarzhorn', 46.7, 9.9, 3000);
    const items = searchItems([davoser, near], [], [davos], new Set(), new Set(), 'davos');
    expect(kinds(items)).toEqual(['tour', 'tour', 'place:Davos (GR)']);
  });

  it('a one-letter query, a place that doesn’t start with it, or no query: unchanged', () => {
    expect(kinds(searchItems([near], [], [davos], new Set(), new Set(), 'd'))).toEqual(['tour', 'place:Davos (GR)']);
    expect(kinds(searchItems([near], [], [glaris], new Set(), new Set(), 'glaris'))).toEqual([
      'tour',
      'place:Davos Glaris (GR)',
    ]);
    expect(kinds(searchItems([near], [], [davos], new Set(), new Set()))).toEqual(['tour', 'place:Davos (GR)']);
    expect(kinds(searchItems([], [], [], new Set(), new Set(), 'davos'))).toEqual([]);
  });
});

describe('search keys after a click (C12)', () => {
  const g = buildSectionSearch(
    {
      v: 1,
      generatedAt: 'T',
      names: ['Big Horn'],
      s: Array.from({ length: 12 }, (_, i) => [100 + i, 0, 46 + i / 1000, 8, 2000, 1800, 200]) as SectionSearchFile['s'],
    },
    [],
  ).docs[0].group;
  const t = tour('st-1', 'Hornli', 46, 8, 2000);
  const rows: Record<SearchItem['kind'], SearchItem> = {
    tour: { kind: 'tour', tour: t },
    group: { kind: 'group', group: g, open: false },
    section: { kind: 'section', group: g, member: g.members[0], nested: true },
    more: { kind: 'more', group: g },
    sectionsMap: { kind: 'sectionsMap', group: g },
    place: { kind: 'place', place: { label: 'Hornberg', lat: 46, lon: 8, kind: 'place' } },
  };

  it('only a group header and "Show all N" keep search open', () => {
    const open = Object.values(rows).filter(keepsSearchOpen).map((it) => it.kind);
    expect(open).toEqual(['group', 'more']);
  });

  it('a click on those rows never takes the focus from the field', () => {
    for (const it of Object.values(rows)) {
      const seen: string[] = [];
      const props: {
        onMouseDown?: (e: { preventDefault: () => void }) => void;
        onPointerDown?: (e: { pointerType: string }) => void;
      } = rowFocusProps(it, (p) => seen.push(p));
      let prevented = 0;
      props.onMouseDown?.({ preventDefault: () => prevented++ });
      props.onPointerDown?.({ pointerType: 'mouse' });
      if (keepsSearchOpen(it)) {
        expect(prevented, it.kind).toBe(1);
        expect(seen, it.kind).toEqual(['mouse']);
      } else {
        // rows that close search keep the browser default
        expect(props, it.kind).toEqual({});
      }
    }
  });

  it('puts the focus back in the field after a mouse click or Enter, not after a tap', () => {
    for (const p of ['mouse', 'pen', '']) {
      expect(refocusAfterPick(rows.group, p)).toBe(true);
      expect(refocusAfterPick(rows.more, p)).toBe(true);
    }
    expect(refocusAfterPick(rows.group, 'touch')).toBe(false);
    expect(refocusAfterPick(rows.more, 'touch')).toBe(false);
    // the others close search
    for (const k of ['tour', 'section', 'sectionsMap', 'place'] as const) expect(refocusAfterPick(rows[k], 'mouse')).toBe(false);
  });

  it('Escape and the arrows work from anywhere in the panel; Enter picks only from the field', () => {
    for (const fromField of [true, false]) {
      expect(searchKeyAction('Escape', fromField)).toBe('close');
      expect(searchKeyAction('ArrowDown', fromField)).toBe('down');
      expect(searchKeyAction('ArrowUp', fromField)).toBe('up');
    }
    expect(searchKeyAction('Enter', true)).toBe('pick');
    // a focused row or the close button handles its own Enter
    expect(searchKeyAction('Enter', false)).toBeNull();
    expect(searchKeyAction('a', true)).toBeNull();
    expect(searchKeyAction('Tab', false)).toBeNull();
  });
});

describe('committed sections-search.json', () => {
  it('holds every "Route near" section of tour-lines.json and no "Ski route section"', () => {
    if (!existsSync('public/data/sections-search.json') || !existsSync('public/data/tour-lines.json')) return;
    const file = JSON.parse(readFileSync('public/data/sections-search.json', 'utf8')) as SectionSearchFile;
    const lines = JSON.parse(readFileSync('public/data/tour-lines.json', 'utf8')) as TourLinesFile;
    const index = JSON.parse(readFileSync('public/data/tours-index.json', 'utf8')) as TourIndexFile;
    expect(file.generatedAt).toBe(lines.generatedAt);
    const named = lines.sections.filter((s) => s.n.startsWith('Route near '));
    expect(file.s.map((r) => `sn-${r[0]}`)).toEqual(named.map((s) => s.id));
    expect(file.names).not.toContain('Ski route section');
    const si = buildSectionSearch(file, index.tours);
    const ids = si.docs.flatMap((d) => d.group.members.map((m) => m.id));
    expect(new Set(ids).size).toBe(named.length);
    // every group finds its summit in the index
    expect(si.docs.filter((d) => !d.group.summit).map((d) => d.group.name)).toEqual([]);
    const rosa = searchSections(si, 'rosablanche');
    expect(rosa[0].name).toBe('La Rosablanche');
    expect(searchSections(si, 'ski route section')).toEqual([]);
  });

  it('measures every section from the SAC summit of its name nearest to it (C11)', () => {
    if (!existsSync('public/data/sections-search.json') || !existsSync('public/data/tours-index.json')) return;
    const file = JSON.parse(readFileSync('public/data/sections-search.json', 'utf8')) as SectionSearchFile;
    const index = JSON.parse(readFileSync('public/data/tours-index.json', 'utf8')) as TourIndexFile;
    const si = buildSectionSearch(file, index.tours);
    const group = (name: string) => si.docs.find((d) => d.group.name === name)!.group;
    const where = (name: string) => group(name).members.map((m) => [m.id, sectionWhere(m)]);
    // Giglistock: an unnamed, higher tour of that name (st-9475) used to be "the summit"
    if (group('Giglistock').members.some((m) => m.id === 'sn-4890'))
      expect(where('Giglistock')).toEqual([
        ['sn-4890', 'At the summit'],
        ['sn-3563', '0.7 km SE of the summit'],
        ['sn-10268', '2.2 km N of the summit'],
      ]);
    // two SAC tours of one name: each section from the nearer one
    if (group('La Berthe').members.some((m) => m.id === 'sn-8679'))
      expect(where('La Berthe')[0]).toEqual(['sn-8679', 'At the summit']);
    if (group('Hüreli (Davos)').members.some((m) => m.id === 'sn-4344'))
      expect(where('Hüreli (Davos)')[0]).toEqual(['sn-4344', 'At the summit']);

    // every section: the distance to the nearest SAC tour (grade or time) of its name within reach, else to the
    // nearest tour of that name within reach, else none; nearest first, unknown last
    const byName = new Map<string, TourIndexEntry[]>();
    for (const t of index.tours) byName.set(t.n, [...(byName.get(t.n) ?? []), t]);
    let measured = 0;
    for (const { group: g } of si.docs) {
      const cands = byName.get(g.name) ?? [];
      for (const m of g.members) {
        const within = cands
          .map((t) => ({ t, d: distanceKm(t.lat, t.lon, m.lat, m.lon) }))
          .filter((c) => c.d <= 8.5)
          .sort((a, b) => a.d - b.d);
        const ref = within.find((c) => c.t.d || c.t.t) ?? within[0];
        if (!ref) {
          expect(m.distKm, m.id).toBeUndefined();
          continue;
        }
        measured++;
        expect(m.distKm, m.id).toBeCloseTo(ref.d, 9);
        expect(m.dir, m.id).toBe(compass8(ref.t.lat, ref.t.lon, m.lat, m.lon));
      }
      const ds = g.members.map((m) => m.distKm ?? Infinity);
      expect(ds, g.name).toEqual([...ds].sort((a, b) => a - b));
    }
    expect(measured).toBeGreaterThan(0);
  });
});
