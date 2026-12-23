import { rateAll } from '@/lib/risk';
import { carefulUpTo, suggestTurn } from '@/lib/trim';
import type { BulletinSummary, RiskClass, TourDetail, TourIndexFile, TourRatings } from '@/lib/types';

/**
 * Rate every tour of the full (server-side) index against a bulletin → the /api/ratings payload.
 *
 * `trackOf` reads a tour's route file. Only Not today tours are looked at again with it: where the red part is only the
 * top, `upTo` gets the height up to which the tour is Be careful (needs the order along the track, which the index
 * fingerprint doesn't have). Without the file a tour stays Not today.
 */
export function computeRatings(
  idx: TourIndexFile,
  bulletin: BulletinSummary,
  trackOf?: (id: string) => TourDetail,
): TourRatings {
  const risks = rateAll(idx.tours, idx.regions, bulletin);
  const ratings: Record<string, RiskClass> = {};
  const upTo: Record<string, number> = {};
  let failed = 0;
  let firstError: unknown;
  for (const t of idx.tours) {
    const cls = risks[t.id]?.cls ?? 'unknown';
    ratings[t.id] = cls;
    if (cls !== 'red' || !trackOf) continue;
    try {
      const track = trackOf(t.id);
      const m = carefulUpTo(track, risks[t.id], suggestTurn(track, idx.regions, bulletin));
      if (m != null) upTo[t.id] = m;
    } catch (e) {
      if (!failed++) firstError = e;
    }
  }
  if (failed) console.error(`[ratings] ${failed} route files not read, those tours stay Not today:`, firstError);
  return {
    publicationTime: bulletin.publicationTime,
    validFrom: bulletin.validFrom,
    validTo: bulletin.validTo,
    fetchedAt: bulletin.fetchedAt,
    indexGeneratedAt: idx.generatedAt,
    ratings,
    upTo,
  };
}
