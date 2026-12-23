/**
 * GET /api/ratings → TourRatings
 * Every tour's verdict (green / orange / red) against the live SLF bulletin.
 *
 * The terrain fingerprints (≈3 MB) stay on the server: the browser loads the slim public index and this
 * ≈60 KB (≈10 KB gzipped) map of verdicts. For Not today tours the route file is read too (outputFileTracingIncludes in
 * next.config.js puts them next to this function): `upTo` says how far up a tour is Be careful when only its top is red.
 * The tour detail view re-rates the selected route from its full
 * track with the same engine, so list, map and detail agree.
 *
 * This route and /api/bulletin are cached separately, so the client compares their publicationTime and, when they
 * differ, refetches the older one with a `?fresh=…` query. Query parameters are ignored here on purpose: that new
 * URL is what gets past a stale CDN entry.
 */
import fs from 'node:fs';
import path from 'node:path';
import fullIndex from '@/data/tours-index.full.json';
import { loadBulletin } from '@/lib/server/bulletin';
import { jsonError, jsonResponse } from '@/lib/server/http';
import { computeRatings } from '@/lib/server/ratings';
import type { BulletinSummary, TourDetail, TourIndexFile, TourRatings } from '@/lib/types';

export const dynamic = 'force-dynamic';

const CACHE_CONTROL = 'public, s-maxage=900, stale-while-revalidate=3600';
const index = fullIndex as unknown as TourIndexFile;
const TRACKS = path.join(process.cwd(), 'public', 'data', 'tours');
const trackOf = (id: string) => JSON.parse(fs.readFileSync(path.join(TRACKS, `${id}.json`), 'utf8')) as TourDetail;

// Ratings depend only on the bulletin: recompute when the loader hands out a new bulletin object.
let last: { bulletin: BulletinSummary; body: TourRatings } | null = null;

export async function GET() {
  try {
    // Ratings are language-independent; English shares the cache with /api/bulletin?lang=en.
    const bulletin = await loadBulletin('en');
    if (!last || last.bulletin !== bulletin) last = { bulletin, body: computeRatings(index, bulletin, trackOf) };
    return jsonResponse(last.body, CACHE_CONTROL);
  } catch (err) {
    console.error('[api/ratings]', (err as Error)?.message ?? err);
    return jsonError(502, 'Tour ratings unavailable (SLF bulletin)');
  }
}
