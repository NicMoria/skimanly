import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sameSummitRoutes } from '@/lib/routes';
import {
  BARE_CM,
  DESCENT_LOW_END_M,
  GRID_MAX_AGE_MS,
  HIGHER_START_M,
  MAX_HIGHER,
  MISSING_CLIMB_M,
  SKIS_ON_WINDOW_M,
  SKI_MIN_CM,
  higherStarts,
  isDescentRoute,
  isDescentTrack,
  isHutStart,
  snowAtStart,
  snowStartText,
  usableDepthGrid,
  type CmAt,
  type SnowStart,
} from '@/lib/snow-start';
import type { SnowMapGrid, TourDetail, TourIndexEntry, TourIndexFile } from '@/lib/types';

// The committed data (static; rewritten only by the offline build).
const DATA = join(process.cwd(), 'public/data');
let INDEX: TourIndexFile | null = null;
const tourIndex = (): TourIndexFile =>
  (INDEX ??= JSON.parse(readFileSync(join(DATA, 'tours-index.json'), 'utf8')) as TourIndexFile);
const tourEntry = (id: string): TourIndexEntry => tourIndex().tours.find((t) => t.id === id)!;
const tourDetail = (id: string): TourDetail => JSON.parse(readFileSync(join(DATA, 'tours', `${id}.json`), 'utf8')) as TourDetail;

// A synthetic track: el 1000 → 2000 m over 5 km, a sample every 50 m (101 samples), going east along one latitude.
// Every track gets its own longitude band, so a cmAt can tell tracks apart and map a point back to its elevation.
const STEP_LON = 0.0005;
const LAT = 46.5;

function track(id: string, base: number, el0 = 1000, el1 = 2000, n = 101, summitAt = n - 1): TourDetail {
  const lat = Array.from({ length: n }, () => LAT);
  const lon = Array.from({ length: n }, (_, i) => base + i * STEP_LON);
  const el = Array.from({ length: n }, (_, i) => Math.round(el0 + ((el1 - el0) * i) / (n - 1)));
  const d = Array.from({ length: n }, (_, i) => i * 50);
  return {
    id,
    name: 'Testhorn',
    route: '',
    difficulty: 'WS',
    time: '',
    km: 5,
    gain: el1 - el0,
    sacUrl: '',
    start: { lat: lat[0], lon: lon[0], label: 'Testdorf', el: el[0] },
    summit: { lat: lat[summitAt], lon: lon[summitAt], label: 'Testhorn', el: el[summitAt] },
    lat,
    lon,
    el,
    d,
    asp: el.map(() => 0),
    sc: el.map(() => 0 as const),
    nc: el.map(() => 0 as const),
    ri: el.map(() => 0),
    wz: [],
    stations: [],
  };
}

/** cmAt from a function of elevation, looking the point up on the given tracks. */
function cmFromEl(tracks: TourDetail[], f: (el: number) => number | null): CmAt {
  return (lon, lat) => {
    for (const t of tracks) {
      for (let i = 0; i < t.lat.length; i++) if (t.lon[i] === lon && t.lat[i] === lat) return f(t.el[i]);
    }
    return null;
  };
}

const main = track('st-1', 7);

describe('snowAtStart', () => {
  it('finds the first sample from which the next 300 m all have ≥ 30 cm', () => {
    const s = snowAtStart(main, cmFromEl([main], (el) => (el >= 1300 ? 60 : 5)))!;
    expect(s).not.toBeNull();
    expect(s.startCm).toBe(5);
    expect(s.startEl).toBe(1000);
    expect(s.on).toBe(30); // el 1300 at 1500 m
    expect(s.onEl).toBe(1300);
    expect(s.onM).toBe(1500);
    expect(s.climbM).toBe(300);
  });

  it('a short thin blip within 300 m of the snow line moves the snow start past it', () => {
    // Snow from 1300 m, but 1340–1360 m (150 m of track) is thin: no 300 m window from 1300 m is all snow.
    const f = (el: number) => (el >= 1300 && !(el >= 1340 && el <= 1360) ? 50 : 8);
    const s = snowAtStart(main, cmFromEl([main], f))!;
    expect(s.on).toBe(37);
    expect(s.onEl).toBe(1370);
    expect(s.onM).toBe(1850);
    expect(s.climbM).toBe(370);
  });

  it('a value of null inside the window counts as no snow', () => {
    const f = (el: number) => (el === 1320 ? null : el >= 1300 ? 50 : 8);
    const s = snowAtStart(main, cmFromEl([main], f))!;
    expect(s.on).toBe(33); // the first window clear of 1320 m starts at 1330 m
  });

  it('thin to the top → on null', () => {
    const s = snowAtStart(main, cmFromEl([main], () => 12))!;
    expect(s).toEqual({ startCm: 12, startEl: 1000, on: null, onEl: null, onM: null, climbM: null, topM: 5000, rest: null });
  });

  it('depths are compared rounded to the cm, as the snow map shows them', () => {
    expect(snowAtStart(main, cmFromEl([main], () => 29.6))).toBeNull(); // shown as 30 cm: a snowy start
    expect(snowAtStart(main, cmFromEl([main], () => 29.4))!.startCm).toBe(29.4);
    // 29.5 cm counts as snow on the way up
    expect(snowAtStart(main, cmFromEl([main], (el) => (el >= 1300 ? 29.5 : 5)))!.on).toBe(30);
  });

  it('no value for 300 m or more before any snow line: no snow line, no "little snow" claim', () => {
    // st-1527-like: most of the way up is outside the grid
    const s = snowAtStart(main, cmFromEl([main], (el) => (el === 1000 ? 8 : el >= 1500 ? null : 12)))!;
    expect(s.on).toBeNull();
    expect(s.rest).toBe('nodata');
    // st-2731-like: thin, then 400 m without a value, then snow: where the snow starts is unknown
    const u = snowAtStart(main, cmFromEl([main], (el) => (el >= 1300 && el < 1380 ? null : el >= 1380 ? 60 : 8)))!;
    expect(u.on).toBeNull();
    expect(u.rest).toBe('nodata');
    // under 300 m without a value (5 samples, 250 m) counts as no snow, nothing more
    const t = snowAtStart(main, cmFromEl([main], (el) => (el >= 1320 && el < 1370 ? null : el >= 1300 ? 60 : 5)))!;
    expect(t.rest).not.toBe('nodata');
    expect(t.on).toBe(37); // the first full 300 m of snow starts after the gap (1370 m)
  });

  it('no value for 300 m or more after the snow line: the line stands, the gap is named', () => {
    // st-829-like: snow from 1300 m, the top part outside the grid
    const s = snowAtStart(main, cmFromEl([main], (el) => (el >= 1900 ? null : el >= 1300 ? 60 : 8)))!;
    expect(s.on).toBe(30);
    expect(s.rest).toBe('gap');
    // thin after the line wins over a gap
    const t = snowAtStart(main, cmFromEl([main], (el) => (el >= 1900 ? null : el >= 1300 && !(el >= 1500 && el < 1600) ? 60 : 8)))!;
    expect(t.rest).toBe('again');
  });

  it('snow only in the last < 300 m before the top is not a snow line: "almost to the top"', () => {
    // st-840-like: 150 m of snow just below the top
    const s = snowAtStart(main, cmFromEl([main], (el) => (el >= 1970 ? 60 : 8)))!;
    expect(s.on).toBeNull();
    expect(s.rest).toBe('top');
    // only the top sample: all the way up
    expect(snowAtStart(main, cmFromEl([main], (el) => (el >= 2000 ? 60 : 8)))!.rest).toBeNull();
  });

  it('300 m or more of little snow after the snow line: "again"', () => {
    // st-21-like: snow from 1300 m, thin again 1600–1800 m (≥ 300 m of track), snow to the top
    const f = (el: number) => (el >= 1300 && !(el >= 1600 && el < 1800) ? 60 : 8);
    const s = snowAtStart(main, cmFromEl([main], f))!;
    expect(s.on).toBe(30);
    expect(s.rest).toBe('again');
    // a 250 m thin patch after the snow line: not "again"
    const g = (el: number) => (el >= 1300 && !(el >= 1600 && el < 1650) ? 60 : 8);
    expect(snowAtStart(main, cmFromEl([main], g))!.rest).toBeNull();
  });

  it('a snowy start, or no value at the start, gives null', () => {
    expect(snowAtStart(main, cmFromEl([main], () => SKI_MIN_CM))).toBeNull();
    expect(snowAtStart(main, cmFromEl([main], () => 80))).toBeNull();
    expect(snowAtStart(main, cmFromEl([main], (el) => (el === 1000 ? null : 5)))).toBeNull();
    expect(snowAtStart(main, () => Number.NaN)).toBeNull();
  });

  it('ignores the samples after a mid-track summit', () => {
    const t = track('st-2', 8, 1000, 2000, 101, 60); // summit at sample 60 (1600 m)
    // Snow only above the summit: nothing counts.
    const above = snowAtStart(t, cmFromEl([t], (el) => (el >= 1650 ? 80 : 5)))!;
    expect(above.on).toBeNull();
    expect(above.rest).toBeNull();
    expect(above.topM).toBe(3000);
    // Snow from 1550 m: only 250 m before the summit, not a full window: snow almost to the top, no snow line.
    const s = snowAtStart(t, cmFromEl([t], (el) => (el >= 1550 && el <= 1600 ? 80 : 5)))!;
    expect(s.on).toBeNull();
    expect(s.rest).toBe('top');
    // Snow from 1500 m: a full 300 m before the summit.
    const u = snowAtStart(t, cmFromEl([t], (el) => (el >= 1500 && el <= 1600 ? 80 : 5)))!;
    expect(u.on).toBe(50);
    expect(u.onEl).toBe(1500);
  });

  it('a track whose summit is its first sample gives null: no way up to speak of (regression)', () => {
    const t = track('st-2', 8, 1000, 2000, 101, 0);
    expect(snowAtStart(t, cmFromEl([t], (el) => (el === 1000 ? 5 : 80)))).toBeNull();
    // st-1214, st-1779, st-2182 are stored summit first (5.8–12.1 km): before, a thin first sample read "Little snow
    // all the way up." from that one sample
    for (const id of ['st-1214', 'st-1779', 'st-2182']) expect(snowAtStart(tourDetail(id), () => 5), id).toBeNull();
  });

  it('a short track with no value for half of the way up or more makes no claim (regression)', () => {
    const t = track('st-3', 9, 1000, 1250, 6); // 250 m to the top, a sample every 50 m
    // nothing above the start has a value: no "Little snow all the way up." from the start alone
    const none = snowAtStart(t, cmFromEl([t], (el) => (el === 1000 ? 5 : null)))!;
    expect(none.rest).toBe('nodata');
    expect(snowStartText(none, true).lines).toEqual(['≈ 5 cm at 1000 m.', 'No snow data for part of the way up.']);
    // 150 m of 250 m without a value (60 %): still no claim
    expect(snowAtStart(t, cmFromEl([t], (el) => (el === 1000 || el >= 1200 ? 5 : null)))!.rest).toBe('nodata');
    // known all the way: the claim stands
    const thin = snowAtStart(t, cmFromEl([t], () => 8))!;
    expect(thin.rest).toBeNull();
    expect(snowStartText(thin, true).lines[1]).toBe('Little snow all the way up.');
    // under half without a value (100 m of 250 m): counts as no snow, as on a long track
    expect(snowAtStart(t, cmFromEl([t], (el) => (el === 1050 || el === 1100 ? null : 8)))!.rest).toBeNull();
    // a long track keeps the 300 m rule: 250 m without a value is not "nodata" (see above)
  });

  it('uses the constants of the spec', () => {
    expect(SKI_MIN_CM).toBe(30);
    expect(BARE_CM).toBe(10);
    expect(SKIS_ON_WINDOW_M).toBe(300);
    expect(HIGHER_START_M).toBe(200);
    expect(MAX_HIGHER).toBe(3);
    expect(GRID_MAX_AGE_MS).toBe(12 * 3600_000);
    expect(MISSING_CLIMB_M).toBe(150);
    expect(DESCENT_LOW_END_M).toBe(100);
  });
});

describe('usableDepthGrid', () => {
  const now = Date.parse('2026-12-12T12:00:00Z');
  const grid = (p: Partial<SnowMapGrid>): Pick<SnowMapGrid, 'layer' | 'stations' | 'from' | 'to'> => ({
    layer: 'depth',
    stations: 120,
    from: '2026-12-12T09:00:00Z',
    to: '2026-12-12T09:00:00Z',
    ...p,
  });

  it('true for a fresh depth grid corrected by stations', () => {
    expect(usableDepthGrid(grid({}), now)).toBe(true);
    expect(usableDepthGrid(grid({ to: '', from: '2026-12-12T09:00:00Z' }), now)).toBe(true);
    expect(usableDepthGrid(grid({ to: '2026-12-12T00:00:00Z', from: '2026-12-12T00:00:00Z' }), now)).toBe(true); // 12 h
    expect(usableDepthGrid(grid({ to: '2026-12-12T13:00:00Z' }), now)).toBe(true); // 1 h ahead
  });

  it('false for another layer, no stations, an old or unparsable time, or no grid', () => {
    expect(usableDepthGrid(grid({ layer: 'past24' }), now)).toBe(false);
    expect(usableDepthGrid(grid({ stations: 0 }), now)).toBe(false);
    expect(usableDepthGrid(grid({ stations: undefined }), now)).toBe(false);
    expect(usableDepthGrid(grid({ to: '2026-12-11T23:59:00Z', from: '2026-12-11T23:59:00Z' }), now)).toBe(false);
    expect(usableDepthGrid(grid({ to: '2026-12-12T13:01:00Z' }), now)).toBe(false); // > 1 h ahead
    expect(usableDepthGrid(grid({ to: 'nope', from: 'nope' }), now)).toBe(false);
    expect(usableDepthGrid(grid({ to: '', from: '' }), now)).toBe(false);
    expect(usableDepthGrid(null, now)).toBe(false);
    expect(usableDepthGrid(undefined, now)).toBe(false);
  });
});

describe('isHutStart', () => {
  it('true for huts in the label, also among alternatives, and in the route head when the label says nothing', () => {
    expect(isHutStart('Wildhornhütte', '')).toBe(true);
    expect(isHutStart('Cabane de Moiry', '')).toBe(true);
    expect(isHutStart('Iffigenalp or Wildhornhütte', '')).toBe(true);
    expect(isHutStart('Start', 'Von der Lidernenhütte über den Westgrat')).toBe(true);
    expect(isHutStart('', 'Dalla Capanna Cadlimo, per la cresta')).toBe(true);
    expect(isHutStart('Low end', 'Von der Hütte')).toBe(true);
  });

  it('true for the Romansh "Chamona", and for a descent that ends at a hut (its track starts there)', () => {
    expect(isHutStart("Chamona d'Ela CAS", 'Von der Chamona d’Ela CAS')).toBe(true);
    expect(isHutStart('Start', 'Abfahrt über die W-Flanke zum Rifugio Maria Luisa')).toBe(true);
    expect(isHutStart('Start', 'Abfahrt durch den Rachen zur Lindauerhütte DAV')).toBe(true);
    expect(isHutStart('Start', 'Abfahrt durch das E-Couloir und die E-Flanke zur Lämmerenhütte')).toBe(true);
    expect(isHutStart('Start', 'Abfahrt durch das Hochkar Scispadus zum Rifugio Saoseo CAS')).toBe(true);
    expect(isHutStart('Start', 'Abfahrt nach Plan des Roses und Aufstieg zur Wildstrubelhütte')).toBe(true);
    expect(isHutStart('Start', 'Abfahrt nach Vilters')).toBe(false);
  });

  it('false for villages, and for a hut only after a path word or comma', () => {
    expect(isHutStart('Lenk', '')).toBe(false);
    expect(isHutStart('Von Kiental', '')).toBe(false);
    expect(isHutStart('Start', 'Von Kiental über die Bundalp und die Hütte')).toBe(false);
    expect(isHutStart('Start', 'Von Kiental, an der Hütte vorbei')).toBe(false);
    expect(isHutStart('Start', '')).toBe(false);
  });

  it('a label that names a place wins over the route text', () => {
    expect(isHutStart('Lenk', 'Von der Wildhornhütte')).toBe(false);
  });
});

describe('isDescentRoute', () => {
  it('SAC descents, whatever the first word', () => {
    for (const r of [
      'Abfahrt nach Vilters',
      'Abfahrtsvariante durch das Mülibachtal nach Engi',
      'Direktabfahrt durchs Ostcouloir',
      'Direkte Abfahrt von der Alta Burasca nach Spina',
      'Direkte N-Abfahrt ins Fondei nach Langwies',
      'Nordabfahrt über Schlappin nach Klosters Dorf',
      'Säntisabfahrt über die Wagenlücke nach Wasserauen',
      'W-Abfahrt über Murterus nach Arosa',
      'Descente sur Ovronnaz',
      'Discesa verso Bosco Gurin',
    ])
      expect(isDescentRoute(r), r).toBe(true);
  });
  it('not an ascent that ends with a descent, and not a plain start', () => {
    for (const r of [
      'Von Scharnachtal, Abfahrt nach Mülenen',
      'Ab Kies mit Abfahrt nach Schwanden',
      'Nach Laubenzug  (Nordabfahrt Tüfelsch Chopf)',
      'Vom Haldi (Schattdorf)',
      'Des Haudères',
      '',
    ])
      expect(isDescentRoute(r), r).toBe(false);
    expect(isDescentRoute(undefined)).toBe(false);
  });
});

describe('isDescentTrack', () => {
  const withEl = (t: TourDetail, el: number[]): TourDetail => ({ ...t, el });

  it('a descent whose track runs up from the bottom of the run', () => {
    expect(isDescentTrack('Abfahrt nach Vilters', main)).toBe(true);
    // a dip just after the first sample: within DESCENT_LOW_END_M of the lowest point still counts
    const dip = withEl(main, main.el.map((e, i) => (i === 5 ? 1000 - DESCENT_LOW_END_M : e)));
    expect(isDescentTrack('Abfahrt nach Vilters', dip)).toBe(true);
    const deeper = withEl(main, main.el.map((e, i) => (i === 5 ? 1000 - DESCENT_LOW_END_M - 1 : e)));
    expect(isDescentTrack('Abfahrt nach Vilters', deeper)).toBe(false);
  });

  it('not when the track starts at its high end or climbs to a summit before its run (regression)', () => {
    // stored top first, the goal at the bottom (st-2168 "Abfahrt vom Gemsstock": 2908 m → the hut at 2017 m)
    const down = track('st-4', 9.1, 2000, 1000);
    expect(isDescentTrack('Abfahrt vom Gemsstock', down)).toBe(false);
    // climbs 150 m to the summit at sample 3, then runs down to 1200 m (st-1121, st-1046)
    const climbFirst = Array.from({ length: 101 }, (_, i) => (i <= 3 ? 2200 + 50 * i : Math.round(2350 - 11.5 * i)));
    const first = withEl(track('st-5', 9.2, 2200, 1200, 101, 3), climbFirst);
    expect(isDescentTrack('Abfahrt durchs Peiltal nach Vals Valé', first)).toBe(false);
    // the summit is the first sample
    expect(isDescentTrack('Abfahrt nach Vilters', track('st-6', 9.3, 1000, 2000, 101, 0))).toBe(false);
    // not a descent by its text: never
    expect(isDescentTrack('Von Vilters', main)).toBe(false);
    expect(isDescentTrack(undefined, main)).toBe(false);
  });

  it('on the committed data: the 18 descents whose first sample is not the bottom of the run keep "at the start"', () => {
    for (const id of ['st-1046', 'st-1121', 'st-2168', 'st-2363', 'st-2415', 'st-2912', 'st-3053', 'st-3058']) {
      const e = tourEntry(id);
      const d = tourDetail(id);
      expect(isDescentRoute(e.r), id).toBe(true);
      expect(isDescentTrack(e.r, d), id).toBe(false);
    }
    expect(isDescentTrack('Abfahrt nach Vilters', tourDetail('st-731'))).toBe(true);
    // st-2168 with a thin first sample (2908 m, on the Gemsstock): the start, never "the low end" or "snow down to"
    const d = tourDetail('st-2168');
    const s = snowAtStart(d, (lon, lat) => (lon === d.lon[0] && lat === d.lat[0] ? 5 : 80))!;
    const t = snowStartText(s, false, isDescentTrack(tourEntry('st-2168').r, d));
    expect(t.title).toBe('Hardly any snow at the start');
    expect(t.lines.join(' ')).not.toMatch(/low end|down to|Below that/);
  });
});

describe('higherStarts', () => {
  const entry = (id: string, lo: number, extra: Partial<TourIndexEntry> = {}): TourIndexEntry => ({
    id,
    n: 'Testhorn',
    r: `Route ${id}`,
    d: 'WS',
    lat: LAT,
    lon: 7,
    slat: LAT,
    slon: 7,
    el: 2000,
    g: 2000 - lo, // the synthetic tracks climb from lo to 2000 m: the stated gain matches the track
    km: 5,
    t: '',
    lo,
    hi: 2000,
    rg: 'CH-1111',
    mx: 0,
    wz: 0,
    ...extra,
  });
  const withLabel = (t: TourDetail, label: string): TourDetail => ({ ...t, start: { ...t.start, label } });

  // The open route starts at 1000 m. Alternatives start higher; the depth is ≥ 30 cm from 1300 m.
  const open = track('st-1', 7, 1000, 2000);
  const e0 = entry('st-1', 1000);
  const deep = (el: number) => (el >= 1300 ? 60 : 5);

  it('keeps routes starting ≥ 200 m higher with snow, in group order, at most 3', () => {
    const alts = ['st-2', 'st-3', 'st-4', 'st-5'].map((id, k) => track(id, 7.1 + k * 0.1, 1400, 2000));
    const group = [entry('st-5', 1400), e0, ...['st-2', 'st-3', 'st-4'].map((id) => entry(id, 1400))];
    const out = higherStarts(e0, open, group, [open, ...alts], cmFromEl([open, ...alts], deep));
    expect(out.map((h) => h.id)).toEqual(['st-5', 'st-2', 'st-3']);
    expect(out[0]).toEqual({ id: 'st-5', name: 'Route st-5', grade: 'WS', startEl: 1400, higherM: 400 });
  });

  it('name falls back to the summit name when there is no route text', () => {
    const a = track('st-2', 7.1, 1400, 2000);
    const out = higherStarts(e0, open, [e0, entry('st-2', 1400, { r: '' })], [open, a], cmFromEl([open, a], deep));
    expect(out[0].name).toBe('Testhorn');
  });

  it('excludes the tour itself, sections and routes without a loaded detail', () => {
    const a = track('st-2', 7.1, 1400, 2000);
    const s = { ...track('sn-9', 7.2, 1400, 2000) };
    const cm = cmFromEl([open, a, s], deep);
    expect(higherStarts(e0, open, [e0], [open], cm)).toEqual([]);
    expect(higherStarts(e0, open, [e0, entry('sn-9', 1400, { x: 1 })], [open, s], cm)).toEqual([]);
    expect(higherStarts(e0, open, [e0, entry('st-2', 1400)], [open], cm)).toEqual([]);
  });

  it('excludes hut starts', () => {
    const a = withLabel(track('st-2', 7.1, 1400, 2000), 'Wildhornhütte');
    const b = withLabel(track('st-3', 7.2, 1400, 2000), 'Start');
    const cm = cmFromEl([open, a, b], deep);
    const group = [e0, entry('st-2', 1400), entry('st-3', 1400, { r: 'Von der Lidernenhütte über den Grat' })];
    expect(higherStarts(e0, open, group, [open, a, b], cm)).toEqual([]);
  });

  it('never offers a descent, and offers nothing for a descent', () => {
    const a = track('st-2', 7.1, 1400, 2000);
    const b = track('st-3', 7.2, 1400, 2000);
    const cm = cmFromEl([open, a, b], deep);
    const group = [e0, entry('st-2', 1400, { r: 'Abfahrt über die N-Flanke' }), entry('st-3', 1400)];
    expect(higherStarts(e0, open, group, [open, a, b], cm).map((h) => h.id)).toEqual(['st-3']);
    const down = entry('st-1', 1000, { r: 'Abfahrt nach Vilters' });
    expect(higherStarts(down, open, [down, entry('st-3', 1400)], [open, b], cm)).toEqual([]);
  });

  it('needs ≥ 200 m higher on the start AND on the lowest point', () => {
    const a = track('st-2', 7.1, 1190, 2000); // start only 190 m higher
    const b = track('st-3', 7.2, 1400, 2000); // start higher, but its lowest point is only 150 m higher
    const c = track('st-4', 7.3, 1200, 2000); // exactly 200 m on both
    const cm = cmFromEl([open, a, b, c], (el) => (el >= 1190 ? 60 : 5));
    const group = [e0, entry('st-2', 1190), entry('st-3', 1150, { g: 600 }), entry('st-4', 1200)];
    expect(higherStarts(e0, open, group, [open, a, b, c], cm).map((h) => h.id)).toEqual(['st-4']);
  });

  it('excludes an alternative with under 30 cm or no value at its start', () => {
    const a = track('st-2', 7.1, 1400, 2000);
    const b = track('st-3', 7.2, 1400, 2000);
    const cm: CmAt = (lon, lat) => {
      if (lon === a.lon[0]) return 29;
      if (lon === b.lon[0]) return null;
      return cmFromEl([open, a, b], deep)(lon, lat);
    };
    expect(higherStarts(e0, open, [e0, entry('st-2', 1400), entry('st-3', 1400)], [open, a, b], cm)).toEqual([]);
  });

  it('excludes an alternative with ≥ 300 m of thin or unknown snow below its top', () => {
    const a = track('st-2', 7.1, 1400, 2000); // a sample every 50 m
    const b = track('st-3', 7.2, 1400, 2000);
    // a: samples 30–35 thin (6 × 50 m = 300 m): out. b: samples 30–34 unknown (250 m): kept.
    const cm: CmAt = (lon, lat) => {
      const ta = a.lon.indexOf(lon);
      if (ta >= 0) return ta >= 30 && ta <= 35 ? 10 : 60;
      const tb = b.lon.indexOf(lon);
      if (tb >= 0) return tb >= 30 && tb <= 34 ? null : 60;
      return cmFromEl([open], deep)(lon, lat);
    };
    const out = higherStarts(e0, open, [e0, entry('st-2', 1400), entry('st-3', 1400)], [open, a, b], cm);
    expect(out.map((h) => h.id)).toEqual(['st-3']);
  });

  it('thin snow after an alternative’s summit does not count', () => {
    const a = track('st-2', 7.1, 1400, 2000, 101, 50); // summit at 1700 m
    const cm: CmAt = (lon, lat) => {
      const i = a.lon.indexOf(lon);
      if (i >= 0) return i > 50 ? 0 : 60;
      return cmFromEl([open], deep)(lon, lat);
    };
    expect(higherStarts(e0, open, [e0, entry('st-2', 1400, { g: 300 })], [open, a], cm).map((h) => h.id)).toEqual(['st-2']);
  });

  it('skips an SAC route whose stated gain is ≥ 150 m more than its track climbs: the track starts above its start', () => {
    const a = track('st-2', 7.1, 1400, 2000); // climbs 600 m
    const b = track('st-3', 7.2, 1400, 2000);
    const cm = cmFromEl([open, a, b], deep);
    const group = [e0, entry('st-2', 1400, { g: 600 + MISSING_CLIMB_M }), entry('st-3', 1400, { g: 600 + MISSING_CLIMB_M - 1 })];
    expect(higherStarts(e0, open, group, [open, a, b], cm).map((h) => h.id)).toEqual(['st-3']);
    // a track with its summit as the first sample has no way up at all
    const c = track('st-4', 7.3, 1400, 2000, 101, 0);
    expect(higherStarts(e0, open, [e0, entry('st-4', 1400, { g: 0 })], [open, c], cmFromEl([open, c], deep))).toEqual([]);
  });

  it('skips a swisstopo line (no SAC grade, time or link) whose start has no name', () => {
    const a = withLabel(track('st-2', 7.1, 1400, 2000), 'Start');
    const b = withLabel(track('st-3', 7.2, 1400, 2000), '');
    const c = withLabel(track('st-4', 7.3, 1400, 2000), 'Ried');
    const cm = cmFromEl([open, a, b, c], deep);
    const line = { d: '', t: '', r: '' };
    const group = [e0, entry('st-2', 1400, line), entry('st-3', 1400, line), entry('st-4', 1400, line)];
    expect(higherStarts(e0, open, group, [open, a, b, c], cm).map((h) => h.id)).toEqual(['st-4']);
    // the same label on an SAC route (a grade) is fine
    expect(higherStarts(e0, open, [e0, entry('st-2', 1400)], [open, a], cm).map((h) => h.id)).toEqual(['st-2']);
  });

  it('on the committed data: never offers a route whose first sample is not its start (regression)', () => {
    // st-855 begins on the Hummel summit (SAC 680 m, track 191 m); st-866 on the Wistätthore (1800 m vs 383 m);
    // st-2664 0.9 km below La Vudalla (1050 m vs 193 m); st-8042 is a swisstopo line labelled "Start", 9.6 km up
    // st-956. All were offered on the 12 Dec grid. Snow everywhere but at the open route's start.
    const idx = tourIndex();
    const offered = (id: string) => {
      const e = tourEntry(id);
      const d = tourDetail(id);
      const group = sameSummitRoutes(idx.tours, e);
      const cm: CmAt = (lon, lat) => (lon === d.lon[0] && lat === d.lat[0] ? 5 : 60);
      return higherStarts(e, d, group, group.map((g) => tourDetail(g.id)), cm).map((h) => h.id);
    };
    const cases: [string, string][] = [
      ['st-26', 'st-855'],
      ['st-854', 'st-855'],
      ['st-864', 'st-866'],
      ['st-865', 'st-866'],
      ['st-2656', 'st-2664'],
      ['st-956', 'st-8042'],
    ];
    for (const [open, bad] of cases) {
      expect(sameSummitRoutes(idx.tours, tourEntry(open)).map((t) => t.id), open).toContain(bad);
      expect(offered(open), open).not.toContain(bad);
    }
  });
});

describe('snowStartText', () => {
  const s = (p: Partial<SnowStart>): SnowStart => ({
    startCm: 2,
    startEl: 1077,
    on: 10,
    onEl: 1210,
    onM: 1480,
    climbM: 133,
    ...p,
  });

  it('the spec example', () => {
    expect(snowStartText(s({}), false)).toEqual({
      title: 'Hardly any snow at the start',
      lines: ['≈ 2 cm at 1077 m.', 'Snow from about 1200 m, ≈ 1.5 km in. You may have to carry your skis until then.'],
    });
  });

  it('titles: hardly any under 10 cm, else little; sections say the low end', () => {
    expect(snowStartText(s({ startCm: 9.4 }), false).title).toBe('Hardly any snow at the start');
    // compared as shown: 9.6 cm reads "≈ 10 cm", so it is not "Hardly any"
    expect(snowStartText(s({ startCm: 9.6 }), false)).toMatchObject({
      title: 'Little snow at the start',
      lines: ['≈ 10 cm at 1077 m.', expect.any(String)],
    });
    expect(snowStartText(s({ startCm: 10 }), false).title).toBe('Little snow at the start');
    expect(snowStartText(s({ startCm: 29 }), false).title).toBe('Little snow at the start');
    expect(snowStartText(s({ startCm: 3 }), true).title).toBe('Hardly any snow at the low end');
    expect(snowStartText(s({ startCm: 20 }), true).title).toBe('Little snow at the low end');
  });

  it('first line: under 1 cm, else the rounded depth', () => {
    expect(snowStartText(s({ startCm: 0 }), false).lines[0]).toBe('Under 1 cm at 1077 m.');
    expect(snowStartText(s({ startCm: 0.4 }), false).lines[0]).toBe('Under 1 cm at 1077 m.');
    expect(snowStartText(s({ startCm: 0.9 }), false).lines[0]).toBe('≈ 1 cm at 1077 m.');
    expect(snowStartText(s({ startCm: 1 }), false).lines[0]).toBe('≈ 1 cm at 1077 m.');
    expect(snowStartText(s({ startCm: 14.6 }), false).lines[0]).toBe('≈ 15 cm at 1077 m.');
  });

  it('second line: all the way up', () => {
    const t = snowStartText(s({ on: null, onEl: null, onM: null, climbM: null }), false);
    expect(t.lines).toEqual(['≈ 2 cm at 1077 m.', 'Little snow all the way up.']);
    expect(snowStartText(s({ on: null, onEl: null, onM: null, climbM: null }), true).lines[1]).toBe(
      'Little snow all the way up.',
    );
  });

  it('second line: a height when the climb is ≥ 100 m, within the first km or ≈ x km in', () => {
    const carry = ' You may have to carry your skis until then.';
    expect(snowStartText(s({ onEl: 1249, onM: 800, climbM: 172 }), false).lines[1]).toBe(
      `Snow from about 1200 m, within the first km.${carry}`,
    );
    expect(snowStartText(s({ onEl: 1250, onM: 2300, climbM: 173 }), false).lines[1]).toBe(
      `Snow from about 1300 m, ≈ 2.5 km in.${carry}`,
    );
    expect(snowStartText(s({ onEl: 1350, onM: 2000, climbM: 273 }), true).lines[1]).toBe(
      `Snow from about 1400 m, ≈ 2 km in.${carry}`,
    );
  });

  it('second line: no height under 100 m of climb', () => {
    const carry = ' You may have to carry your skis until then.';
    expect(snowStartText(s({ onEl: 1150, onM: 600, climbM: 73 }), false).lines[1]).toBe(`Snow within the first km.${carry}`);
    expect(snowStartText(s({ onEl: 1150, onM: 1000, climbM: 99 }), false).lines[1]).toBe(`Snow from ≈ 1 km in.${carry}`);
    expect(snowStartText(s({ onEl: 1100, onM: 3300, climbM: 23 }), false).lines[1]).toBe(`Snow from ≈ 3.5 km in.${carry}`);
  });

  it('no data for part of the way, snow almost to the top, little snow again', () => {
    const none = { on: null, onEl: null, onM: null, climbM: null };
    expect(snowStartText(s({ ...none, rest: 'nodata' }), false).lines).toEqual([
      '≈ 2 cm at 1077 m.',
      'No snow data for part of the way up.',
    ]);
    expect(snowStartText(s({ ...none, rest: 'top' }), false).lines[1]).toBe('Little snow almost to the top.');
    // nodata wins even if a snow line were set
    expect(snowStartText(s({ rest: 'nodata' }), false).lines).toHaveLength(2);
    expect(snowStartText(s({ rest: 'gap' }), false).lines[2]).toBe('No snow data for part of the way.');
    const again = snowStartText(s({ rest: 'again' }), false).lines;
    expect(again).toEqual([
      '≈ 2 cm at 1077 m.',
      'Snow from about 1200 m, ≈ 1.5 km in. You may have to carry your skis until then.',
      'Little snow again further on.',
    ]);
  });

  it('a short track gives the snow line in metres, never "within the first km"', () => {
    const carry = ' You may have to carry your skis until then.';
    expect(snowStartText(s({ onEl: 1250, onM: 300, climbM: 173, topM: 400 }), true).lines[1]).toBe(
      `Snow from about 1300 m.${carry}`,
    );
    expect(snowStartText(s({ onEl: 1100, onM: 260, climbM: 23, topM: 400 }), true).lines[1]).toBe(`Snow from ≈ 300 m in.${carry}`);
    expect(snowStartText(s({ onEl: 1100, onM: 20, climbM: 3, topM: 400 }), true).lines[1]).toBe(`Snow from ≈ 100 m in.${carry}`);
    // a long track keeps "within the first km"
    expect(snowStartText(s({ onEl: 1100, onM: 600, climbM: 23, topM: 6000 }), false).lines[1]).toBe(`Snow within the first km.${carry}`);
  });

  it('a descent: the low end, snow down to a height, carry your skis below it', () => {
    const below = ' Below that you may have to carry your skis.';
    const t = snowStartText(s({ startCm: 0, startEl: 510, onEl: 1010, onM: 1500, climbM: 500 }), false, true);
    expect(t).toEqual({
      title: 'Hardly any snow at the low end',
      lines: ['Under 1 cm at 510 m.', `Snow down to about 1000 m, ≈ 1.5 km from the low end.${below}`],
    });
    expect(snowStartText(s({ onEl: 1249, onM: 800, climbM: 172 }), false, true).lines[1]).toBe(
      `Snow down to about 1200 m, within 1 km of the low end.${below}`,
    );
    expect(snowStartText(s({ onEl: 1150, onM: 600, climbM: 73 }), false, true).lines[1]).toBe(
      `Snow down to within 1 km of the low end.${below}`,
    );
    expect(snowStartText(s({ onEl: 1100, onM: 3300, climbM: 23 }), false, true).lines[1]).toBe(
      `Snow down to ≈ 3.5 km from the low end.${below}`,
    );
    expect(snowStartText(s({ onEl: 1100, onM: 260, climbM: 23, topM: 900 }), false, true).lines[1]).toBe(
      `Snow down to ≈ 300 m from the low end.${below}`,
    );
    expect(snowStartText(s({ rest: 'again' }), false, true).lines[2]).toBe('Little snow again higher up.');
    expect(snowStartText(s({ on: null, onEl: null, onM: null, climbM: null }), false, true).lines[1]).toBe(
      'Little snow all the way up.',
    );
  });

  it('never says safe, safer or recommended', () => {
    const all = [
      snowStartText(s({}), false),
      snowStartText(s({ on: null, onEl: null, onM: null, climbM: null }), true),
      snowStartText(s({ climbM: 10, onM: 5000 }), false),
    ];
    for (const t of all) expect(`${t.title} ${t.lines.join(' ')}`).not.toMatch(/safe|recommend|best/i);
  });
});
