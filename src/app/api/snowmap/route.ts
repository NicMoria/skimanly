/**
 * GET /api/snowmap?layer=depth|past24|past72|next24|next48 → SnowMapGrid
 * One snow map layer over Switzerland (display only, never part of a verdict). See src/lib/server/snowmap.ts.
 */
import { jsonError, jsonResponse } from '@/lib/server/http';
import { SNOWMAP_CACHE_ERROR, getSnowMap, parseSnowMapLayer, snowMapCacheControl } from '@/lib/server/snowmap';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs'; // reads src/data/snowgrid with node:fs
export const maxDuration = 60; // a cold build downloads up to four GRIB files (KENDA: one of ~2.3 MB) + SLF stations

export async function GET(request: Request) {
  const layer = parseSnowMapLayer(new URL(request.url).searchParams.get('layer'));
  if (!layer) return jsonError(400, 'Unknown layer: use depth, past24, past72, next24 or next48');
  try {
    const grid = await getSnowMap(layer);
    return jsonResponse(grid, snowMapCacheControl(grid)); // short while depth is the model alone (no station correction)
  } catch (err) {
    console.error('[api/snowmap]', layer, (err as Error)?.message ?? err);
    return jsonResponse({ error: 'Snow map layer unavailable right now' }, SNOWMAP_CACHE_ERROR, 502);
  }
}
