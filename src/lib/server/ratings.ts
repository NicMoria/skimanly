import { rateAll } from '@/lib/risk';
import type { BulletinSummary, RiskClass, TourIndexFile, TourRatings } from '@/lib/types';

/** Rate every tour of the full (server-side) index against a bulletin → the /api/ratings payload. */
export function computeRatings(idx: TourIndexFile, bulletin: BulletinSummary): TourRatings {
  const risks = rateAll(idx.tours, idx.regions, bulletin);
  const ratings: Record<string, RiskClass> = {};
  for (const t of idx.tours) ratings[t.id] = risks[t.id]?.cls ?? 'unknown';
  return {
    publicationTime: bulletin.publicationTime,
    validFrom: bulletin.validFrom,
    validTo: bulletin.validTo,
    fetchedAt: bulletin.fetchedAt,
    indexGeneratedAt: idx.generatedAt,
    ratings,
  };
}
