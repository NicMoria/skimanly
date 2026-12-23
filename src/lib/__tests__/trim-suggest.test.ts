/**
 * One-tap "turn around before the red part" (suggestTurn). It is only a shorter route rated by the same engine as
 * any turnaround you pick yourself: it must never rate a red sample as part of your route, never suggest a route
 * with no verdict, and using it must give exactly the rating it showed. The full tour's verdict never changes.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { compactBulletin } from '@/lib/bulletin';
import { gradeSlopeCap, rateTrack, redAbove } from '@/lib/risk';
import {
  MIN_CUT_M,
  SUGGEST_BACK_M,
  SUGGEST_MIN_CLIMB_M,
  SUGGEST_MIN_DROP_M,
  SUGGEST_STEP_M,
  cutFromTurn,
  cutRange,
  rateCut,
  ratedRange,
  sliceDetail,
  suggestTurn,
  type TurnSuggestion,
} from '@/lib/trim';
import type { BulletinSummary, SlopeClass, TourDetail, TourIndexFile, TourLinesFile } from '@/lib/types';
import { REGION, loadFixture, mkBulletin } from './helpers';
import { climbTrack as track } from './suggest-fixtures';

const read = <T,>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
const full = read<TourIndexFile>('src/data/tours-index.full.json');
const lines = read<TourLinesFile>('public/data/tour-lines.json');
const detailOf = (id: string) => read<TourDetail>(`public/data/tours/${id}.json`);

/** Last sample at or before distance m. */
const lastAtOrBefore = (d: readonly number[], m: number) => {
  let i = 0;
  while (i + 1 < d.length && d[i + 1] <= m) i++;
  return i;
};

/** Every rule a suggestion must keep; returns what is wrong (empty = fine). */
function check(detail: TourDetail, regions: string[], b: BulletinSummary, s: TurnSuggestion): string[] {
  const bad: string[] = [];
  const t = rateTrack(detail, regions, b);
  const r = t.samples.indexOf('red');
  const { d, el } = detail;
  if (t.risk.cls !== 'red' && t.risk.cls !== 'orange') bad.push(`full route is ${t.risk.cls}`);
  if (s.firstRed !== r) bad.push(`firstRed ${s.firstRed} != ${r}`);
  if (!(s.turn < r)) bad.push(`turn ${s.turn} not before red ${r}`);
  if (!(d[r] - d[s.turn] >= SUGGEST_BACK_M)) bad.push(`turn only ${d[r] - d[s.turn]} m before red`);
  if (s.rating.risk.cls !== 'green' && s.rating.risk.cls !== 'orange') bad.push(`suggested route is ${s.rating.risk.cls}`);
  // what is rated (padding included) holds no red: on the full route, in the cut's own rating, in the bare slice
  const [p0, p1] = ratedRange(detail, [0, s.turn]);
  if (t.samples.slice(0, p1 + 1).includes('red')) bad.push('red on the full route inside the rated range');
  if (s.rating.track.samples.includes('red')) bad.push('red in the suggested route');
  if (rateTrack(sliceDetail(detail, p0, p1, s.turn), regions, b).samples.includes('red')) bad.push('red in the rated slice');
  // never at the foot of the red part: well below where it starts, no ground as steep as it on or near the track
  const top = Math.max(...el.slice(s.turn, p1 + 1));
  if (!(el[r] - top >= SUGGEST_MIN_DROP_M)) bad.push(`only ${Math.round(el[r] - top)} m below the red part`);
  const cap = gradeSlopeCap(detail.difficulty);
  const redSc = Math.min(...t.samples.flatMap((c, i) => (c === 'red' ? [Math.min(detail.sc[i], cap)] : [])));
  for (let i = s.turn; i <= p1; i++)
    if (Math.max(detail.sc[i], detail.nc[i]) >= redSc) bad.push(`ground as steep as the red part at ${i}`);
  // never right below a slope that is red today, and never "No verdict" but for the warning about such a slope (rule 5d)
  const under = redAbove(detail, regions, b);
  for (let i = s.turn; i <= p1; i++) if (under(i)) bad.push(`right below a red slope at ${i}`);
  if (rateCut({ ...detail, up: detail.el.map(() => 0) }, cutFromTurn(detail, s.turn), regions, b)?.risk.cls === 'unknown') bad.push('no level today on part of the way');
  // worth doing
  const low = Math.min(...el.slice(0, s.turn + 1));
  if (!(el[s.turn] - low >= SUGGEST_MIN_CLIMB_M)) bad.push(`climbs only ${el[s.turn] - low} m`);
  if (!(d[s.turn] >= MIN_CUT_M)) bad.push('shorter than MIN_CUT_M');
  // "Use" stores the cut exactly as the editor does; the app re-derives range and rating from it
  const cut = cutFromTurn(detail, s.turn);
  const range = cutRange(detail, cut);
  if (!range || range[0] !== 0 || range[1] !== s.turn) bad.push(`stored cut gives range ${range}`);
  if (JSON.stringify(rateCut(detail, cut, regions, b)) !== JSON.stringify(s.rating)) bad.push('rating differs once used');
  if (range && JSON.stringify(rateCut(detail, { b: d[range[1]] }, regions, b)) !== JSON.stringify(s.rating))
    bad.push('the app would rate the used cut differently');
  return bad;
}

describe('suggestTurn on real tracks with the bundled bulletins', () => {
  const ids = full.tours.filter((_, i) => i % 4 === 0).map((t) => t.id);

  for (const fx of ['slf-2026-12-09-en.json', 'slf-2025-04-10-en.json']) {
    const b = compactBulletin(loadFixture(fx), 'en', '2026-12-09T12:00:00Z');

    it(`every suggestion keeps the rules; none without red on the full route (${fx})`, () => {
      const bad: string[] = [];
      let withRed = 0;
      let found = 0;
      let steppedBack = 0;
      for (const id of ids) {
        const detail = detailOf(id);
        const t = rateTrack(detail, full.regions, b);
        const s = suggestTurn(detail, full.regions, b);
        const r = t.samples.indexOf('red');
        if (r < 0) {
          if (s) bad.push(`${id}: suggested without a red sample (${t.risk.cls})`);
          continue;
        }
        withRed++;
        if (!s) continue;
        found++;
        for (const e of check(detail, full.regions, b, s)) bad.push(`${id}: ${e}`);
        // the highest qualifying turnaround: never above the first try, and every try above it breaks a rule
        const first = lastAtOrBefore(detail.d, detail.d[r] - SUGGEST_BACK_M);
        if (s.turn > first) bad.push(`${id}: turn ${s.turn} above the first try ${first}`);
        for (let k = 0; ; k++) {
          const i = lastAtOrBefore(detail.d, detail.d[r] - SUGGEST_BACK_M - k * SUGGEST_STEP_M);
          if (i <= s.turn) break;
          const rating = rateCut(detail, cutFromTurn(detail, i), full.regions, b);
          if (rating && !check(detail, full.regions, b, { turn: i, rating, firstRed: r }).length)
            bad.push(`${id}: the higher try ${i} keeps every rule`);
        }
        if (s.turn < first) steppedBack++;
      }
      expect(withRed).toBeGreaterThan(20);
      expect(found).toBeGreaterThan(10);
      expect(steppedBack).toBeGreaterThan(0);
      expect(bad).toEqual([]);
    });

    it(`never for a network section, even where its line would have one (${fx})`, () => {
      let gated = 0;
      for (const sec of lines.sections.filter((_, i) => i % 3 === 0)) {
        const detail = detailOf(sec.id);
        expect(suggestTurn(detail, full.regions, b)).toBeNull();
        if (suggestTurn({ ...detail, id: `st-as-${sec.id}` }, full.regions, b)) gated++;
      }
      // the gate is what stops it, not the terrain
      expect(gated).toBeGreaterThan(0);
    });
  }

  it('never right at the foot of the red part (review: st-1343 suggested 3288 m with red from 3277 m)', () => {
    const b = compactBulletin(loadFixture('slf-2025-04-10-en.json'), 'en', '2026-12-09T12:00:00Z');
    const gaps: number[] = [];
    for (const id of ['st-1343', 'st-746', 'st-1183', 'st-1223', ...ids]) {
      const detail = detailOf(id);
      const s = suggestTurn(detail, full.regions, b);
      if (!s) continue;
      expect(check(detail, full.regions, b, s), id).toEqual([]);
      gaps.push(detail.el[s.firstRed] - detail.el[s.turn]);
    }
    expect(gaps.length).toBeGreaterThan(20);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(SUGGEST_MIN_DROP_M);
    // the reported one: no longer 11 m above the red part's start (3288 m vs 3277 m), but over 100 m below it
    const st1343 = detailOf('st-1343');
    const s = suggestTurn(st1343, full.regions, b)!;
    expect(s).not.toBeNull();
    expect(st1343.el[s.firstRed] - st1343.el[s.turn]).toBeGreaterThan(100);
  });

  it('the red part’s steepness is the class the engine rated it at (review: st-2526, grade S, 45–50° next to it)', () => {
    const b = compactBulletin(loadFixture('slf-2025-04-10-en.json'), 'en', '2026-12-09T12:00:00Z');
    const det = detailOf('st-2526');
    const s = suggestTurn(det, full.regions, b);
    if (s) {
      expect(check(det, full.regions, b, s)).toEqual([]);
      const [, p1] = ratedRange(det, [0, s.turn]);
      for (let i = s.turn; i <= p1; i++) expect(Math.max(det.sc[i], det.nc[i])).toBeLessThan(gradeSlopeCap(det.difficulty));
    }
  });

  it('the suggestion is pure: same inputs, same answer, and the full track is left alone', () => {
    const b = compactBulletin(loadFixture('slf-2025-04-10-en.json'), 'en', '2026-12-09T12:00:00Z');
    const id = ids.find((x) => suggestTurn(detailOf(x), full.regions, b))!;
    const detail = detailOf(id);
    const before = JSON.stringify(detail);
    const a = suggestTurn(detail, full.regions, b);
    expect(JSON.stringify(suggestTurn(detail, full.regions, b))).toBe(JSON.stringify(a));
    expect(JSON.stringify(detail)).toBe(before);
  });
});

// ─────────────── synthetic tracks: the edge cases, one at a time ───────────────

// Level 3, wind slab N–NE above 2000 m: 35°+ (class 2) in the core zone is red, gentle terrain is green.
const B3 = mkBulletin({ level: 3 });
const REGIONS = [REGION];
const steepFrom = (k: number) => (i: number): SlopeClass => (i >= k ? 2 : 0);

describe('suggestTurn on synthetic tracks', () => {
  it('turns around just before the red part, with its own verdict, and the full verdict stays Not today', () => {
    const detail = track({ steep: steepFrom(60) });
    const fullTrack = rateTrack(detail, REGIONS, B3);
    expect(fullTrack.risk.cls).toBe('red');
    expect(fullTrack.samples.indexOf('red')).toBe(60);
    const s = suggestTurn(detail, REGIONS, B3)!;
    expect(s).not.toBeNull();
    expect(s.firstRed).toBe(60);
    // The red part starts at 2700 m. Tries: 1700 m along → sample 56 (padding up to 58, 2670 m: only 30 m below it),
    // 1650 m → 55 (padding to 2655 m: 45 m), 1600 m → 53 (2595 m, padding to 2625 m: 75 m below). Each of the
    // first two rates Favourable on its own, but sits at the foot of the red part.
    expect(rateCut(detail, cutFromTurn(detail, 56), REGIONS, B3)!.risk.cls).toBe('green');
    expect(s.turn).toBe(53);
    expect(s.rating.risk.cls).toBe('green');
    expect(s.rating.top).toBe(1800 + 53 * 15);
    expect(detail.el[60] - detail.el[55]).toBeGreaterThanOrEqual(SUGGEST_MIN_DROP_M);
    expect(check(detail, REGIONS, B3, s)).toEqual([]);
    // the full route's own rating is untouched
    expect(rateTrack(detail, REGIONS, B3).risk.cls).toBe('red');
  });

  it('also when a few red spots make the full route Be careful', () => {
    const detail = track({ steep: (i) => (i === 60 ? 2 : 0) });
    const t = rateTrack(detail, REGIONS, B3);
    expect(t.risk.cls).toBe('orange');
    const s = suggestTurn(detail, REGIONS, B3)!;
    expect(s.turn).toBe(53);
    expect(s.rating.risk.cls).toBe('green');
    expect(check(detail, REGIONS, B3, s)).toEqual([]);
  });

  it('may suggest a Be careful route, never one that is red', () => {
    // 30–35° (class 1) below the red part: orange in the core zone
    const detail = track({ steep: (i) => (i >= 60 ? 2 : i >= 20 ? 1 : 0) });
    const s = suggestTurn(detail, REGIONS, B3)!;
    expect(s.rating.risk.cls).toBe('orange');
    expect(check(detail, REGIONS, B3, s)).toEqual([]);
  });

  it('nothing to suggest when the full route has no red, or no verdict', () => {
    expect(suggestTurn(track({ steep: () => 0 }), REGIONS, B3)).toBeNull();
    expect(suggestTurn(track({ steep: (i) => (i >= 20 ? 1 : 0) }), REGIONS, B3)).toBeNull(); // orange, no red sample
    expect(suggestTurn(track({ steep: steepFrom(60) }), REGIONS, null)).toBeNull();
    // the bulletin doesn't rate the track's region: the full route has no verdict
    expect(suggestTurn(track({ steep: steepFrom(60) }), ['CH-ELSEWHERE'], B3)).toBeNull();
  });

  it('gives up when the turnaround would climb too little or be too short', () => {
    // red from 360 m along: the first try (260 m) would be shorter than MIN_CUT_M
    const early = track({ steep: steepFrom(12), el0: 2100 });
    expect(rateTrack(early, REGIONS, B3).samples.indexOf('red')).toBe(12);
    expect(suggestTurn(early, REGIONS, B3)).toBeNull();
    // 5 m per sample: turning around before the red part (sample 40) climbs < SUGGEST_MIN_CLIMB_M
    const flat = track({ steep: steepFrom(40), rise: 5, el0: 2100 });
    expect(rateTrack(flat, REGIONS, B3).samples.indexOf('red')).toBe(40);
    expect(suggestTurn(flat, REGIONS, B3)).toBeNull();
    // the same with more climb before the red part does get one
    expect(suggestTurn(track({ steep: steepFrom(40), rise: 15, el0: 2100 }), REGIONS, B3)).not.toBeNull();
  });

  it('climb is counted from the lowest point before the turnaround (a start from a lift above the valley)', () => {
    // descends 300 m first, then climbs: net from the start is under 200 m, the climb itself is not
    const base = track({ steep: steepFrom(60) });
    const el = base.el.map((_, i) => (i < 20 ? 2400 - i * 15 : 2100 + (i - 20) * 8));
    const detail = { ...base, el };
    const s = suggestTurn(detail, REGIONS, B3)!;
    // 2100 → 2348 m at sample 51 (the first try at least SUGGEST_MIN_DROP_M below the red part at 2420 m): 248 m
    // of climb, even though it ends below the start
    expect(s.turn).toBe(51);
    expect(el[s.turn] - el[0]).toBeLessThan(0);
    expect(check(detail, REGIONS, B3, s)).toEqual([]);
  });

  it('never next to ground as steep as the red part, even where the engine ignores it (level 2)', () => {
    // Level 2: 40°+ (class 3) in the core zone is red; steep ground beside the track doesn't count (nearFrom never).
    // 50°+ (class 5) beside the track from sample 40 up to the red part: the foot of the red slope.
    const B2 = mkBulletin({ level: 2 });
    const base = track({ steep: (i): SlopeClass => (i >= 60 ? 3 : 0) });
    const beside = { up: base.el.map(() => 0), up100: base.el.map(() => 0) }; // … not above it
    const detail = { ...base, ...beside, nc: base.nc.map((c, i) => (i >= 40 ? 5 : c) as SlopeClass) };
    expect(rateTrack(detail, REGIONS, B2).samples.indexOf('red')).toBe(60);
    // the engine alone would rate a turnaround in there Favourable
    expect(rateCut(detail, cutFromTurn(detail, 53), REGIONS, B2)!.risk.cls).toBe('green');
    const s = suggestTurn(detail, REGIONS, B2)!;
    expect(s).not.toBeNull();
    const [, p1] = ratedRange(detail, [0, s.turn]);
    expect(p1).toBeLessThan(40);
    expect(check(detail, REGIONS, B2, s)).toEqual([]);
    // steep ground beside the whole climb: nothing to suggest
    const allSteep = { ...base, ...beside, nc: base.nc.map(() => 5 as SlopeClass) };
    expect(suggestTurn(allSteep, REGIONS, B2)).toBeNull();
    // gentler than the red part beside the track (35–40°, class 2) doesn't push it back
    const gentler = { ...base, ...beside, nc: base.nc.map((c, i) => (i >= 40 ? Math.max(c, 2) : c) as SlopeClass) };
    expect(suggestTurn(gentler, REGIONS, B2)!.turn).toBe(53);
  });

  it('level 5: every turnaround is red, so no suggestion', () => {
    expect(suggestTurn(track({ steep: steepFrom(60) }), REGIONS, mkBulletin({ level: 5 }))).toBeNull();
  });

  it('never a route with no verdict: part of the way up not covered by the bulletin', () => {
    const regions = [REGION, 'CH-NOBULLETIN'];
    // samples 10–19 lie in a region the bulletin doesn't rate: every turnaround above them has a gap
    const detail = track({ steep: steepFrom(60), ri: (i) => (i >= 10 && i < 20 ? 1 : 0) });
    expect(rateTrack(detail, regions, B3).risk.cls).toBe('red');
    expect(rateCut(detail, cutFromTurn(detail, 56), regions, B3)!.risk.cls).toBe('unknown');
    expect(suggestTurn(detail, regions, B3)).toBeNull();
  });

  it('steps further back while the place it would turn around has no verdict', () => {
    const regions = [REGION, 'CH-NOBULLETIN'];
    // the turnaround's own region (samples 50–59) has no bulletin: those cuts have no verdict
    const detail = track({ steep: steepFrom(60), ri: (i) => (i >= 50 && i < 60 ? 1 : 0) });
    const s = suggestTurn(detail, regions, B3)!;
    expect(s).not.toBeNull();
    expect(s.turn).toBeLessThan(50);
    expect(s.rating.risk.cls).toBe('green');
    expect(check(detail, regions, B3, s)).toEqual([]);
  });

  it('on a coarse track the padding past the turnaround never reaches the red part', () => {
    // 150 m between samples: the sample just before the red one would put the red sample in the padding
    const detail = track({ n: 30, step: 150, rise: 60, el0: 1500, steep: steepFrom(20) });
    expect(rateTrack(detail, REGIONS, B3).samples.indexOf('red')).toBe(20);
    const s = suggestTurn(detail, REGIONS, B3)!;
    expect(s.turn).toBe(18);
    const [, p1] = ratedRange(detail, [0, s.turn]);
    expect(p1).toBeLessThan(20);
    expect(check(detail, REGIONS, B3, s)).toEqual([]);
  });

  it('steps back SUGGEST_STEP_M at a time', () => {
    // samples 56–59 lie in a region the bulletin doesn't rate. First try 1700 m → sample 56: no verdict. Second
    // 1650 m → 55, but its padding (56, 57) has a gap: no verdict. Third 1600 m → 53: padding 54, 55, Favourable.
    const regions = [REGION, 'CH-NOBULLETIN'];
    const detail = track({ steep: steepFrom(60), ri: (i) => (i >= 56 && i < 60 ? 1 : 0) });
    expect(rateTrack(detail, regions, B3).samples.indexOf('red')).toBe(60);
    const s = suggestTurn(detail, regions, B3)!;
    expect(s.turn).toBe(lastAtOrBefore(detail.d, detail.d[60] - SUGGEST_BACK_M - 2 * SUGGEST_STEP_M));
    expect(s.turn).toBe(53);
    expect(check(detail, regions, B3, s)).toEqual([]);
  });

  it('never for a network section', () => {
    expect(suggestTurn(track({ steep: steepFrom(60), id: 'sn-1234' }), REGIONS, B3)).toBeNull();
    expect(suggestTurn(track({ steep: steepFrom(60), id: 'st-1234' }), REGIONS, B3)).not.toBeNull();
  });
});
