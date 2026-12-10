import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compactBulletin } from '@/lib/bulletin';
import { fingerprintFromDetail, rateTrack, summitRegionIdx } from '@/lib/risk';
import type { BulletinSummary, TourDetail, TourIndexFile, TourLinesFile } from '@/lib/types';
import { loadFixture } from './helpers';

const read = <T,>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
const index = read<TourIndexFile>('public/data/tours-index.json');
const lines = read<TourLinesFile>('public/data/tour-lines.json');

/**
 * A phone can hold an older index (a shorter regions list) while it loads a newer track after a deploy. A region it
 * doesn't know must count as unrated (rule 1), never be skipped. The cases that matter are regions the track
 * reaches only on gentle ground (no fingerprint cells) or only at its top: steep cells in an unknown region were
 * already unrated.
 */
describe('a regions list older than the track', () => {
  const bulletins: BulletinSummary[] = ['slf-2025-04-10-en.json', 'slf-2026-12-09-en.json'].map((fx) =>
    compactBulletin(loadFixture(fx), 'en', '2026-12-09T12:00:00Z'),
  );
  const ids = [...index.tours.map((t) => t.id), ...(lines.sections ?? []).map((s) => s.id)];

  it('never rates a route green when it reaches a region the list does not have', () => {
    let cases = 0;
    for (const id of ids) {
      const d = read<TourDetail>(`public/data/tours/${id}.json`);
      const f = fingerprintFromDetail(d);
      let maxCell = -1;
      for (let i = 0; i + 5 < f.length; i += 6) if (f[i] > maxCell) maxCell = f[i];
      let maxAny = summitRegionIdx(d);
      for (const r of d.ri ?? []) if (r > maxAny) maxAny = r;
      // A list that knows every steep cell's region but not the highest region the track reaches.
      const k = maxCell + 1;
      if (k <= 0 || maxAny < k) continue;
      const stale = index.regions.slice(0, k);
      for (const b of bulletins) {
        expect(rateTrack(d, stale, b).risk.cls, id).not.toBe('green');
        cases++;
      }
    }
    expect(cases).toBeGreaterThan(50);
  });

  it('rates the same as before when every region is known', () => {
    for (const id of index.tours.slice(0, 60).map((t) => t.id)) {
      const d = read<TourDetail>(`public/data/tours/${id}.json`);
      const longer = [...index.regions, 'CH-NEW'];
      expect(rateTrack(d, longer, bulletins[1]).risk).toEqual(rateTrack(d, index.regions, bulletins[1]).risk);
    }
  });
});
