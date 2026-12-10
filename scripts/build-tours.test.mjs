import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LIMITED_OUT_ERROR,
  OpenedSlope,
  chainNetwork,
  chainParts,
  checkSteepAspect,
  nearEnd,
  orientTrack,
  placeQueries,
  regionOrder,
  prefixBreak,
  regionRanges,
  sectionName,
  sectionSearchProblems,
  smoothAspect,
  startLabel,
  startLabelFrom,
  startPlacesFrom,
  steepAspectFromDem,
  summitElevation,
  targetPlausible,
  withSpur,
} from './build-tours.mjs';
import { sectionSearchFile } from './lines.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const line = (from, to, n) => Array.from({ length: n + 1 }, (_, i) => from + ((to - from) * i) / n);
const ramp = (...knots) => {
  // piecewise linear profile: ramp([2908, 0], [2331, 40]) → elevations for samples 0..40
  const out = [];
  for (let k = 1; k < knots.length; k++) {
    const [a, i0] = knots[k - 1];
    const [b, i1] = knots[k];
    out.push(...line(a, b, i1 - i0).slice(k === 1 ? 0 : 1));
  }
  return out;
};

describe('--limit / --only safety', () => {
  it('refuses a limited run without --out', () => {
    expect(LIMITED_OUT_ERROR(40, undefined, path.join(ROOT, 'public', 'data'))).toMatch(/require --out/);
  });
  it('refuses a limited run into the real outputs', () => {
    expect(LIMITED_OUT_ERROR(40, 'public/data', path.join(ROOT, 'public', 'data'))).toMatch(/outside public\/data/);
    expect(LIMITED_OUT_ERROR(3, 'src/data', path.join(ROOT, 'src', 'data'))).toMatch(/outside public\/data/);
  });
  it('allows a limited run into a scratch dir and a full run anywhere', () => {
    expect(LIMITED_OUT_ERROR(40, '/tmp/x', '/tmp/x')).toBe('');
    expect(LIMITED_OUT_ERROR(0, undefined, path.join(ROOT, 'public', 'data'))).toBe('');
  });
  it('refuses another spelling of the real outputs (symlink; on macOS also Public/Data)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'build-tours-'));
    const link = path.join(tmp, 'data-link');
    try {
      fs.symlinkSync(path.join(ROOT, 'public', 'data'), link);
      expect(LIMITED_OUT_ERROR(3, link, link)).toMatch(/outside public\/data/);
      expect(LIMITED_OUT_ERROR(3, link, path.join(link, 'tours'))).toMatch(/outside public\/data/);
    } finally {
      fs.unlinkSync(link);
      fs.rmdirSync(tmp);
    }
    const upper = path.join(ROOT, 'PUBLIC', 'Data');
    if (fs.existsSync(upper)) expect(LIMITED_OUT_ERROR(3, upper, upper)).toMatch(/outside public\/data/);
  });
  it('refuses a --limit that is not a whole number > 0 (it would run a full build)', () => {
    expect(LIMITED_OUT_ERROR(Number('4O'), undefined, path.join(ROOT, 'public', 'data'), '4O')).toMatch(/whole number/);
    expect(LIMITED_OUT_ERROR(0, undefined, path.join(ROOT, 'public', 'data'), '0')).toMatch(/whole number/);
  });
});

describe('chainParts / withSpur (Y-shaped routes)', () => {
  // valley V → junction J (ascent), J → D (long descent variant), J → S (short summit spur)
  const V = [0, 0];
  const J = [0, 2000];
  const D = [2000, 4000];
  const S = [500, 2500];
  const parts = [
    [V, [0, 1000], J],
    [J, [1000, 3000], D],
    [J, S],
  ];

  it('keeps the summit spur as a branch instead of dropping it', () => {
    const ch = chainParts(parts);
    const ends = [ch.pts[0], ch.pts[ch.pts.length - 1]].map(String).sort();
    expect(ends).toEqual([V, D].map(String).sort());
    expect(ch.branches).toHaveLength(1);
    expect(ch.branches[0][0]).toEqual(J);
    expect(ch.branches[0][ch.branches[0].length - 1]).toEqual(S);
  });

  it('walks a spur off the inside of the track out and back, keeping every track sample', () => {
    const samples = line(0, 3000, 100).map((y) => [0, y]);
    const out = withSpur(samples, [[0, 1500], [600, 1500]], 30);
    expect(out.filter((p) => p[0] === 600 && p[1] === 1500)).toHaveLength(1);
    const onTrack = out.filter((p) => p[0] === 0);
    expect(onTrack.slice(0, 51)).toEqual(samples.slice(0, 51));
    expect(out.length).toBe(samples.length + 2 * 20);
    // the track resumes after the spur where it left off
    const back = out.findIndex((p, i) => i > 60 && p[0] === 0 && p[1] > 1500);
    expect(out[back]).toEqual(samples[51]);
  });

  it('extends the track when the spur leaves from an end', () => {
    const samples = line(0, 3000, 100).map((y) => [0, y]);
    const out = withSpur(samples, [[0, 3000], [300, 3000]], 30);
    expect(out.slice(0, samples.length)).toEqual(samples);
    expect(out[out.length - 1]).toEqual([300, 3000]);
  });
});

describe('chainNetwork (network sections)', () => {
  const f = (fid, ...pts) => ({ fid, pts });
  const gaps = (pts) => pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]));
  const len = (pts) => gaps(pts).reduce((a, b) => a + b, 0);

  it('splits a Y junction into three sections, one per arm', () => {
    const { chains } = chainNetwork([
      f(1, [0, 0], [0, 500], [0, 1000]), // valley → junction J = [0, 1000]
      f(2, [0, 1000], [400, 1400]), // J → summit A
      f(3, [10, 1008], [-400, 1500]), // starts 13 m from J → summit B
    ]);
    expect(chains).toHaveLength(3);
    expect(chains.map((c) => c.fids).sort()).toEqual([[1], [2], [3]]);
    expect(chains.every((c) => !c.closed)).toBe(true);
  });

  it('chains a line split in 3 parts with mixed directions into one continuous section', () => {
    const { chains } = chainNetwork([
      f(7, [0, 0], [100, 0]),
      f(5, [300, 0], [200, 0], [100, 0]), // reversed against the others
      f(9, [310, 5], [400, 0], [500, 0]), // starts 11 m from the end of fid 5: snapped, joined
    ]);
    expect(chains).toHaveLength(1);
    const [c] = chains;
    expect(c.closed).toBe(false);
    expect([...c.fids].sort()).toEqual([5, 7, 9]);
    expect(c.fids[1]).toBe(5); // the middle part stays in the middle
    // continuous, monotonic along x, ends at the free ends, nothing bridged wider than the snap distance
    expect(Math.max(...gaps(c.pts))).toBeLessThanOrEqual(100);
    const xs = c.pts.map((p) => p[0]);
    const asc = xs[0] < xs[xs.length - 1] ? xs : [...xs].reverse();
    expect(asc).toEqual([...asc].sort((a, b) => a - b));
    expect([xs[0], xs[xs.length - 1]].sort((a, b) => a - b)).toEqual([0, 500]);
    expect(c.pts.filter((p) => p[0] === 100 && p[1] === 0)).toHaveLength(1); // shared end kept once
    expect(len(c.pts)).toBeCloseTo(100 + 200 + Math.hypot(10, 5) + Math.hypot(90, 5) + 100, 6); // + the 11 m join
  });

  it('closes a loop of three parts, and a single-line loop', () => {
    const { chains } = chainNetwork([
      f(1, [0, 0], [100, 0]),
      f(2, [100, 0], [50, 80]),
      f(3, [0, 0], [50, 80]), // runs against the loop direction
      f(4, [1000, 0], [1200, 0], [1200, 200], [1010, 10]), // ends 14 m apart: one closed line
    ]);
    expect(chains).toHaveLength(2);
    const tri = chains.find((c) => c.fids.length === 3);
    expect(tri.closed).toBe(true);
    expect(tri.pts[0]).toEqual(tri.pts[tri.pts.length - 1]);
    expect(len(tri.pts)).toBeCloseTo(100 + 2 * Math.hypot(50, 80), 6);
    const one = chains.find((c) => c.fids[0] === 4);
    expect(one.closed).toBe(true);
    expect(one.fids).toEqual([4]);
  });

  it('never bridges a gap wider than the snap distance', () => {
    const r = chainNetwork(
      [
        f(1, [0, 0], [100, 0]),
        f(2, [126, 0], [300, 0]), // 26 m gap: two sections
        f(3, [324, 0], [500, 0]), // 24 m gap to fid 2: joined
      ],
      25,
    );
    expect(r.chains.map((c) => [...c.fids].sort()).sort()).toEqual([[1], [2, 3]]);
    // single linkage: two ends 40 m apart are not joined through a third end between them either
    const y = chainNetwork([f(1, [0, 0], [100, 0]), f(2, [120, 0], [300, 0]), f(3, [140, 0], [140, 300])], 25);
    expect(y.chains).toHaveLength(3);
  });

  it('leaves out bits shorter than the snap distance instead of letting them split a line', () => {
    const r = chainNetwork([f(1, [0, 0], [100, 0]), f(2, [100, 0], [108, 0]), f(3, [110, 0], [300, 0])], 25);
    expect(r.tiny).toEqual([2]);
    expect(r.chains.map((c) => [...c.fids].sort())).toEqual([[1, 3]]);
  });
});

describe('section names (no lookups)', () => {
  const summits = [
    { lat: 46.95, lon: 8.7, n: 'Chaiserstock' },
    { lat: 46.93, lon: 8.66, n: 'Lidernenhütte SAC' },
  ];
  it('names a section after the nearest SAC summit within 8 km', () => {
    expect(sectionName(46.931, 8.661, summits)).toBe('Route near Lidernenhütte SAC');
    expect(sectionName(46.949, 8.699, summits)).toBe('Route near Chaiserstock');
  });
  it('falls back to a plain label when no summit is that close', () => {
    expect(sectionName(46.5, 8.0, summits)).toBe('Ski route section');
    expect(sectionName(46.93, 8.66, [{ lat: 46.93, lon: 8.66, n: '' }])).toBe('Ski route section');
  });
});

describe('start labels', () => {
  it.each([
    ['Vom Wägitalersee mit Abfahrt über Tannstofel', ['Wägitalersee']],
    ['Von der Kesch-Hütte SAC mit Abfahrt zur Chamanna da Grialetsch CAS', ['Kesch-Hütte SAC']],
    ['Von Campo Blenio oder von der Capanna Bovarina', ['Campo Blenio', 'Capanna Bovarina']],
    ['Von der Britanniahütte SAC oder Längflue (Saas-Fee)', ['Britanniahütte SAC', 'Längflue (Saas-Fee)']],
    ['Von der Finsteraarhorn- oder der Oberaarjochhütte SAC mit Abfahrt via', ['Finsteraarhornhütte SAC', 'Oberaarjochhütte SAC']],
    ['Von Ghirone durchs Val Camadra', ['Ghirone']],
    ['Vom Gotthardpass (via Fortünéi und Bassa della Prosa)', ['Gotthardpass']],
    ['Traversierung W-E vom Bummeregrat nach Unter dem Birg', ['Bummeregrat']],
    ['Überschreitung von der Lidernenhütte nach Muotathal', ['Lidernenhütte']],
    ['Von Fronalp (Mollis, Skiliftende)', ['Fronalp (Mollis, Skiliftende)']],
    ['Von der Konkordiahütte auf den Grünegghorn-Skigipfel', ['Konkordiahütte']],
    ['Abfahrt vom Piz d’Arbeola nach Pian San Giacomo', []],
    ['Keine Routeninfo verfügbar', []],
  ])('%s', (route, places) => {
    expect(startPlacesFrom(route)).toEqual(places);
  });

  it('gives a single label only when the text names one place', () => {
    expect(startLabelFrom('Vom Wägitalersee mit Abfahrt über Tannstofel')).toBe('Wägitalersee');
    expect(startLabelFrom('Von Maloja oder Sils / Segl durch die Nordwandrinne')).toBe('');
  });

  it('geocodes a lift in brackets first', () => {
    expect(placeQueries('Punt Muragl (Bergstation Muottas Muragl)')).toEqual(['Muottas Muragl', 'Punt Muragl']);
    expect(placeQueries('Morgenholz (Berstation Luftseilbahn)')).toEqual(['Morgenholz']);
  });

  it('locates a place only near one end and clearly away from the other', () => {
    const ends = [
      [46.0, 7.0],
      [46.1, 7.0],
    ];
    expect(nearEnd([{ lat: 46.001, lon: 7.0 }], ends)).toBe(0);
    expect(nearEnd([{ lat: 46.099, lon: 7.0 }], ends)).toBe(1);
    expect(nearEnd([{ lat: 46.05, lon: 7.0 }], ends)).toBe(null);
    expect(nearEnd([], ends)).toBe(null);
  });

  it('labels the start with the place found there, never with one found at the far end', () => {
    const places = [
      { name: 'Maloja', end: 1 },
      { name: 'Sils / Segl', end: 0 },
    ];
    expect(startLabel(places, false)).toBe('Sils / Segl');
    expect(startLabel(places, true)).toBe('Maloja');
    expect(startLabel([{ name: 'A', end: null }, { name: 'B', end: null }], false)).toBe('A or B');
    expect(startLabel([{ name: 'A', end: 1 }], false)).toBe('Start');
  });
});

describe('orientation and summit', () => {
  it('ends a hut approach from a lift station at the hut below it', () => {
    const el = line(2880, 2480, 49);
    expect(orientTrack({ el, target: 2480, asc: 150 })).toMatchObject({ reverse: false, si: 49, why: 'target: end' });
    expect(orientTrack({ el: el.slice().reverse(), target: 2480, asc: 150 })).toMatchObject({ reverse: true, si: 49 });
  });

  it('finds an inner pass on a traverse (Lötschenlücke from Jungfraujoch)', () => {
    const el = ramp([3478, 0], [2737, 20], [3157, 40], [1568, 80]);
    const o = orientTrack({ el, target: 3153, asc: 430 });
    expect(o.si).toBe(40);
    expect(o.reverse).toBe(false);
  });

  it('ignores a DEM bump next to the start place and takes the summit the track crosses (Blauberg)', () => {
    const el = ramp([2908, 0], [2910, 1], [2331, 20], [2583, 30], [1478, 80]);
    const o = orientTrack({ el, target: 2729, asc: 430, startEnd: 0 });
    expect(o).toMatchObject({ reverse: false, si: 30 });
  });

  it('does not trust a target altitude at the bottom of a round trip (Pfaffe)', () => {
    const el = ramp([716, 0], [699, 3], [1907, 60]);
    expect(targetPlausible(el, 696, 1240, 1240)).toBe(false);
    const o = orientTrack({ el, target: 696, asc: 1240, desc: 1240 });
    expect(o).toMatchObject({ reverse: false, si: 60, targetOk: false });
    expect(summitElevation(696, o.targetOk, el[o.si])).toEqual({ el: 1907, replaced: true });
  });

  it('starts a summit between two ends on the side that fits the SAC ascent', () => {
    // 2119 → 1563 → summit 1904 → 1078 with 400 m ascent: start at the high end (≈ 340 m climb, not ≈ 830 m)
    const el = ramp([2119, 0], [1563, 20], [1904, 40], [1078, 70]);
    const o = orientTrack({ el, target: 1964, asc: 400, desc: 1170 });
    expect(o).toMatchObject({ reverse: false, si: 40 });
    expect(orientTrack({ el: el.slice().reverse(), target: 1964, asc: 400, desc: 1170 })).toMatchObject({ reverse: true, si: 40 });
  });

  it('keeps a plausible target and a target above a short track', () => {
    expect(summitElevation(2500, true, 2480)).toEqual({ el: 2500, replaced: false });
    expect(summitElevation(2900, true, 2400)).toEqual({ el: 2900, replaced: false });
    expect(summitElevation(2000, true, 2400)).toEqual({ el: 2400, replaced: true });
    expect(summitElevation(0, true, 2401.4)).toEqual({ el: 2401, replaced: false });
  });
});

describe('regions list order (regionOrder)', () => {
  it('keeps the previous list exactly as it was and appends new regions, sorted among themselves', () => {
    const prev = ['CH-1111', 'CH-4222', 'CH-2333']; // whatever order the previous build had
    expect(regionOrder(prev, ['CH-9000', 'CH-2333', 'CH-1500', 'CH-1111', 'CH-9000'])).toEqual(['CH-1111', 'CH-4222', 'CH-2333', 'CH-1500', 'CH-9000']);
  });

  it('never drops a region that no tour or section uses any more, nor moves any index', () => {
    const prev = ['CH-1111', 'CH-2222', 'CH-3333'];
    const next = regionOrder(prev, ['CH-3333', 'CH-0001']); // CH-1111 and CH-2222 unused now; CH-0001 sorts first
    expect(next).toEqual(['CH-1111', 'CH-2222', 'CH-3333', 'CH-0001']);
    prev.forEach((id, i) => expect(next.indexOf(id)).toBe(i));
    expect(regionOrder(prev, [])).toEqual(prev);
  });

  it('sorts a first build (no previous list) and refuses a previous list with duplicates', () => {
    expect(regionOrder([], ['CH-3', 'CH-1', 'CH-2', 'CH-1'])).toEqual(['CH-1', 'CH-2', 'CH-3']);
    expect(() => regionOrder(['CH-1', 'CH-1'], ['CH-2'])).toThrow(/duplicate/);
  });

  it('finds where a list leaves the committed one (a failed build left a moved index on disk)', () => {
    const committed = ['CH-1111', 'CH-1112', 'CH-2000'];
    expect(prefixBreak(committed, [...committed, 'CH-9000'])).toBe(-1);
    expect(prefixBreak(committed, ['CH-1112', 'CH-1111', 'CH-2000'])).toBe(0);
    expect(prefixBreak(committed, ['CH-1111', 'CH-1112'])).toBe(2);
    expect(prefixBreak([], ['CH-1'])).toBe(-1);
  });
});

describe('opened slope tiles and later downloads', () => {
  // raw class tiles by "x/y": tile 0/0 has a 4 px wide class-2 stripe on its east edge (columns 252–255); its east
  // neighbour 1/0 is flat (no steep pixels), but is only downloaded later
  const stripe = new Uint8Array(65536);
  for (let y = 0; y < 256; y++) for (let x = 252; x < 256; x++) stripe[(y << 8) | x] = 2;
  const fakeRaw = (onDiskKeys) => {
    const data = new Map([['0/0', stripe], ['1/0', null]]);
    const disk = new Set(onDiskKeys);
    return {
      onDisk: (x, y) => disk.has(`${x}/${y}`),
      get: (x, y) => {
        if (!disk.has(`${x}/${y}`)) throw new Error(`tile ${x}/${y} not downloaded`);
        return data.get(`${x}/${y}`) ?? null;
      },
      download: async (keys) => {
        for (const k of keys) disk.add(k);
      },
    };
  };
  const at = (tile, x, y) => (tile ? tile[(y << 8) | x] : 0);

  it('recomputes a cached tile once its missing neighbour is downloaded', async () => {
    const opened = new OpenedSlope(fakeRaw(['0/0']), 2, 10);
    // neighbour missing: the edge is clamped, so the stripe looks ≥ 5 px wide and survives the 5×5 opening
    expect(at(opened.get(0, 0), 254, 128)).toBe(2);
    await opened.download(new Set(['1/0']), 'test');
    // with the flat neighbour the stripe is only 4 px wide: the opening removes it (as a fresh computation does)
    expect(at(opened.get(0, 0), 254, 128)).toBe(0);
    const fresh = new OpenedSlope(fakeRaw(['0/0', '1/0']), 2, 10);
    expect(opened.get(0, 0)).toEqual(fresh.get(0, 0));
  });

  it('keeps cached tiles when nothing new arrives', async () => {
    const opened = new OpenedSlope(fakeRaw(['0/0']), 2, 10);
    const before = opened.get(0, 0);
    await opened.download(new Set(['0/0']), 'test'); // already on disk
    expect(opened.get(0, 0)).toBe(before);
  });
});

describe('region ranges (rr)', () => {
  it('lists every region the track crosses with its 100 m bands, sorted by region', () => {
    expect(regionRanges([-1, 3, 3, 1, 1, 3], [900, 1450, 1520, 2010, 2099, 1610])).toEqual([1, 20, 20, 3, 14, 16]);
    expect(regionRanges([-1, -1], [900, 950])).toEqual([]);
  });
});

describe('aspect of steep samples', () => {
  const field = (fn) => (dx, dy) => fn(dx, dy);

  it('takes the aspect of the steep ground beside a sample the coarse DEM calls flat', () => {
    // flat at the sample, a 30° east face half a pixel away
    expect(steepAspectFromDem(field((dx) => (dx >= 0.5 ? { slope: 30, brg: 90 } : { slope: 3, brg: 0 })))).toBe(2);
  });

  it('stays ambiguous (-1 = any aspect) between opposed faces and on flat ground', () => {
    const ridge = field((dx) => (dx < 0 ? { slope: 30, brg: 270 } : dx > 0 ? { slope: 30, brg: 90 } : { slope: 2, brg: 0 }));
    expect(steepAspectFromDem(ridge)).toBe(-1);
    expect(steepAspectFromDem(field(() => ({ slope: 4, brg: 180 })))).toBe(-1);
  });

  it('keeps that aspect only where the track itself agrees (no crest, gully or sharp bend)', () => {
    expect(checkSteepAspect(2, 1, 3)).toBe(2); // NE → E → SE: the nose of a spur facing E
    expect(checkSteepAspect(2, 2, -1)).toBe(2); // summit at the track end, same face as the last metres
    expect(checkSteepAspect(5, -1, -1)).toBe(5); // nothing to compare with
    expect(checkSteepAspect(7, 5, 1)).toBe(-1); // SW → NE across a crest (Tête de Ferret st-90)
    expect(checkSteepAspect(4, 7, 3)).toBe(-1); // NW → SE
    expect(checkSteepAspect(4, 6, 4)).toBe(-1); // W → S bend: the steep ground may face either way
    expect(checkSteepAspect(4, 1, -1)).toBe(-1); // S face beside a track that arrives on a NE slope (st-1654)
    expect(checkSteepAspect(-1, 2, 2)).toBe(-1);
  });

  it('never smooths a steep sample into -1 or an ambiguous steep sample into a neighbour aspect', () => {
    expect(smoothAspect([-1, -1, 3, -1, -1], 1, [false, false, true, false, false])).toEqual([-1, -1, 3, -1, -1]);
    expect(smoothAspect([2, 2, -1, 2, 2], 1, [false, false, true, false, false])).toEqual([2, 2, -1, 2, 2]);
    expect(smoothAspect([2, 2, -1, 2, 2], 1)).toEqual([2, 2, 2, 2, 2]);
    expect(smoothAspect([-1, -1, 3, -1, -1], 1)[2]).toBe(-1);
  });
});

describe('sections-search.json', () => {
  const sec = (id, n, lat, lon, el, lo, g) => ({ id, n, r: '', d: '', lat, lon, el, lo, g, x: 1 });
  const sections = [
    sec('sn-12', 'Route near La Rosablanche', 46.06147, 7.36323, 2940, 2812, 130),
    sec('sn-7', 'Ski route section', 46.5, 8.1, 2100, 1900, 200),
    sec('sn-30', 'Route near Piz Ela', 46.6, 9.7, 3100, 2600, 500),
    sec('sn-31', 'Route near La Rosablanche', 46.07, 7.37, 3160, 2500, 660),
  ];
  const write = (data) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sections-search-'));
    const file = path.join(dir, 'sections-search.json');
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data));
    return file;
  };

  it('keeps only the "Route near" sections, as a names table and compact rows in entry order', () => {
    expect(sectionSearchFile(sections, 'T')).toEqual({
      v: 1,
      generatedAt: 'T',
      names: ['La Rosablanche', 'Piz Ela'],
      s: [
        [12, 0, 46.06147, 7.36323, 2940, 2812, 130],
        [30, 1, 46.6, 9.7, 3100, 2600, 500],
        [31, 0, 46.07, 7.37, 3160, 2500, 660],
      ],
    });
    expect(sectionSearchFile([], 'T')).toEqual({ v: 1, generatedAt: 'T', names: [], s: [] });
  });

  it('validates a file from the same run and flags one that differs', () => {
    const good = sectionSearchFile(sections, 'T');
    expect(sectionSearchProblems(write(good), sections, 'T')).toEqual([]);
    expect(sectionSearchProblems(write(good), sections, 'U').join()).toMatch(/generatedAt/);
    expect(sectionSearchProblems(write({ ...good, s: good.s.slice(1) }), sections, 'T').join()).toMatch(/rows do not match/);
    const moved = { ...good, s: good.s.map((r, i) => (i === 0 ? [r[0], r[1], r[2], r[3], r[4] + 1, r[5], r[6]] : r)) };
    expect(sectionSearchProblems(write(moved), sections, 'T').join()).toMatch(/rows do not match/);
    const badIdx = { ...good, s: good.s.map((r, i) => (i === 0 ? [r[0], 5, ...r.slice(2)] : r)) };
    expect(sectionSearchProblems(write(badIdx), sections, 'T').join()).toMatch(/name index/);
    expect(sectionSearchProblems(write({ ...good, names: [...good.names, 'Extra'] }), sections, 'T').join()).toMatch(/names without a section/);
    expect(sectionSearchProblems(write('{'), sections, 'T').join()).toMatch(/does not parse/);
    expect(sectionSearchProblems(path.join(os.tmpdir(), 'no-such-dir-x', 'sections-search.json'), sections, 'T').join()).toMatch(/missing/);
  });

  it('the committed file matches the committed tour-lines.json', () => {
    const lines = path.join(ROOT, 'public', 'data', 'tour-lines.json');
    const file = path.join(ROOT, 'public', 'data', 'sections-search.json');
    if (!fs.existsSync(lines)) return;
    const l = JSON.parse(fs.readFileSync(lines, 'utf8'));
    expect(sectionSearchProblems(file, l.sections, l.generatedAt)).toEqual([]);
  });
});
