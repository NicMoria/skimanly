/** Test helpers: synthetic bulletins, fingerprints and tracks. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { aboveFromDetail, regionRangesFromDetail, stepsFromDetail } from '@/lib/risk';
import type {
  AvalancheProblem,
  BulletinSummary,
  DangerLevel,
  DangerRating,
  DangerSubdivision,
  RegionBulletin,
  SlopeClass,
  TourDetail,
  TourIndexEntry,
} from '@/lib/types';

export function loadFixture(name: string): any {
  const p = fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
  return JSON.parse(readFileSync(p, 'utf8'));
}

export const REGION = 'CH-TEST';

/** A one-region bulletin. Default: level L all elevations, one core problem (wind slab, N–NE, ≥ 2000 m). */
export function mkBulletin(opts: {
  level?: DangerLevel;
  sub?: DangerSubdivision;
  danger?: DangerRating[];
  problems?: AvalancheProblem[];
  regions?: string[];
}): BulletinSummary {
  const danger: DangerRating[] = opts.danger ?? [
    { level: opts.level ?? 3, period: 'all_day', ...(opts.sub ? { sub: opts.sub } : {}) },
  ];
  const problems: AvalancheProblem[] = opts.problems ?? [
    { type: 'wind_slab', aspects: ['N', 'NE'], period: 'all_day', lo: 2000 },
  ];
  const regions = opts.regions ?? [REGION];
  const rb: RegionBulletin = { key: 'B1', danger, problems };
  return {
    source: 'SLF',
    lang: 'en',
    fetchedAt: '2026-12-09T17:00:00Z',
    publicationTime: '2026-12-09T16:00:00Z',
    validFrom: '2026-12-09T16:00:00Z',
    validTo: '2026-12-10T16:00:00Z',
    regionToBulletin: Object.fromEntries(regions.map((r) => [r, 'B1'])),
    regionNames: Object.fromEntries(regions.map((r) => [r, `Region ${r}`])),
    bulletins: { B1: rb },
  };
}

/** Tour index entry with the given fingerprint (region index 0 = REGION by default). */
export function mkEntry(f: number[], extra: Partial<TourIndexEntry> = {}): TourIndexEntry {
  return {
    id: 'st-test',
    n: 'Test',
    r: 'Test route',
    d: '', // unknown grade → the engine applies the plain GRM table (no grade cap)
    lat: 46.5,
    lon: 8,
    slat: 46.45,
    slon: 8.05,
    el: 2800,
    g: 1200,
    km: 6,
    t: '4 h',
    lo: 1600,
    hi: 2800,
    rg: REGION,
    mx: 0,
    wz: 0,
    f,
    ...extra,
  };
}

/** One fingerprint cell: [regionIdx, band, aspect, sc, nc, meters]. */
export const cell = (band: number, asp: number, sc: number, nc: number, meters: number, region = 0): number[] => [
  region,
  band,
  asp,
  sc,
  nc,
  meters,
];

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random but plausible densified track (~30 m spacing) over `regionCount` regions (+ some samples outside). */
export function mkTrack(seed: number, regionCount: number, n = 0): TourDetail {
  const r = rng(seed);
  const len = n || 60 + Math.floor(r() * 240);
  const lat: number[] = [];
  const lon: number[] = [];
  const el: number[] = [];
  const d: number[] = [];
  const asp: number[] = [];
  const sc: SlopeClass[] = [];
  const nc: SlopeClass[] = [];
  const ri: number[] = [];
  let e = 1400 + Math.floor(r() * 800);
  let dist = 0;
  let region = Math.floor(r() * regionCount);
  const maxClass = seed % 4 === 0 ? 1 : 5; // every 4th track is gentle (≤ 35°)
  for (let i = 0; i < len; i++) {
    lat.push(46.5 + i * 0.0002);
    lon.push(8 + i * 0.0002);
    el.push(Math.round(e));
    d.push(dist);
    const steep = r();
    const raw = steep < 0.55 ? 0 : steep < 0.75 ? 1 : steep < 0.87 ? 2 : steep < 0.95 ? 3 : steep < 0.98 ? 4 : 5;
    const s = Math.min(raw, maxClass) as SlopeClass;
    sc.push(s);
    nc.push(Math.min(maxClass, s + (r() < 0.4 ? Math.floor(r() * 3) : 0)) as SlopeClass);
    asp.push(r() < 0.08 ? -1 : Math.floor(r() * 8));
    if (r() < 0.03) region = Math.floor(r() * regionCount);
    ri.push(r() < 0.04 ? -1 : region);
    e += 5 + r() * 15;
    dist += 25 + Math.floor(r() * 12);
  }
  return {
    id: `st-${seed}`,
    name: `Synthetic ${seed}`,
    route: 'Synthetic route',
    difficulty: 'ZS',
    time: '4 h',
    km: Math.round(dist / 100) / 10,
    gain: el[len - 1] - el[0],
    sacUrl: '',
    start: { lat: lat[0], lon: lon[0], label: 'Start', el: el[0] },
    summit: { lat: lat[len - 1], lon: lon[len - 1], label: 'Summit', el: el[len - 1] },
    lat,
    lon,
    el,
    d,
    asp,
    sc,
    nc,
    ri,
    wz: [],
    stations: [],
  };
}

/** Index entry for a track, built like the build script does (fingerprint, summit region, lo/hi). */
export function entryFromDetail(detail: TourDetail, regions: string[], f: number[]): TourIndexEntry {
  // Build-script rule: region of the summit sample (last here), else nearest sample within 1 km with a region.
  const n = detail.ri.length;
  const si = n - 1;
  let rgIdx = detail.ri[si];
  for (let k = 1; k < n && rgIdx < 0; k++) {
    const j = si - k;
    if (detail.d[si] - detail.d[j] > 1000) break;
    if (detail.ri[j] >= 0) rgIdx = detail.ri[j];
  }
  return mkEntry(f, {
    id: detail.id,
    d: detail.difficulty,
    rr: regionRangesFromDetail(detail),
    ...(detail.st ? { fs: stepsFromDetail(detail) } : {}),
    ...(aboveFromDetail(detail).length ? { fu: aboveFromDetail(detail) } : {}),
    rg: rgIdx >= 0 ? regions[rgIdx] : '',
    lo: Math.min(...detail.el),
    hi: Math.max(...detail.el),
    el: detail.summit.el,
  });
}
