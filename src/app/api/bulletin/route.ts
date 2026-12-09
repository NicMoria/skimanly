/**
 * GET /api/bulletin?lang=en|de|fr|it → BulletinSummary
 * Live SLF avalanche bulletin (CAAML v6 JSON, ≈2.4 MB upstream) compacted to what the risk engine and the UI need.
 * Cached at the CDN for 15 min (1 h stale-while-revalidate); see src/lib/server/bulletin.ts for the loader.
 * Only `lang` is read: the client adds `fresh=…` to get past a stale CDN copy (see refreshBulletin in lib/data.ts).
 */
import type { NextRequest } from 'next/server';
import { jsonError, jsonResponse } from '@/lib/server/http';
import { loadBulletin, parseBulletinLang } from '@/lib/server/bulletin';

export const dynamic = 'force-dynamic';

const CACHE_CONTROL = 'public, s-maxage=900, stale-while-revalidate=3600';

export async function GET(request: NextRequest) {
  const lang = parseBulletinLang(request.nextUrl.searchParams.get('lang'));
  try {
    return jsonResponse(await loadBulletin(lang), CACHE_CONTROL);
  } catch (err) {
    console.error('[api/bulletin]', (err as Error)?.message ?? err);
    return jsonError(502, 'Avalanche bulletin unavailable (SLF)');
  }
}
