/**
 * "Be careful up to 2535 m": a Not today tour whose only red part is the top shows as Be careful, always together with
 * the height it holds for. It must never lose that height: without it (old copy of the app, unreadable route file,
 * out-of-date bulletin) the tour stays Not today. And the height is exactly the turnaround the tour page suggests.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { compactBulletin } from '@/lib/bulletin';
import { rateTrack } from '@/lib/risk';
import { computeRatings } from '@/lib/server/ratings';
import { SUMMIT_ONLY_MIN_SHARE, carefulUpTo, suggestTurn } from '@/lib/trim';
import type { SlopeClass, TourDetail, TourIndexFile, TourRatings } from '@/lib/types';
import { shownVerdicts } from '@/lib/verdict';
import { REGION, loadFixture, mkBulletin } from './helpers';
import { climbTrack } from './suggest-fixtures';

const full = JSON.parse(readFileSync('src/data/tours-index.full.json', 'utf8')) as TourIndexFile;
const detailOf = (id: string) => JSON.parse(readFileSync(`public/data/tours/${id}.json`, 'utf8')) as TourDetail;
const B3 = mkBulletin({ level: 3 });
/** 80 samples from 1800 to 2985 m, too steep (red at level 3) from sample `i0` up. */
const steepFrom = (i0: number, i1 = 999) => climbTrack({ steep: (i): SlopeClass => (i >= i0 && i <= i1 ? 2 : 0) });
const upTo = (d: TourDetail, b = B3) => carefulUpTo(d, rateTrack(d, [REGION], b).risk, suggestTurn(d, [REGION], b));

describe('carefulUpTo', () => {
  it('gives the turnaround height when only the top is red', () => {
    const d = steepFrom(70);
    const s = suggestTurn(d, [REGION], B3)!;
    expect(rateTrack(d, [REGION], B3).risk.cls).toBe('red');
    expect(upTo(d)).toBe(s.rating.top);
  });

  it('needs at least two thirds of the climb below the red part', () => {
    expect(SUMMIT_ONLY_MIN_SHARE).toBeCloseTo(2 / 3);
    for (let i0 = 30; i0 < 78; i0++) {
      const d = steepFrom(i0);
      const s = suggestTurn(d, [REGION], B3);
      const share = s ? (d.el[s.turn] - d.el[0]) / (Math.max(...d.el) - d.el[0]) : 0;
      if (rateTrack(d, [REGION], B3).risk.cls === 'red') expect(upTo(d) != null, `red from ${i0}`).toBe(share >= 2 / 3);
    }
    expect(upTo(steepFrom(40))).toBeNull();
    expect(upTo(steepFrom(40, 45))).toBeNull(); // red half-way, gentle above: not "only the top"
  });

  it('is for Not today tours with a turnaround only', () => {
    const s = suggestTurn(steepFrom(70), [REGION], B3);
    for (const cls of ['green', 'orange', 'unknown'] as const) expect(carefulUpTo(steepFrom(70), { cls, level: 3 }, s)).toBeNull();
    expect(carefulUpTo(steepFrom(70), { cls: 'red', level: 3 }, null)).toBeNull();
  });

  it('not at level 4: too few accidents to test it on, so the tour stays Not today', () => {
    const b4 = mkBulletin({ level: 4 });
    const d = steepFrom(70);
    expect(rateTrack(d, [REGION], b4).risk).toMatchObject({ cls: 'red', level: 4 });
    expect(suggestTurn(d, [REGION], b4)).not.toBeNull(); // the page still offers the turnaround
    expect(upTo(d, b4)).toBeNull();
  });
});

describe('computeRatings', () => {
  const b = mkBulletin({
    level: 3,
    regions: full.regions,
    problems: [{ type: 'persistent_weak_layers', aspects: ['N', 'NE', 'E', 'SE', 'SW', 'W', 'NW'], period: 'all_day', lo: 2000 }],
  });

  it('Poncione Cavagnolo: the verdict stays red in the data, with the height up to which it is Be careful', () => {
    const r = computeRatings(full, b, detailOf);
    expect(r.ratings['st-107']).toBe('red');
    expect(r.upTo!['st-107']).toBe(suggestTurn(detailOf('st-107'), full.regions, b)!.rating.top);
    expect(r.upTo!['st-107']).toBeGreaterThan(2450);
  });

  it('agrees with the tour page on every tour of a real day, and only ever names red tours', () => {
    const day = compactBulletin(loadFixture('slf-2026-12-09-en.json'), 'en', '2026-12-09T17:00:00Z');
    const r = computeRatings(full, day, detailOf);
    let red = 0;
    for (const t of full.tours) {
      if (r.ratings[t.id] !== 'red') {
        expect(r.upTo![t.id]).toBeUndefined();
        continue;
      }
      red++;
      const d = detailOf(t.id);
      const page = carefulUpTo(d, rateTrack(d, full.regions, day).risk, suggestTurn(d, full.regions, day));
      expect(r.upTo![t.id] ?? null, t.id).toBe(page);
    }
    expect(red).toBeGreaterThan(50);
    expect(Object.keys(r.upTo!).length).toBeGreaterThan(10);
  });

  it('a route file that can’t be read leaves the tour Not today', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = computeRatings(full, b, () => {
      throw new Error('ENOENT');
    });
    expect(r.ratings['st-107']).toBe('red');
    expect(r.upTo).toEqual({});
    expect(err).toHaveBeenCalledTimes(1); // said once, not a thousand times
    err.mockRestore();
    expect(computeRatings(full, b).upTo).toEqual({});
  });
});

describe('shownVerdicts', () => {
  const data = { ratings: { a: 'red', b: 'red', c: 'green', d: 'unknown' }, upTo: { a: 2535, c: 2000, d: 2000 } } as unknown as TourRatings;

  it('shows a red tour with a height as Be careful, and nothing else differently', () => {
    const v = shownVerdicts(data, true);
    expect(v.ratings).toEqual({ a: 'orange', b: 'red', c: 'green', d: 'unknown' });
    expect(v.upTo).toEqual({ a: 2535 });
    expect(data.ratings.a).toBe('red'); // the loaded data stays as it is
  });

  it('keeps Not today with an out-of-date bulletin, or from a server without heights', () => {
    expect(shownVerdicts(data, false)).toEqual({ ratings: data.ratings, upTo: {} });
    expect(shownVerdicts({ ratings: data.ratings } as TourRatings, true)).toEqual({ ratings: data.ratings, upTo: {} });
  });
});
