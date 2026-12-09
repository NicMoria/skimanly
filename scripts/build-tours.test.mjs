import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  LIMITED_OUT_ERROR,
  chainParts,
  checkSteepAspect,
  nearEnd,
  orientTrack,
  placeQueries,
  regionRanges,
  smoothAspect,
  startLabel,
  startLabelFrom,
  startPlacesFrom,
  steepAspectFromDem,
  summitElevation,
  targetPlausible,
  withSpur,
} from './build-tours.mjs';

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
