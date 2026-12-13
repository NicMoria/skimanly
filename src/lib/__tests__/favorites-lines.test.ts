import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { favoriteCut, validateFavorites } from '@/lib/favorites';
import { decodePolyline } from '@/lib/polyline';
import { routeLineFeatures, routeLinesFC, sectionIds } from '@/components/map/geo';
import type { TourDetail, TourIndexFile, TourLinesFile } from '@/lib/types';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain ESM build script, no types
import { buildLines, decodePolyline as decodeScript, encodePolyline, simplifyIdx } from '../../../scripts/lines.mjs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore — plain ESM build script, no types
import { SECTION_TEXT_DENY, SECTION_TEXT_MAX, shortName } from '../../../scripts/section-text.mjs';

describe('favorites', () => {
  it('carries over the old saved list (ids)', () => {
    expect(validateFavorites(['st-1', 'st-2'])).toEqual([{ id: 'st-1' }, { id: 'st-2' }]);
  });

  it('keeps your turnaround and repairs bad entries', () => {
    expect(
      validateFavorites([
        { id: 'st-1', b: 4200.4 },
        { id: 'st-1', b: 10 }, // duplicate
        { id: 'st-2', a: 900, b: 1300 }, // an old later start is dropped (rated from the start), the turnaround kept
        { id: 'st-3', a: -5, b: 'x' },
        { id: 'st-4', b: 0 }, // turning at the start is no route
        { id: 7 },
        null,
        'sn-44',
      ]),
    ).toEqual([{ id: 'st-1', b: 4200 }, { id: 'st-2', b: 1300 }, { id: 'st-3' }, { id: 'st-4' }, { id: 'sn-44' }]);
    expect(validateFavorites('nope')).toEqual([]);
    expect(favoriteCut({ id: 'a' })).toBeNull();
    expect(favoriteCut({ id: 'a', b: 10 })).toEqual({ b: 10 });
  });
});

describe('route lines', () => {
  it('encodes and decodes polylines (script ↔ client)', () => {
    const lat = [46.93512, 46.93611, 46.94001, 46.95];
    const lon = [8.67011, 8.67102, 8.6699, 8.68];
    const enc = encodePolyline(lat, lon) as string;
    const dec = decodePolyline(enc);
    expect(dec).toEqual(lon.map((x, i) => [x, lat[i]]));
    expect(decodeScript(enc)).toEqual(lat.map((x, i) => [x, lon[i]]));
    // malformed input stops early instead of throwing
    expect(() => decodePolyline(enc.slice(0, -1) + '\u0001')).not.toThrow();
    expect(decodePolyline('')).toEqual([]);
  });

  it('simplification keeps both ends and the shape within tolerance', () => {
    const lat = Array.from({ length: 50 }, (_, i) => 46.9 + i * 0.0003);
    const lon = Array.from({ length: 50 }, (_, i) => 8.6 + (i === 25 ? 0.003 : 0));
    const keep = simplifyIdx(lat, lon, 10) as number[];
    expect(keep[0]).toBe(0);
    expect(keep[keep.length - 1]).toBe(49);
    expect(keep).toContain(25);
    expect(buildLines([{ id: 'x', lat: [1], lon: [1] }])).toEqual([]);
  });

  it('map features mark sections (k = 1) and skip broken lines', () => {
    const file: TourLinesFile = {
      v: 1,
      generatedAt: '',
      lines: [
        ['st-1', encodePolyline([46.9, 46.91], [8.6, 8.61])],
        ['sn-2', encodePolyline([46.9, 46.92], [8.6, 8.62])],
        ['st-3', encodePolyline([46.9], [8.6])],
      ],
      sections: [{ id: 'sn-2' } as TourLinesFile['sections'][number]],
    };
    const fc = routeLinesFC(file);
    expect(fc.features.map((f) => [f.properties?.id, f.properties?.k])).toEqual([
      ['st-1', 0],
      ['sn-2', 1],
    ]);
    expect(routeLinesFC(null).features).toEqual([]);
    // batches: numeric feature ids = the row, so the map can take them in pieces (updateData) without clashes
    const a = routeLineFeatures(file.lines, 0, 2, sectionIds(file));
    const b = routeLineFeatures(file.lines, 2, 9, sectionIds(file));
    expect(a.map((f) => f.id)).toEqual([0, 1]);
    expect(b).toEqual([]);
    expect(a[1].properties).toEqual({ id: 'sn-2', k: 1 });
  });

  it('the committed lines file draws every tour of the index', () => {
    if (!existsSync('public/data/tour-lines.json')) return;
    const lines = JSON.parse(readFileSync('public/data/tour-lines.json', 'utf8')) as TourLinesFile;
    const index = JSON.parse(readFileSync('public/data/tours-index.json', 'utf8')) as TourIndexFile;
    const ids = new Set(lines.lines.map((l) => l[0]));
    expect(index.tours.filter((t) => !ids.has(t.id)).map((t) => t.id)).toEqual([]);
    const tourIds = new Set(index.tours.map((t) => t.id));
    expect(lines.sections.filter((s) => tourIds.has(s.id) || s.x !== 1).map((s) => s.id)).toEqual([]);
    expect(lines.lines.length).toBe(ids.size);
  });

  it('every drawn line opens a tour or a section that has its detail file', () => {
    if (!existsSync('public/data/tour-lines.json')) return;
    const lines = JSON.parse(readFileSync('public/data/tour-lines.json', 'utf8')) as TourLinesFile;
    const index = JSON.parse(readFileSync('public/data/tours-index.json', 'utf8')) as TourIndexFile;
    const known = new Set([...index.tours.map((t) => t.id), ...lines.sections.map((s) => s.id)]);
    expect(lines.lines.filter(([id]) => !known.has(id)).map(([id]) => id)).toEqual([]);
    expect(lines.lines.filter(([id]) => !existsSync(`public/data/tours/${id}.json`)).map(([id]) => id)).toEqual([]);
  });

  it('every section has a generated description, in its entry and its detail file, and joins only index tours', () => {
    if (!existsSync('public/data/tour-lines.json')) return;
    const lines = JSON.parse(readFileSync('public/data/tour-lines.json', 'utf8')) as TourLinesFile;
    const index = JSON.parse(readFileSync('public/data/tours-index.json', 'utf8')) as TourIndexFile;
    const tourIds = new Set(index.tours.map((t) => t.id));
    const bad: string[] = [];
    let withJoins = 0;
    for (const s of lines.sections) {
      if (typeof s.r !== 'string' || !s.r.trim() || s.r.length > SECTION_TEXT_MAX || SECTION_TEXT_DENY.test(s.r)) bad.push(`${s.id} r ${JSON.stringify(s.r)}`);
      const d = JSON.parse(readFileSync(`public/data/tours/${s.id}.json`, 'utf8')) as TourDetail;
      if (d.route !== s.r) bad.push(`${s.id} route ≠ r`);
      if (d.joins !== undefined) {
        withJoins++;
        if (!Array.isArray(d.joins) || !d.joins.length || d.joins.length > 3 || d.joins.some((id) => !tourIds.has(id)))
          bad.push(`${s.id} joins ${JSON.stringify(d.joins)}`);
      }
    }
    expect(bad).toEqual([]);
    expect(lines.sections.length).toBeGreaterThan(0);
    expect(withJoins).toBeGreaterThan(0);
  });

  it('every route a section’s line names can be opened from its sheet (it is in joins)', () => {
    if (!existsSync('public/data/tour-lines.json')) return;
    const lines = JSON.parse(readFileSync('public/data/tour-lines.json', 'utf8')) as TourLinesFile;
    const index = JSON.parse(readFileSync('public/data/tours-index.json', 'utf8')) as TourIndexFile;
    const nameOf = new Map(index.tours.map((t) => [t.id, shortName(t.n) as string]));
    const bad: string[] = [];
    for (const s of lines.sections) {
      // "500 m SE of the X route" / "no described route within 1.5 km": near, not joined
      if (/^\d+–\d+ m, (\d+(\.\d)? k?m [NESW]{1,2} of|no described route)/.test(s.r)) continue;
      const named = [
        ...s.r.matchAll(/\bthe (.+?) (?:route|and)\b/g),
        ...s.r.matchAll(/\band (.+?) routes\b/g),
        ...s.r.matchAll(/^Links two (.+?) routes\b/g),
      ].map((m) => m[1]);
      if (!named.length) continue;
      const d = JSON.parse(readFileSync(`public/data/tours/${s.id}.json`, 'utf8')) as TourDetail;
      const joined = new Set((d.joins ?? []).map((id) => nameOf.get(id)));
      const missing = named.filter((n) => !joined.has(n));
      if (missing.length) bad.push(`${s.id} "${s.r}" lacks ${missing.join(', ')}`);
    }
    expect(bad).toEqual([]);
  });
});
