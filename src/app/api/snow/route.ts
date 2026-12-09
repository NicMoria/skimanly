/**
 * GET /api/snow → SnowReport
 * Latest snow depth, 24 h change, temperature and wind for every SLF IMIS station that measures snow depth.
 */
import { CACHE_LIVE, jsonError, jsonResponse } from '@/lib/server/http';
import { getSnowReport } from '@/lib/server/snow';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const report = await getSnowReport();
    return jsonResponse(report, CACHE_LIVE);
  } catch (err) {
    console.error('[api/snow]', (err as Error)?.message ?? err);
    return jsonError(502, 'Snow station data unavailable (SLF IMIS)');
  }
}
