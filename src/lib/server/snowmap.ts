/**
 * GET /api/snowmap?layer=<SnowMapLayerId> → SnowMapGrid: one snow map layer, built on demand and memoized per layer.
 *
 *   depth           MeteoSwiss KENDA-CH1 analysis corrected by SLF's flat-field stations (./snowmap-depth.ts); the
 *                   model alone (`stations: 0`) if the stations don't load — memoized and CDN-cached for 2 min only,
 *                   so the correction comes back soon
 *   next24, next48  MeteoSwiss ICON-CH2 forecast (./meteoswiss.ts)
 *   past24, past72  SLF bulletin new snow per warning region, spread by terrain height (./snowmap-past.ts)
 *
 * Display only: these layers never feed a verdict. If a rebuild fails, the last good layer is served for up to
 * STALE_MS; it carries its own from/to, so the map labels an old one with its real time. After such a failure the old
 * layer is served at once for RETRY_MS before the next attempt (the client is not kept waiting for every build to time
 * out). A build that fails with no layer to fall back on is remembered for ERROR_TTL_MS: Vercel's CDN does not cache a
 * 502, so without this every map open and "Try again" would download from MeteoSwiss / SLF again.
 */
import { SNOW_MAP_LAYERS, type SnowMapGrid, type SnowMapLayerId } from '@/lib/types';
import { Memo } from './memo';
import { buildForecastLayer } from './meteoswiss';
import { buildDepthLayer } from './snowmap-depth';
import { buildPastLayer } from './snowmap-past';

/**
 * CDN caching of a layer: the model fields change hourly (KENDA) or every 6 h (ICON), SLF's twice a day. If our
 * function fails, the CDN keeps serving its last good copy for up to 6 h (stale-if-error; it carries its own times).
 */
export const SNOWMAP_CACHE = 'public, s-maxage=900, stale-while-revalidate=3600, stale-if-error=21600';
/**
 * Caching of a failure. Vercel's CDN does not cache a 502 (only 200, 404, 410 and redirects), so this only helps other
 * caches; the per-layer memo below (ERROR_TTL_MS) is what keeps a broken upstream from being hit by every request.
 */
export const SNOWMAP_CACHE_ERROR = 'public, s-maxage=60';
/** CDN caching of a depth layer that is the model alone without SLF's station correction: retried soon. */
export const SNOWMAP_CACHE_MODEL_ONLY = 'public, s-maxage=120, stale-while-revalidate=60';

/** A depth layer without SLF's correction (no usable station reading). */
export const isModelOnlyDepth = (g: Pick<SnowMapGrid, 'layer' | 'stations'>) => g.layer === 'depth' && g.stations === 0;

/** Cache-Control for a layer: short while the depth layer is the model alone. */
export function snowMapCacheControl(g: Pick<SnowMapGrid, 'layer' | 'stations'>): string {
  return isModelOnlyDepth(g) ? SNOWMAP_CACHE_MODEL_ONLY : SNOWMAP_CACHE;
}

const MODEL_TTL_MS = 15 * 60_000;
/** A depth layer that is the model alone (no station correction) is fresh for this long only. */
export const MODEL_ONLY_TTL_MS = 2 * 60_000;
const PAST_TTL_MS = 10 * 60_000;
const STALE_MS = 6 * 3600_000;
/** After a failed rebuild, the old layer is served at once for this long before trying again. */
const RETRY_MS = 5 * 60_000;
/** A failed build with no old layer is answered from memory (502) for this long before trying again. */
export const ERROR_TTL_MS = 2 * 60_000;

const memo = (ttlMs: number, ttlFor?: (g: SnowMapGrid) => number) =>
  new Memo<SnowMapGrid>({ ttlMs, ttlFor, staleOnErrorMs: STALE_MS, retryAfterErrorMs: RETRY_MS, errorTtlMs: ERROR_TTL_MS, maxEntries: 1 });
const memos: Record<SnowMapLayerId, Memo<SnowMapGrid>> = {
  depth: memo(MODEL_TTL_MS, (g) => (isModelOnlyDepth(g) ? MODEL_ONLY_TTL_MS : MODEL_TTL_MS)),
  past24: memo(PAST_TTL_MS),
  past72: memo(PAST_TTL_MS),
  next24: memo(MODEL_TTL_MS),
  next48: memo(MODEL_TTL_MS),
};

/** Query-string value → layer id, or null if it is not one. */
export function parseSnowMapLayer(q: string | null | undefined): SnowMapLayerId | null {
  const v = (q ?? '').trim();
  return (SNOW_MAP_LAYERS as readonly string[]).includes(v) ? (v as SnowMapLayerId) : null;
}

function build(layer: SnowMapLayerId): Promise<SnowMapGrid> {
  switch (layer) {
    case 'depth':
      return buildDepthLayer();
    case 'next24':
    case 'next48':
      return buildForecastLayer(layer);
    case 'past24':
    case 'past72':
      return buildPastLayer(layer);
  }
}

/**
 * One layer (memoized: fresh for 10–15 min, a model-only depth layer for 2 min; the last good one for up to 6 h if a
 * rebuild fails, then without a new attempt for 5 min; a failure without an old layer is remembered for 2 min).
 */
export function getSnowMap(layer: SnowMapLayerId): Promise<SnowMapGrid> {
  return memos[layer].get(layer, () => build(layer));
}

/** Forget every built layer (tests). */
export function clearSnowMapCache(): void {
  for (const m of Object.values(memos)) m.clear();
}
