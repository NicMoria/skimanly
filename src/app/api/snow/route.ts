/**
 * GET /api/snow → SnowReport
 * Latest snow depth, 24 h change, temperature and wind for every SLF IMIS station that measures snow depth.
 */
import { CACHE_LIVE, CACHE_SHORT, jsonError, jsonResponse } from '@/lib/server/http';
import { getSnowReport } from '@/lib/server/snow';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const report = await getSnowReport();
    // Without SLF's daily snow (that fetch failed) the report is cached only briefly, so it is soon retried.
    return jsonResponse(report, report.dailyDates ? CACHE_LIVE : CACHE_SHORT);
  } catch (err) {
    console.error('[api/snow]', (err as Error)?.message ?? err);
    return jsonError(502, 'Snow station data unavailable (SLF IMIS)');
  }
}
