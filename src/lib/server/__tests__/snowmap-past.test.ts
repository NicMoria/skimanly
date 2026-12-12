import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractNewSnow, parseNewSnow, type NewSnowIssue } from '@/lib/server/bulletin';
import {
  buildPastValues,
  choosePastWindows,
  mergeNewSnowIssues,
  spreadByHeight,
  windowsPartForecast,
  sumRegionValues,
} from '@/lib/server/snowmap-past';
import { NO_DATA, NO_ELEV, NO_VALUE, type SnowGrid } from '@/lib/server/snowgrid';

// ─────────────────────────── synthetic SLF bulletins ───────────────────────────
// Winter: 17:00 Europe/Zurich = 16:00Z. Windows run 16:00Z → 16:00Z.
const D = (day: number) => `2026-12-${String(day).padStart(2, '0')}T16:00:00.000Z`;
const MORNING_12 = '2026-12-12T07:00:00Z'; // 08:00 issue on 12 Dec
const EVENING_12 = '2026-12-12T16:00:00Z'; // 17:00 issue on 12 Dec

type Pt = [elevationM: number, snowCm: number, precipitationType?: string];
type Win = [startDay: number, pts: Pt[]];

function rawBulletin(pub: string, region: [string, string], wins: Win[]) {
  return {
    bulletinID: `${region[0]}-${pub}`,
    publicationTime: pub,
    validTime: { startTime: pub, endTime: D(12) },
    regions: [{ regionID: region[0], name: region[1] }],
    dangerRatings: [{ mainValue: 'moderate', validTimePeriod: 'all_day' }],
    avalancheProblems: [],
    customData: {
      CH: {
        weather: wins.map(([s, pts]) => ({
          period: { start: D(s), end: D(s + 1) },
          newSnow: pts.map(([z, cm, pt]) => ({ elevationM: z, snowCm: cm, ...(pt ? { precipitationType: pt } : {}) })),
          wind: { speedKmh: 30, direction: 'NW' },
        })),
      },
    },
  };
}

const ALPHA: [string, string] = ['CH-1111', 'Alpha'];
const BETA: [string, string] = ['CH-2222', 'Beta'];

/** 08:00 issue of 12 Dec: 9→10, 10→11, 11→12 (the last one runs until 17:00 today, partly forecast). */
function morning12(opts: { betaWithout9?: boolean } = {}) {
  return {
    bulletins: [
      rawBulletin(MORNING_12, ALPHA, [
        [9, [[1500, 10], [2500, 20]]],
        [10, [[1500, 5], [2500, 15]]],
        [11, [[1500, 2], [2500, 8]]],
      ]),
      rawBulletin(MORNING_12, BETA, [
        ...(opts.betaWithout9 ? [] : ([[9, [[2000, 30], [3000, 40]]]] as Win[])),
        [10, [[2000, 0, 'rain'], [3000, 12]]],
        [11, [[2000, 4], [3000, 3]]], // less snow higher up
      ]),
    ],
  };
}

/** 17:00 issue of 12 Dec: 10→11, 11→12 (just ended) and 12→13 (a pure forecast: never past). */
function evening12() {
  return {
    bulletins: [
      rawBulletin(EVENING_12, ALPHA, [
        [10, [[1500, 6], [2500, 16]]],
        [11, [[1500, 3], [2500, 9]]],
        [12, [[1500, 50], [2500, 60]]],
      ]),
      rawBulletin(EVENING_12, BETA, [
        [10, [[2000, 0, 'rain'], [3000, 13]]],
        [11, [[2000, 5], [3000, 4]]],
        [12, [[2000, 70], [3000, 80]]],
      ]),
    ],
  };
}

const span = (c: { windows: { start: string; end: string }[] } | null) =>
  c ? c.windows.map((w) => `${w.start.slice(8, 10)}→${w.end.slice(8, 10)}`) : null;

// ─────────────────────────── tiny grid: 4×3, two bulletin regions + one without numbers ───────────────────────────
//   region: 255  A    A    B        elev: -     1000 2000 3500
//           A    A    B    B              2500 1500 2500 2000
//           C    B    255  A              1800 1000 -    -
function tinyGrid(): SnowGrid {
  const w = 4;
  const h = 3;
  const X = NO_DATA;
  const E = NO_ELEV;
  return {
    meta: {
      version: 1,
      crs: 'EPSG:3857',
      px: 1450,
      x0: 656_000,
      y0: 6_090_000,
      w,
      h,
      bbox: [5.9, 45.78, 10.55, 47.86],
      regions: ['CH-1111', 'CH-2222', 'CH-9999'],
      models: { 'icon-ch1': { uuid: 'a'.repeat(32), cells: 1 }, 'icon-ch2': { uuid: 'b'.repeat(32), cells: 1 } },
      built: '2026-12-12',
    },
    region: Uint8Array.from([X, 0, 0, 1, 0, 0, 1, 1, 2, 1, X, 0]),
    elev: Uint16Array.from([E, 1000, 2000, 3500, 2500, 1500, 2500, 2000, 1800, 1000, E, E]),
    lookup: { 'icon-ch1': new Uint32Array(w * h), 'icon-ch2': new Uint32Array(w * h) },
  };
}

const decode = (b64: string) => [...Buffer.from(b64, 'base64')];
const N = NO_VALUE; // inside Switzerland, but no SLF numbers / no height: grey, never "under 1 cm"


// ─────────────────────────── extraction ───────────────────────────

describe('extractNewSnow', () => {
  it('keeps SLF new snow per window and region, ascending, with the issue time and names', () => {
    const issue = extractNewSnow(morning12());
    expect(issue.publicationTime).toBe('2026-12-12T07:00:00.000Z');
    expect(issue.windows.map((w) => [w.start, w.end])).toEqual([
      [D(9), D(10)],
      [D(10), D(11)],
      [D(11), D(12)],
    ]);
    expect(issue.windows[0].regions).toEqual({ 'CH-1111': [[1500, 10], [2500, 20]], 'CH-2222': [[2000, 30], [3000, 40]] });
    expect(issue.windows[1].regions['CH-2222']).toEqual([[2000, 0], [3000, 12]]); // rain: 0 cm is kept
    expect(issue.regionNames).toEqual({ 'CH-1111': 'Alpha', 'CH-2222': 'Beta' });
  });

  it('uses the earliest publication time, gives every region of a bulletin its numbers, survives garbage', () => {
    const raw = {
      bulletins: [
        null,
        { regions: [] },
        {
          publicationTime: '2026-12-12T19:00:00Z', // unscheduled update of one region
          regions: [{ regionID: 'CH-1' }, { regionID: 'CH-2', name: 'Two' }],
          customData: {
            CH: {
              weather: [
                { period: { start: D(11), end: D(12) }, newSnow: [{ elevationM: 2500, snowCm: 9 }, { elevationM: 1500, snowCm: 3 }] },
                { period: { start: D(12), end: D(11) }, newSnow: [{ elevationM: 2000, snowCm: 1 }] }, // end before start
                { period: { start: 'x', end: D(12) }, newSnow: [{ elevationM: 2000, snowCm: 1 }] },
                { period: { start: D(10), end: D(11) }, newSnow: 'n/a' },
              ],
            },
          },
        },
        {
          publicationTime: EVENING_12,
          regions: [{ regionID: 'CH-3' }],
          customData: { CH: { weather: [{ period: { start: D(11), end: D(12) }, newSnow: [{ elevationM: 2000, snowCm: 4 }] }] } },
        },
      ],
    };
    const issue = extractNewSnow(raw);
    expect(issue.publicationTime).toBe('2026-12-12T16:00:00.000Z');
    expect(issue.windows).toHaveLength(1);
    expect(issue.windows[0].regions).toEqual({
      'CH-1': [[1500, 3], [2500, 9]],
      'CH-2': [[1500, 3], [2500, 9]],
      'CH-3': [[2000, 4]],
    });
    expect(issue.regionNames).toEqual({ 'CH-2': 'Two' });
    expect(extractNewSnow(null)).toEqual({ publicationTime: '', windows: [], regionNames: {} });
  });

  it('parseNewSnow drops entries without a height or amount and keeps the larger amount of a repeated height', () => {
    expect(
      parseNewSnow([
        { elevationM: 3000, snowCm: 12 },
        { elevationM: 2000, snowCm: 0, precipitationType: 'rain' },
        { elevationM: 3000, snowCm: 14 },
        { elevationM: 2500 },
        { snowCm: 5 },
        { elevationM: 1000, snowCm: -1 },
        null,
      ]),
    ).toEqual([
      [2000, 0],
      [3000, 14],
    ]);
    expect(parseNewSnow(undefined)).toEqual([]);
  });
});

// ─────────────────────────── window choice ───────────────────────────

describe('choosePastWindows', () => {
  const m12 = extractNewSnow(morning12());
  const e12 = extractNewSnow(evening12());
  const at = (iso: string) => new Date(iso);

  it('morning issue at 08:30: SLF day until 17:00 today, partly forecast; 72 h from the same issue', () => {
    const now = at('2026-12-12T07:30:00Z'); // 08:30 Europe/Zurich
    const c24 = choosePastWindows('past24', [m12], now);
    expect(span(c24)).toEqual(['11→12']);
    expect(c24!.partForecast).toBe(true);
    const c72 = choosePastWindows('past72', [m12], now);
    expect(span(c72)).toEqual(['09→10', '10→11', '11→12']);
    expect(c72!.partForecast).toBe(true);
  });

  it('morning issue at 16:59: still partly forecast', () => {
    const c = choosePastWindows('past24', [m12], at('2026-12-12T15:59:00Z'));
    expect(span(c)).toEqual(['11→12']);
    expect(c!.partForecast).toBe(true);
  });

  it('morning issue still in after 17:00 (17:00 issue late, memo, SLF down): still partly forecast', () => {
    // Its numbers for 11→12 were SLF's forecast at 08:00; the day has ended, the numbers are the same.
    for (const now of ['2026-12-12T16:30:00Z', '2026-12-12T18:00:00Z']) {
      const c24 = choosePastWindows('past24', [m12], at(now));
      expect(span(c24), now).toEqual(['11→12']);
      expect(c24!.partForecast, now).toBe(true);
      const c72 = choosePastWindows('past72', [m12], at(now));
      expect(span(c72), now).toEqual(['09→10', '10→11', '11→12']);
      expect(c72!.partForecast, now).toBe(true);
    }
  });

  it('a window whose numbers partly come from the older issue is partly forecast', () => {
    // The 17:00 issue leaves CH-2222 out of 11→12; the morning numbers (forecast at 08:00) fill in.
    const e = extractNewSnow(evening12());
    const partial: NewSnowIssue = {
      ...e,
      windows: e.windows.map((w) => ({ ...w, regions: { 'CH-1111': w.regions['CH-1111'] } })),
    };
    const now = at('2026-12-12T16:30:00Z');
    const merged = mergeNewSnowIssues([partial, m12]);
    expect(merged.find((w) => w.start === D(11))!.publishedAt).toBe('2026-12-12T07:00:00.000Z');
    expect(choosePastWindows('past24', [partial, m12], now)!.partForecast).toBe(true);
    // all from the 17:00 issue: past
    expect(mergeNewSnowIssues([e12, m12]).find((w) => w.start === D(11))!.publishedAt).toBe('2026-12-12T16:00:00.000Z');
    expect(choosePastWindows('past24', [e12, m12], now)!.partForecast).toBe(false);
    expect(windowsPartForecast([{ start: D(11), end: D(12), regions: {}, publishedAt: 'x' }], now)).toBe(true);
  });

  it('17:00 issue at 17:30, 00:30 and 07:59: the day that just ended, never the forecast window', () => {
    for (const now of ['2026-12-12T16:30:00Z', '2026-12-12T23:30:00Z', '2026-12-13T06:59:00Z']) {
      const c = choosePastWindows('past24', [e12], at(now));
      expect(span(c), now).toEqual(['11→12']);
      expect(c!.partForecast, now).toBe(false);
      expect(c!.windows[0].regions['CH-1111']).toEqual([[1500, 3], [2500, 9]]); // the 17:00 issue's numbers
    }
  });

  it('17:00 issue: 72 h needs the previous issue; merged by period, the newer numbers win', () => {
    const now = at('2026-12-12T16:30:00Z');
    expect(choosePastWindows('past72', [e12], now)).toBeNull();
    const c = choosePastWindows('past72', [e12, m12], now);
    expect(span(c)).toEqual(['09→10', '10→11', '11→12']);
    expect(c!.partForecast).toBe(false);
    expect(c!.windows.map((w) => w.regions['CH-1111'])).toEqual([
      [[1500, 10], [2500, 20]], // only in the morning issue
      [[1500, 6], [2500, 16]], // 17:00 issue (morning: 5 / 15)
      [[1500, 3], [2500, 9]], // 17:00 issue (morning: 2 / 8)
    ]);
    // Order of the issues does not matter.
    expect(choosePastWindows('past72', [m12, e12], now)).toEqual(c);
  });

  it('a window of a later update that started before publication but ends > now + 10 h is not past', () => {
    const late: NewSnowIssue = { ...e12, publicationTime: '2026-12-12T19:00:00.000Z' };
    const c = choosePastWindows('past24', [late], at('2026-12-12T19:30:00Z'));
    expect(span(c)).toEqual(['11→12']);
  });

  it('null without any usable window; the merge drops forecast windows and keeps older regions', () => {
    expect(choosePastWindows('past24', [], new Date('2026-12-12T16:30:00Z'))).toBeNull();
    const onlyForecast: NewSnowIssue = { ...e12, windows: e12.windows.slice(2) };
    expect(choosePastWindows('past24', [onlyForecast], new Date('2026-12-13T12:00:00Z'))).toBeNull();
    const newer: NewSnowIssue = {
      publicationTime: EVENING_12,
      windows: [{ start: D(11), end: D(12), regions: { 'CH-1111': [[2000, 7]] } }],
      regionNames: {},
    };
    const merged = mergeNewSnowIssues([m12, newer]);
    const w11 = merged.find((w) => w.start === D(11))!;
    expect(w11.regions).toEqual({ 'CH-1111': [[2000, 7]], 'CH-2222': [[2000, 4], [3000, 3]] });
  });
});

// ─────────────────────────── spreading by height ───────────────────────────

describe('spreadByHeight', () => {
  const at: [number, number][] = [
    [1500, 10],
    [2500, 30],
  ];

  it('at, between, above and below the heights (more snow higher up)', () => {
    expect(spreadByHeight(at, 1500)).toBe(10);
    expect(spreadByHeight(at, 2500)).toBe(30);
    expect(spreadByHeight(at, 2000)).toBe(20);
    expect(spreadByHeight(at, 1750)).toBe(15);
    expect(spreadByHeight(at, 3200)).toBe(30); // above: the top value
    expect(spreadByHeight(at, 1000)).toBe(0); // below: same gradient down, 10 − 0.02·500
    expect(spreadByHeight(at, 1250)).toBe(5);
    expect(spreadByHeight(at, 400)).toBe(0); // never negative
  });

  it('less snow higher up: below the low height stays at its value', () => {
    const inv: [number, number][] = [
      [2000, 8],
      [3000, 4],
    ];
    expect(spreadByHeight(inv, 1000)).toBe(8);
    expect(spreadByHeight(inv, 2000)).toBe(8);
    expect(spreadByHeight(inv, 2500)).toBe(6);
    expect(spreadByHeight(inv, 3500)).toBe(4);
    const flat: [number, number][] = [
      [2000, 5],
      [3000, 5],
    ];
    expect(spreadByHeight(flat, 500)).toBe(5);
  });

  it('rain (0 cm) at the low height', () => {
    const rain: [number, number][] = [
      [1500, 0],
      [2500, 34],
    ];
    expect(spreadByHeight(rain, 1000)).toBe(0);
    expect(spreadByHeight(rain, 1500)).toBe(0);
    expect(spreadByHeight(rain, 2000)).toBe(17);
    expect(spreadByHeight(rain, 2800)).toBe(34);
  });

  it('one height only: that value everywhere; none: NaN', () => {
    expect(spreadByHeight([[2000, 12]], 800)).toBe(12);
    expect(spreadByHeight([[2000, 12]], 3800)).toBe(12);
    expect(spreadByHeight([], 2000)).toBeNaN();
  });

  it('three heights: piecewise linear', () => {
    const three: [number, number][] = [
      [1000, 0],
      [2000, 10],
      [3000, 40],
    ];
    expect(spreadByHeight(three, 1500)).toBe(5);
    expect(spreadByHeight(three, 2500)).toBe(25);
    expect(spreadByHeight(three, 3500)).toBe(40);
  });
});

// ─────────────────────────── per-pixel values ───────────────────────────

describe('buildPastValues', () => {
  const grid = tinyGrid();

  it('spreads each region by pixel height; outside → NO_DATA, unknown height or a region without numbers → NO_VALUE', () => {
    const v = buildPastValues(grid, [{ 'CH-1111': [[1500, 2], [2500, 8]], 'CH-2222': [[2000, 4], [3000, 3]] }]);
    expect([...v]).toEqual([255, 0, 5, 3, 8, 2, 4, 4, N, 4, 255, N]);
  });

  it('sums the windows per pixel and rounds once', () => {
    const v = buildPastValues(grid, [
      { 'CH-1111': [[1500, 10], [2500, 20]], 'CH-2222': [[2000, 30], [3000, 40]] },
      { 'CH-1111': [[1500, 5], [2500, 15]], 'CH-2222': [[2000, 0], [3000, 12]] },
      { 'CH-1111': [[1500, 2], [2500, 8]], 'CH-2222': [[2000, 4], [3000, 3]] },
    ]);
    expect([...v]).toEqual([255, 5, 30, 55, 43, 17, 45, 34, N, 24, 255, N]);
  });

  it('a region missing one window is NO_VALUE, never a smaller sum', () => {
    const v = buildPastValues(grid, [
      { 'CH-1111': [[1500, 10], [2500, 20]] }, // CH-2222 missing
      { 'CH-1111': [[1500, 5], [2500, 15]], 'CH-2222': [[2000, 0], [3000, 12]] },
      { 'CH-1111': [[1500, 2], [2500, 8]], 'CH-2222': [[2000, 4], [3000, 3]] },
    ]);
    expect([...v]).toEqual([255, 5, 30, N, 43, 17, N, N, N, N, 255, N]);
    // inside the mask: NO_VALUE; outside: NO_DATA
    const inside = (bytes: Uint8Array) => [...bytes].map((b, i) => (grid.region[i] === NO_DATA ? b === NO_DATA : b === N));
    expect(inside(buildPastValues(grid, [{ 'CH-1111': [] }])).every(Boolean)).toBe(true);
    expect(inside(buildPastValues(grid, [])).every(Boolean)).toBe(true);
  });

  it('caps at 253 cm ("253 cm or more"; 254 and 255 are reserved)', () => {
    const v = buildPastValues(grid, [{ 'CH-1111': [[2000, 300]] }]);
    expect(v[1]).toBe(253);
    expect(v[0]).toBe(NO_DATA);
  });
});

describe('sumRegionValues', () => {
  it('sums SLF numbers per region over the windows, only at heights present in every window', () => {
    const r = sumRegionValues(
      [
        { start: D(9), end: D(10), regions: { A: [[1500, 3], [2500, 9]], B: [[2000, 1]], C: [[2000, 4]] } },
        { start: D(10), end: D(11), regions: { A: [[1500, 2], [2500, 4]], B: [[2500, 1]] } },
      ],
      { A: 'Alpha' },
    );
    expect(r).toEqual({ A: { name: 'Alpha', at: [[1500, 5], [2500, 13]] } }); // B: no common height, C: a day missing
  });
});

// ─────────────────────────── buildPastLayer against the (stubbed) live bulletin ───────────────────────────

describe('buildPastLayer', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function fresh(current: unknown, previous?: unknown) {
    vi.resetModules(); // the bulletin loader keeps an in-process memo per module instance
    const fetchMock = vi.fn(async (url: string) => {
      const prev = new URL(url).searchParams.get('activeAt');
      if (prev) return previous ? new Response(JSON.stringify(previous)) : new Response('nope', { status: 503 });
      return new Response(JSON.stringify(current));
    });
    vi.stubGlobal('fetch', fetchMock);
    const past = await import('@/lib/server/snowmap-past');
    const bulletin = await import('@/lib/server/bulletin');
    return { fetchMock, past, bulletin };
  }

  it('morning issue: both layers from the one bulletin fetch that /api/bulletin also uses', async () => {
    const { fetchMock, past, bulletin } = await fresh(morning12());
    const now = new Date('2026-12-12T07:30:00Z');
    const g24 = await past.buildPastLayer('past24', { now, grid: tinyGrid() });
    expect(g24).toMatchObject({
      layer: 'past24',
      w: 4,
      h: 3,
      bbox: [5.9, 45.78, 10.55, 47.86],
      unitCm: 1,
      from: D(11),
      to: D(12),
      partForecast: true,
      source: 'slf-bulletin',
    });
    expect(decode(g24.values)).toEqual([255, 0, 5, 3, 8, 2, 4, 4, N, 4, 255, N]);
    expect(g24.noValue).toBe(NO_VALUE);
    expect(g24.regions).toEqual({
      'CH-1111': { name: 'Alpha', at: [[1500, 2], [2500, 8]] },
      'CH-2222': { name: 'Beta', at: [[2000, 4], [3000, 3]] },
    });
    expect(Number.isFinite(Date.parse(g24.fetchedAt))).toBe(true);

    const g72 = await past.buildPastLayer('past72', { now, grid: tinyGrid() });
    expect([g72.from, g72.to, g72.partForecast]).toEqual([D(9), D(12), true]);
    expect(decode(g72.values)).toEqual([255, 5, 30, 55, 43, 17, 45, 34, N, 24, 255, N]);
    expect(g72.regions!['CH-1111'].at).toEqual([[1500, 17], [2500, 43]]);

    const summary = await bulletin.loadBulletin('en');
    expect(Object.keys(summary.regionToBulletin).sort()).toEqual(['CH-1111', 'CH-2222']);
    expect(Object.keys(summary)).not.toContain('newSnow'); // the public summary is unchanged
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://aws.slf.ch/api/bulletin/caaml/en/json');
    expect(init.cache).toBe('no-store');
  });

  it('only the morning issue at 17:30 (the 17:00 one not in yet): the layers say partly forecast', async () => {
    const { past } = await fresh(morning12());
    const now = new Date('2026-12-12T16:30:00Z');
    const g24 = await past.buildPastLayer('past24', { now, grid: tinyGrid() });
    expect([g24.from, g24.to, g24.partForecast]).toEqual([D(11), D(12), true]);
    const g72 = await past.buildPastLayer('past72', { now, grid: tinyGrid() });
    expect([g72.from, g72.to, g72.partForecast]).toEqual([D(9), D(12), true]);
  });

  it('17:00 issue: past24 alone; past72 fetches the previous issue once (activeAt, no-store) and merges', async () => {
    const { fetchMock, past } = await fresh(evening12(), morning12());
    const now = new Date('2026-12-12T16:30:00Z');
    const g24 = await past.buildPastLayer('past24', { now, grid: tinyGrid() });
    expect([g24.from, g24.to, g24.partForecast]).toEqual([D(11), D(12), false]);
    expect(decode(g24.values)).toEqual([255, 0, 6, 4, 9, 3, 5, 5, N, 5, 255, N]);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const g72 = await past.buildPastLayer('past72', { now, grid: tinyGrid() });
    expect([g72.from, g72.to, g72.partForecast]).toEqual([D(9), D(12), false]);
    expect(decode(g72.values)).toEqual([255, 6, 32, 57, 45, 19, 46, 35, N, 25, 255, N]);
    expect(g72.regions).toEqual({
      'CH-1111': { name: 'Alpha', at: [[1500, 19], [2500, 45]] },
      'CH-2222': { name: 'Beta', at: [[2000, 35], [3000, 57]] },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(new URL(url).origin + new URL(url).pathname).toBe('https://aws.slf.ch/api/bulletin/caaml/en/json');
    expect(new URL(url).searchParams.get('activeAt')).toBe('2026-12-12T15:59:00.000Z');
    expect(init.cache).toBe('no-store');

    await past.buildPastLayer('past72', { now, grid: tinyGrid() });
    expect(fetchMock).toHaveBeenCalledTimes(2); // both issues memoized
  });

  it('a region whose third day is missing in both issues is NO_VALUE (not a two-day sum, not "no snow")', async () => {
    const { past } = await fresh(evening12(), morning12({ betaWithout9: true }));
    const g72 = await past.buildPastLayer('past72', { now: new Date('2026-12-12T23:30:00Z'), grid: tinyGrid() });
    expect(decode(g72.values)).toEqual([255, 6, 32, N, 45, 19, N, N, N, N, 255, N]);
    expect(Object.keys(g72.regions!)).toEqual(['CH-1111']);
  });

  it('fails when the previous issue cannot be fetched, or SLF repeats the current one', async () => {
    const a = await fresh(evening12());
    await expect(a.past.buildPastLayer('past72', { now: new Date('2026-12-12T16:30:00Z'), grid: tinyGrid() })).rejects.toThrow(
      /HTTP 503/,
    );
    const b = await fresh(evening12(), evening12());
    await expect(b.past.buildPastLayer('past72', { now: new Date('2026-12-12T16:30:00Z'), grid: tinyGrid() })).rejects.toThrow(
      /previous bulletin/,
    );
  });

  it('remembers a transient failure of the previous issue (HTTP 5xx, timeout, network) for 2 min only', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.parse('2026-12-12T16:30:00Z'));
      const { fetchMock, past, bulletin } = await fresh(evening12()); // activeAt answers 503
      const build = () => past.buildPastLayer('past72', { now: new Date(Date.now()), grid: tinyGrid() });
      const previous = () => fetchMock.mock.calls.filter(([u]) => String(u).includes('activeAt')).length;
      expect(bulletin.PREVIOUS_ERROR_TTL_MS).toBe(2 * 60_000);
      await expect(build()).rejects.toThrow(/HTTP 503/);
      vi.setSystemTime(Date.parse('2026-12-12T16:31:30Z'));
      await expect(build()).rejects.toThrow(/HTTP 503/);
      expect(previous()).toBe(1);
      vi.setSystemTime(Date.parse('2026-12-12T16:32:01Z'));
      await expect(build()).rejects.toThrow(/HTTP 503/);
      expect(previous()).toBe(2);
      // SLF is back: past72 comes back with the next try
      fetchMock.mockImplementation(async (url: string) =>
        new Response(JSON.stringify(new URL(url).searchParams.get('activeAt') ? morning12() : evening12())),
      );
      vi.setSystemTime(Date.parse('2026-12-12T16:34:02Z'));
      const g72 = await build();
      expect([g72.from, g72.to]).toEqual([D(9), D(12)]);
      expect(previous()).toBe(3);

      // a timeout (network) is transient too
      const t = await fresh(evening12());
      t.fetchMock.mockImplementation(async (url: string) => {
        if (new URL(url).searchParams.get('activeAt')) throw new TypeError('fetch failed');
        return new Response(JSON.stringify(evening12()));
      });
      const buildT = () => t.past.buildPastLayer('past72', { now: new Date(Date.now()), grid: tinyGrid() });
      await expect(buildT()).rejects.toThrow(/unreachable/);
      vi.setSystemTime(Date.parse('2026-12-12T16:36:03Z'));
      await expect(buildT()).rejects.toThrow(/unreachable/);
      expect(t.fetchMock.mock.calls.filter(([u]) => String(u).includes('activeAt'))).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('remembers a failed previous issue for 15 min instead of downloading ≈2.2 MB on every rebuild', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.parse('2026-12-12T16:30:00Z'));
      const { fetchMock, past, bulletin } = await fresh(evening12(), evening12()); // activeAt answers with the current issue
      const build = () => past.buildPastLayer('past72', { now: new Date(Date.now()), grid: tinyGrid() });
      const previous = () => fetchMock.mock.calls.filter(([u]) => String(u).includes('activeAt')).length;
      await expect(build()).rejects.toThrow(bulletin.PreviousIssueMissingError);
      expect(bulletin.PREVIOUS_MISSING_TTL_MS).toBe(15 * 60_000);
      vi.setSystemTime(Date.parse('2026-12-12T16:40:00Z'));
      await expect(build()).rejects.toThrow(/previous bulletin/);
      expect(previous()).toBe(1);
      vi.setSystemTime(Date.parse('2026-12-12T16:46:00Z'));
      await expect(build()).rejects.toThrow(/previous bulletin/);
      expect(previous()).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a previous issue it got for the whole evening and night (it no longer changes)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.parse('2026-12-12T16:30:00Z'));
      const { fetchMock, past } = await fresh(evening12(), morning12());
      for (const t of ['2026-12-12T16:30:00Z', '2026-12-12T20:00:00Z', '2026-12-13T06:59:00Z']) {
        vi.setSystemTime(Date.parse(t));
        await past.buildPastLayer('past72', { now: new Date(t), grid: tinyGrid() });
      }
      expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('activeAt'))).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails when the bulletin has no new snow numbers', async () => {
    const raw = morning12();
    for (const b of raw.bulletins) (b.customData.CH as { weather: unknown[] }).weather = [];
    const { past } = await fresh(raw, { bulletins: [rawBulletin('2026-12-11T16:00:00Z', ALPHA, [])] });
    await expect(past.buildPastLayer('past24', { now: new Date('2026-12-12T07:30:00Z'), grid: tinyGrid() })).rejects.toThrow(
      /not available/,
    );
  });
});
