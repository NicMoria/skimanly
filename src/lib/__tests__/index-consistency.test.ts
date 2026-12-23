/**
 * The built data must agree with itself: the public index is the full index minus the server-only fields (`f`
 * fingerprints, `rr` regions crossed, `fs` avoidable steps, `fu` slopes right above), and a tour's verdict from its index entry (/api/ratings,
 * list, map) equals the verdict from its full track (detail view).
 *
 * TOURS_OUT=<dir> checks a scratch build (`node scripts/build-tours.mjs --out=<dir>`) before it is copied in.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { compactBulletin } from '@/lib/bulletin';
import { rateTour, rateTrack, regionRangesFromDetail, stepsFromDetail } from '@/lib/risk';
import type { AvalancheProblem, BulletinSummary, DangerRating, TourDetail, TourIndexFile } from '@/lib/types';
import { loadFixture, mkBulletin } from './helpers';

const read = <T,>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
const OUT = process.env.TOURS_OUT;
const full = read<TourIndexFile>(OUT ? `${OUT}/tours-index.full.json` : 'src/data/tours-index.full.json');
const pub = read<TourIndexFile>(OUT ? `${OUT}/tours-index.json` : 'public/data/tours-index.json');
const detailPath = (id: string) => `${OUT ?? 'public/data'}/tours/${id}.json`;

describe('built tour data', () => {
  it('public index = full index without the server-only fields (f, rr, fs, fu)', () => {
    expect(pub.generatedAt).toBe(full.generatedAt);
    expect(pub.regions).toEqual(full.regions);
    expect(pub.tours.map((t) => t.id)).toEqual(full.tours.map((t) => t.id));
    expect(pub.tours.some((t) => 'f' in t || 'rr' in t || 'fs' in t || 'fu' in t)).toBe(false);
    expect(full.tours.every((t) => Array.isArray(t.f) && t.f.length % 6 === 0)).toBe(true);
    // rr is empty only for tours entirely outside the SLF regions (no summit region either → no verdict).
    const badRr = full.tours.filter((t) => !Array.isArray(t.rr) || t.rr.length % 3 !== 0 || (t.rr.length === 0 && !!t.rg));
    expect(badRr.map((t) => t.id)).toEqual([]);
    const diff: string[] = [];
    full.tours.forEach((t, i) => {
      const { f: _f, rr: _rr, fs: _fs, fu: _fu, ...rest } = t;
      if (JSON.stringify(rest) !== JSON.stringify(pub.tours[i])) diff.push(t.id);
    });
    expect(diff.slice(0, 10)).toEqual([]);
  });

  it('every tour has a detail file, and its regions crossed and avoidable steps match the index', () => {
    const missing = full.tours.filter((t) => !existsSync(detailPath(t.id))).map((t) => t.id);
    expect(missing).toEqual([]);
    const wrong: string[] = [];
    for (const t of full.tours) {
      const d = read<TourDetail>(detailPath(t.id));
      if (JSON.stringify(regionRangesFromDetail(d)) !== JSON.stringify(t.rr)) wrong.push(t.id);
      if (JSON.stringify(stepsFromDetail(d)) !== JSON.stringify(t.fs ?? [])) wrong.push(`${t.id} (steps)`);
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
        if (a.cls !== tr.cls || a.level !== tr.level || a.redM !== tr.redM) mismatches.push(`${t.id}: index ${a.cls}/L${a.level} vs track ${tr.cls}/L${tr.level}`);
      }
      expect(rated).toBeGreaterThan(0);
      expect(mismatches.slice(0, 10)).toEqual([]);
    });
  }

  // The two fixtures hardly ever reach the reliefs (rules 5 and 6b), so: made-up level 1–3 days, some regions unrated.
  it('index verdict matches track verdict for every tour with an avoidable step, and the relief is never more than red → orange', () => {
    const slab: AvalancheProblem = { type: 'wind_slab', aspects: [], period: 'all_day' };
    const old: AvalancheProblem = { type: 'persistent_weak_layers', aspects: ['N', 'NE'], period: 'all_day', lo: 2400 };
    const day = (danger: DangerRating[], problems: AvalancheProblem[]) => ({ key: '', danger, problems });
    const kinds = [
      day([{ level: 2, period: 'all_day' }], [slab]),
      day([{ level: 2, period: 'all_day', sub: 'minus' }], [slab]),
      day([{ level: 2, period: 'all_day', sub: 'plus' }], [slab, old]),
      day([{ level: 2, period: 'all_day', hi: 2400 }, { level: 3, period: 'all_day', lo: 2400 }], [slab]),
      day([{ level: 3, period: 'all_day' }], [{ ...old, level: 3 }, { type: 'gliding_snow', aspects: [], period: 'all_day', level: 2 }]),
      null, // not rated today
    ];
    const bulletin = (pick: (regionIdx: number) => number) =>
      ({
        ...mkBulletin({}),
        regionToBulletin: Object.fromEntries(full.regions.flatMap((r, i) => (kinds[pick(i)] ? [[r, `K${pick(i)}`]] : []))),
        bulletins: Object.fromEntries(kinds.flatMap((k, i) => (k ? [[`K${i}`, { ...k, key: `K${i}` }]] : []))),
      }) as BulletinSummary;
    const bulletins = [bulletin(() => 0), bulletin(() => 1), bulletin((i) => i % 6), bulletin((i) => (i * 7 + 3) % 6)];
    const wrong: string[] = [];
    let eased = 0;
    for (const t of full.tours.filter((x) => x.fs)) {
      const detail = read<TourDetail>(detailPath(t.id));
      bulletins.forEach((b, k) => {
        const a = rateTour(t, full.regions, b);
        if (JSON.stringify(a) !== JSON.stringify(rateTrack(detail, full.regions, b).risk)) wrong.push(`${t.id} (${k}): index ≠ track`);
        const without = rateTour({ ...t, fs: undefined }, full.regions, b);
        if (a.cls !== without.cls) {
          eased++;
          if (without.cls !== 'red' || a.cls !== 'orange') wrong.push(`${t.id} (${k}): ${without.cls} → ${a.cls}`);
        }
      });
    }
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(eased).toBeGreaterThan(10);
  });
});
