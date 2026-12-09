/**
 * GET /api/weather?lat=46.355&lon=7.361&elevation=3248 → WeatherForecast
 * Open-Meteo forecast downscaled to `elevation` (the summit), 7 days, Europe/Zurich.
 *
 * Only tour summits are served: the point is mapped to the nearest summit in the tour index (400 if there
 * is none), and the forecast is for that summit's 0.01° / 50 m grid cell (see WEATHER_GRID). So arbitrary
 * coordinates cannot force a fresh Open-Meteo call each and burn the shared quota. Each client IP may also
 * cause only a limited number of Open-Meteo calls (memo and CDN hits don't count). Clients that send
 * snapped values (lat/lon to 2 decimals, elevation to 50 m) also share one CDN entry.
 */
import type { NextRequest } from 'next/server';
import fullIndex from '@/data/tours-index.full.json';
import { CACHE_LIVE, RateLimiter, clientIp, jsonError, jsonResponse } from '@/lib/server/http';
import { createSummitLookup, getForecast, parseWeatherQuery, type SummitPoint } from '@/lib/server/weather';

export const dynamic = 'force-dynamic';

/** Upstream calls per client IP; a user opening a new tour every 10 s stays well below it. */
const UPSTREAM_PER_IP = { limit: 60, windowMs: 10 * 60_000, maxKeys: 5000 } as const;

let lookup: ReturnType<typeof createSummitLookup> | null = null;
const summitQuery: ReturnType<typeof createSummitLookup> = (q) => {
  lookup ??= createSummitLookup((fullIndex as unknown as { tours: SummitPoint[] }).tours);
  return lookup(q);
};

const upstreamLimiter = new RateLimiter(UPSTREAM_PER_IP);

class Throttled extends Error {
  constructor(readonly retryAfterSec: number) {
    super('throttled');
  }
}

export async function GET(request: NextRequest) {
  const parsed = parseWeatherQuery(request.nextUrl.searchParams);
  if (!parsed.ok) return jsonError(400, parsed.error);
  const query = summitQuery(parsed.query);
  if (!query) return jsonError(400, 'Forecasts are only available for tour summits');
  const ip = clientIp(request.headers);
  try {
    const forecast = await getForecast(query, () => {
      const r = upstreamLimiter.take(ip);
      if (!r.ok) throw new Throttled(r.retryAfterSec);
    });
    return jsonResponse(forecast, CACHE_LIVE);
  } catch (err) {
    if (err instanceof Throttled) {
      const res = jsonError(429, 'Too many weather requests. Try again in a few minutes.', { retryAfter: err.retryAfterSec });
      res.headers.set('Retry-After', String(err.retryAfterSec));
      return res;
    }
    console.error('[api/weather]', (err as Error)?.message ?? err);
    return jsonError(502, 'Weather forecast unavailable (Open-Meteo)');
  }
}
