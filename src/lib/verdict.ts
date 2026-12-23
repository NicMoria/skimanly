import type { RiskClass, TourRatings } from './types';

const NONE: Record<string, number> = {};

/**
 * The verdicts the list and map show. A Not today tour with a height in `upTo` (only its top is red, see carefulUpTo)
 * shows as Be careful, always together with that height. `withHeights` = the bulletin on screen is current and covers
 * the picked day; without it such a tour stays Not today, like the tour page, which offers no turnaround then either.
 */
export function shownVerdicts(
  data: Pick<TourRatings, 'ratings' | 'upTo'>,
  withHeights: boolean,
): { ratings: Record<string, RiskClass>; upTo: Record<string, number> } {
  if (!withHeights || !data.upTo) return { ratings: data.ratings, upTo: NONE };
  const ratings = { ...data.ratings };
  const upTo: Record<string, number> = {};
  for (const [id, m] of Object.entries(data.upTo)) {
    if (ratings[id] !== 'red' || !Number.isFinite(m)) continue;
    ratings[id] = 'orange';
    upTo[id] = m;
  }
  return { ratings, upTo };
}
