/**
 * Browser history for the open tour (`?tour=<id>`), so the phone's Back button or edge swipe closes the tour instead
 * of leaving the app.
 *
 * Opening a tour from the list or the map pushes one entry; switching to another route inside the sheet replaces it;
 * closing the tour steps back over our own entry (else it replaces). A shared link's first load already shows
 * ?tour in the URL, so nothing is pushed and Back from it still leaves the app.
 */

export type HistoryStep = 'push' | 'replace' | 'back' | 'none';

/** Our history entries carry `{ skimanlyTour: id, skimanlyDoc: <this page load> }`. */
export const HISTORY_TOUR = 'skimanlyTour';
/**
 * The page load that pushed the entry. A reload keeps history.state, but the entry below it then belongs to the old
 * page: stepping back to it would load the page again, so an entry counts as ours only for the load that pushed it.
 */
export const HISTORY_DOC = 'skimanlyDoc';

/**
 * What to do with the browser history when the open tour goes from `prev` to `next` (null = no tour open).
 * `urlMatches`: the URL already shows `next` (a deep link's first load, or a Back / Forward the browser already made).
 * `ownEntry`: the current history entry is the one this page pushed for `prev`.
 */
export function historyStep(
  prev: string | null,
  next: string | null,
  o: { urlMatches: boolean; ownEntry: boolean },
): HistoryStep {
  if (o.urlMatches) return 'none';
  if (!prev && next) return 'push';
  if (prev && next) return 'replace';
  if (prev && !next) return o.ownEntry ? 'back' : 'replace';
  // no tour before or after, yet the URL disagrees: just bring the URL in line
  return 'replace';
}

/** The tour id a history state was pushed for by page load `doc`, or null (not ours, or another load's). */
export function historyTour(state: unknown, doc: string): string | null {
  if (!state || typeof state !== 'object') return null;
  const s = state as Record<string, unknown>;
  const v = s[HISTORY_TOUR];
  return typeof v === 'string' && v && s[HISTORY_DOC] === doc ? v : null;
}

/** The state of a history entry for tour `id`, keeping whatever else is in `base` (Next's own keys). */
export function tourHistoryState(base: unknown, id: string, doc: string): Record<string, unknown> {
  const rest = base && typeof base === 'object' ? (base as Record<string, unknown>) : {};
  return { ...rest, [HISTORY_TOUR]: id, [HISTORY_DOC]: doc };
}
