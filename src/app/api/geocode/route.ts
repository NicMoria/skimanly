/**
 * GET /api/geocode?q=wildhorn → GeocodeResponse { results: { label, lat, lon, kind }[] }
 * Swiss place search via GeoAdmin (swissNAMES3D gazetteer, municipalities, postcodes).
 * Each client IP may cause only a limited number of GeoAdmin calls (memo and CDN hits don't count).
 */
import type { NextRequest } from 'next/server';
import { geocode, parseGeocodeQuery } from '@/lib/server/geocode';
import { CACHE_DAY, RateLimiter, clientIp, jsonError, jsonResponse } from '@/lib/server/http';

export const dynamic = 'force-dynamic';

/** Upstream calls per client IP; the search box is debounced, so normal typing stays well below it. */
const UPSTREAM_PER_IP = { limit: 120, windowMs: 10 * 60_000, maxKeys: 5000 } as const;

const upstreamLimiter = new RateLimiter(UPSTREAM_PER_IP);

class Throttled extends Error {
  constructor(readonly retryAfterSec: number) {
    super('throttled');
  }
}

export async function GET(request: NextRequest) {
  const parsed = parseGeocodeQuery(request.nextUrl.searchParams);
  if (!parsed.ok) return jsonError(400, parsed.error, { results: [] });
  const ip = clientIp(request.headers);
  try {
    const result = await geocode(parsed.q, () => {
      const r = upstreamLimiter.take(ip);
      if (!r.ok) throw new Throttled(r.retryAfterSec);
    });
    return jsonResponse(result, CACHE_DAY);
  } catch (err) {
    if (err instanceof Throttled) {
      const res = jsonError(429, 'Too many place searches. Try again in a few minutes.', {
        results: [],
        retryAfter: err.retryAfterSec,
      });
      res.headers.set('Retry-After', String(err.retryAfterSec));
      return res;
    }
    console.error('[api/geocode]', (err as Error)?.message ?? err);
    return jsonError(502, 'Place search unavailable (GeoAdmin)', { results: [] });
  }
}
