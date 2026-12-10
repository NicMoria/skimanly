/**
 * Your own version of a tour (turn around before the top) is rated on its own. It must never look safer than the
 * terrain it covers: every rule here can only make a verdict more cautious than rating the bare slice.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { compactBulletin } from '@/lib/bulletin';
import { rateTrack } from '@/lib/risk';
import {
  MIN_CUT_M,
  TURN_PAD_M,
  clampTurn,
  cutFromTurn,
  cutRange,
  minTurnIndex,
  rateCut,
  ratedRange,
  sliceDetail,
  travelledDetail,
  turnaroundText,
} from '@/lib/trim';
import type { RiskClass, TourDetail, TourIndexFile, TourLinesFile } from '@/lib/types';
import { loadFixture } from './helpers';
import { gpxFileName, tourToGpx } from '@/lib/gpx';

const read = <T,>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
const full = read<TourIndexFile>('src/data/tours-index.full.json');
const lines = read<TourLinesFile>('public/data/tour-lines.json');
const detailOf = (id: string) => read<TourDetail>(`public/data/tours/${id}.json`);
const RANK: Record<RiskClass, number> = { green: 0, orange: 1, red: 2, unknown: 3 };

/** A straight synthetic track: n samples, 30 m apart. */
function synth(n: number): Pick<TourDetail, 'd'> {
  return { d: Array.from({ length: n }, (_, i) => i * 30) };
}

describe('cut geometry', () => {
  it('no cut, or a turnaround at the top, is the full tour', () => {
    const t = synth(100);
    expect(cutRange(t, null)).toBeNull();
    expect(cutRange(t, {})).toBeNull();
    expect(cutRange(t, { b: 99 * 30 })).toBeNull();
    expect(cutRange(t, { b: 99 * 30 + 500 })).toBeNull();
  });

  it('always starts at the tour start and keeps at least MIN_CUT_M', () => {
    const t = synth(100);
    expect(cutRange(t, { b: 1500 })).toEqual([0, 50]);
    const r = cutRange(t, { b: 30 })!;
    expect(r[0]).toBe(0);
    expect(t.d[r[1]]).toBeGreaterThanOrEqual(MIN_CUT_M);
    // an old stored later start ({a, b}) is ignored: the route is rated from the start
    expect(cutRange(t, { a: 900, b: 1500 } as never)).toEqual([0, 50]);
  });

  it('a track shorter than MIN_CUT_M cannot be cut', () => {
    expect(cutRange(synth(5), { b: 60 })).toBeNull();
    expect(clampTurn(synth(5).d, 2)).toBe(4);
  });

  it('editor clamp keeps the minimum length and stays on the track', () => {
    const d = synth(100).d;
    expect(clampTurn(d, 3)).toBe(minTurnIndex(d));
    expect(d[minTurnIndex(d)]).toBeGreaterThanOrEqual(MIN_CUT_M);
    expect(clampTurn(d, 60)).toBe(60);
    expect(clampTurn(d, 500)).toBe(99);
    expect(clampTurn(d, Number.NaN)).toBe(99);
  });

  it('round-trips through stored metres', () => {
    const t = synth(200);
    const cut = cutFromTurn(t, 150)!;
    expect(cut).toEqual({ b: 4500 });
    expect(cutRange(t, cut)).toEqual([0, 150]);
    expect(cutFromTurn(t, 199)).toBeNull();
  });

  it('rates past the turnaround', () => {
    const t = synth(100);
    const [p0, p1] = ratedRange(t, [0, 50]);
    expect(p0).toBe(0);
    expect(t.d[p1] - t.d[50]).toBeGreaterThan(0);
    expect(t.d[p1] - t.d[50]).toBeLessThanOrEqual(Math.max(TURN_PAD_M, 30));
    expect(ratedRange(t, [0, 99])).toEqual([0, 99]);
  });
});

describe('rating your version of a tour (real tracks, bundled bulletins)', () => {
  const ids = full.tours.filter((_, i) => i % 9 === 0).map((t) => t.id);

  for (const fx of ['slf-2026-12-09-en.json', 'slf-2025-04-10-en.json']) {
    const b = compactBulletin(loadFixture(fx), 'en', '2026-12-09T12:00:00Z');

    it(`turning around at or just below a red sample is never Favourable (${fx})`, () => {
      const bad: string[] = [];
      let checked = 0;
      for (const id of ids) {
        const detail = detailOf(id);
        const fullTrack = rateTrack(detail, full.regions, b);
        const r = fullTrack.samples.indexOf('red');
        if (r < 0) continue;
        for (const turn of [r, r - 1]) {
          if (turn < 1 || detail.d[turn] < MIN_CUT_M) continue;
          const res = rateCut(detail, { b: detail.d[turn] }, full.regions, b);
          if (!res) continue;
          checked++;
          if (res.risk.cls === 'green') bad.push(`${id}@${turn}`);
        }
      }
      expect(checked).toBeGreaterThan(20);
      expect(bad).toEqual([]);
    });

    it(`your route is never Favourable where part of it is not covered (${fx})`, () => {
      const bad: string[] = [];
      for (const id of ids) {
        const detail = detailOf(id);
        const n = detail.d.length;
        for (const k of [0.25, 0.5, 0.75]) {
          const res = rateCut(detail, { b: detail.d[Math.floor((n - 1) * k)] }, full.regions, b);
          if (!res || res.risk.cls !== 'green') continue;
          const [p0, p1] = ratedRange(detail, res.range);
          const part = sliceDetail(detail, p0, p1, res.range[1]);
          if (rateTrack(part, full.regions, b).samples.includes('unknown')) bad.push(id);
        }
      }
      expect(bad).toEqual([]);
    });

    it(`a "No verdict" for your route never keeps a green "fits today's level" line (${fx})`, () => {
      // tours and network sections; sn-4183 at half way was the case found in review (2026-12-09)
      const sample = [...ids, ...lines.sections.filter((_, i) => i % 5 === 0).map((s) => s.id), 'sn-4183', 'sn-3434'];
      const bad: string[] = [];
      let uncovered = 0;
      for (const id of sample) {
        const detail = detailOf(id);
        const n = detail.d.length;
        for (const k of [0.3, 0.5, 0.7]) {
          const res = rateCut(detail, { b: detail.d[Math.floor((n - 1) * k)] }, full.regions, b);
          if (!res || res.risk.cls !== 'unknown') continue;
          if (res.risk.uncovered) uncovered++;
          if (res.risk.reasons.some((r) => r.severity === 'green')) bad.push(`${id}@${k}`);
          if (res.track.risk !== res.risk) bad.push(`${id}@${k}: track risk differs`);
        }
      }
      expect(uncovered).toBeGreaterThan(0);
      expect(bad).toEqual([]);
    });

    it(`your route is never rated better than the same slice without the safety rules (${fx})`, () => {
      const bad: string[] = [];
      for (const id of ids.slice(0, 120)) {
        const detail = detailOf(id);
        const n = detail.d.length;
        const res = rateCut(detail, { b: detail.d[Math.floor((n - 1) * 0.6)] }, full.regions, b);
        if (!res) continue;
        const bare = rateTrack(sliceDetail(detail, res.range[0], res.range[1], res.range[1]), full.regions, b).risk.cls;
        // 'unknown' (no verdict) counts as the most cautious answer
        if (RANK[res.risk.cls] < RANK[bare] && !(bare === 'unknown')) bad.push(`${id}: ${res.risk.cls} < ${bare}`);
        if (bare === 'unknown' && res.risk.cls === 'green') bad.push(`${id}: green where the bare slice has no verdict`);
      }
      expect(bad).toEqual([]);
    });
  }

  it('maps the rating back onto the full track: your part coloured, the rest unknown', () => {
    const b = compactBulletin(loadFixture('slf-2026-12-09-en.json'), 'en', '2026-12-09T12:00:00Z');
    const detail = detailOf(ids[3]);
    const n = detail.d.length;
    const res = rateCut(detail, { b: detail.d[Math.floor(n * 0.7)] }, full.regions, b)!;
    expect(res.track.samples).toHaveLength(n);
    expect(res.track.core).toHaveLength(n);
    const [i0, i1] = res.range;
    expect(i0).toBe(0);
    expect(res.track.samples.slice(i1 + 1).every((c) => c === 'unknown')).toBe(true);
    expect(res.top).toBe(Math.round(detail.el[i1]));
    expect(res.km).toBeCloseTo((detail.d[i1] - detail.d[i0]) / 1000, 0);
  });

  it('the GPX part holds only the travelled samples, labelled as your turnaround', () => {
    const detail = detailOf(ids[5]);
    const n = detail.d.length;
    const i1 = Math.floor(n / 2);
    const part = travelledDetail(detail, [0, i1]);
    expect(part.lat).toHaveLength(i1 + 1);
    expect(part.d[0]).toBe(0);
    expect(part.summit.lat).toBe(detail.lat[i1]);
    const top = Math.round(detail.el[i1]);
    // never the summit's name, the full tour's ascent or its time at your turnaround
    expect(part.summit.label).toBe(`Turn around (${top} m)`);
    expect(part.route).toContain(`turn around at ${top} m`);
    expect(part.time).toBe('');
    expect(part.gain).toBeLessThanOrEqual(detail.gain + 10);
    let rise = 0;
    for (let i = 1; i <= i1; i++) rise += Math.max(0, detail.el[i] - detail.el[i - 1]);
    expect(part.gain).toBe(Math.round(rise / 10) * 10);
    expect(part.start).toEqual({ ...detail.start, lat: detail.lat[0], lon: detail.lon[0], el: detail.el[0] });
    expect(travelledDetail(detail, null)).toBe(detail);
    // the file: a turnaround waypoint (not a summit), the name keeps "turn around at X m" even for long titles
    const gpx = tourToGpx(part, { turnaround: true });
    expect(gpx).toContain(`<name>Turn around (${top} m)</name>`);
    expect(gpx).not.toContain('<sym>Summit</sym>');
    expect(gpx).toContain('<type>turnaround</type>');
    const long = { ...detail, name: 'A'.repeat(70), route: 'Über den sehr langen Rücken mit Variante' };
    expect(gpxFileName(long, turnaroundText(1814.4))).toMatch(/-turn-around-at-1814-m\.gpx$/);
    expect(gpxFileName(detail)).not.toContain('turn-around');
  });
});
