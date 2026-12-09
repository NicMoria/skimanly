/**
 * The built data must agree with itself: the public index is the full index minus the server-only fields (`f`
 * fingerprints, `rr` regions crossed), and a tour's verdict from its index entry (/api/ratings, list, map) equals
 * the verdict from its full track (detail view).
 *
 * TOURS_OUT=<dir> checks a scratch build (`node scripts/build-tours.mjs --out=<dir>`) before it is copied in.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { compactBulletin } from '@/lib/bulletin';
import { rateTour, rateTrack, regionRangesFromDetail } from '@/lib/risk';
import type { TourDetail, TourIndexFile } from '@/lib/types';
import { loadFixture } from './helpers';

const read = <T,>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
const OUT = process.env.TOURS_OUT;
const full = read<TourIndexFile>(OUT ? `${OUT}/tours-index.full.json` : 'src/data/tours-index.full.json');
const pub = read<TourIndexFile>(OUT ? `${OUT}/tours-index.json` : 'public/data/tours-index.json');
const detailPath = (id: string) => `${OUT ?? 'public/data'}/tours/${id}.json`;

describe('built tour data', () => {
  it('public index = full index without the server-only fields (f, rr)', () => {
    expect(pub.generatedAt).toBe(full.generatedAt);
    expect(pub.regions).toEqual(full.regions);
    expect(pub.tours.map((t) => t.id)).toEqual(full.tours.map((t) => t.id));
    expect(pub.tours.some((t) => 'f' in t || 'rr' in t)).toBe(false);
    expect(full.tours.every((t) => Array.isArray(t.f) && t.f.length % 6 === 0)).toBe(true);
    // rr is empty only for tours entirely outside the SLF regions (no summit region either → no verdict).
    const badRr = full.tours.filter((t) => !Array.isArray(t.rr) || t.rr.length % 3 !== 0 || (t.rr.length === 0 && !!t.rg));
    expect(badRr.map((t) => t.id)).toEqual([]);
    const diff: string[] = [];
    full.tours.forEach((t, i) => {
      const { f: _f, rr: _rr, ...rest } = t;
      if (JSON.stringify(rest) !== JSON.stringify(pub.tours[i])) diff.push(t.id);
    });
    expect(diff.slice(0, 10)).toEqual([]);
  });

  it('every tour has a detail file, and its regions crossed match the index', () => {
    const missing = full.tours.filter((t) => !existsSync(detailPath(t.id))).map((t) => t.id);
    expect(missing).toEqual([]);
    const wrong: string[] = [];
    for (const t of full.tours) {
      const rr = regionRangesFromDetail(read<TourDetail>(detailPath(t.id)));
      if (JSON.stringify(rr) !== JSON.stringify(t.rr)) wrong.push(t.id);
    }
    expect(wrong.slice(0, 10)).toEqual([]);
  });

  for (const fx of ['slf-2026-12-09-en.json', 'slf-2025-04-10-en.json']) {
    it(`index verdict matches track verdict (${fx}, every 5th tour)`, () => {
      const b = compactBulletin(loadFixture(fx), 'en', '2026-12-09T12:00:00Z');
      const mismatches: string[] = [];
      let rated = 0;
      for (let i = 0; i < full.tours.length; i += 5) {
        const t = full.tours[i];
        const detail = read<TourDetail>(detailPath(t.id));
        const a = rateTour(t, full.regions, b);
        const tr = rateTrack(detail, full.regions, b).risk;
        if (a.cls !== 'unknown') rated++;
        if (a.cls !== tr.cls || a.level !== tr.level) mismatches.push(`${t.id}: index ${a.cls}/L${a.level} vs track ${tr.cls}/L${tr.level}`);
      }
      expect(rated).toBeGreaterThan(0);
      expect(mismatches.slice(0, 10)).toEqual([]);
    });
  }
});
