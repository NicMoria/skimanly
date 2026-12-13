/**
 * The phone's Back button closes the open tour instead of leaving the app (B4): which history step goes with each
 * change of the open tour, and which history entries count as ours.
 */
import { describe, expect, it } from 'vitest';
import { HISTORY_DOC, HISTORY_TOUR, historyStep, historyTour, tourHistoryState } from '@/lib/history';

const step = (prev: string | null, next: string | null, urlMatches = false, ownEntry = false) =>
  historyStep(prev, next, { urlMatches, ownEntry });

describe('historyStep', () => {
  it('follows the table', () => {
    // a shared link's first load: the URL already shows the tour, so Back from it still leaves the app
    expect(step(null, 'st-1', true)).toBe('none');
    // opening a tour from the list or the map
    expect(step(null, 'st-1')).toBe('push');
    // switching routes inside the sheet
    expect(step('st-1', 'st-2')).toBe('replace');
    // closing a tour we opened: step back over our own entry
    expect(step('st-1', null, false, true)).toBe('back');
    // closing a tour from a shared link (not our entry): only the URL changes
    expect(step('st-1', null, false, false)).toBe('replace');
  });

  it('does nothing once the browser already moved (Back / Forward)', () => {
    expect(step('st-1', null, true, true)).toBe('none');
    expect(step(null, 'st-1', true, false)).toBe('none');
    expect(step('st-1', 'st-2', true, true)).toBe('none');
  });

  it('never pushes or steps back without a tour change; brings a stray URL in line', () => {
    expect(step(null, null, true)).toBe('none');
    expect(step(null, null, false)).toBe('replace');
  });
});

describe('history entries', () => {
  it('counts an entry as ours only for the page load that pushed it', () => {
    const st = { [HISTORY_TOUR]: 'st-1', [HISTORY_DOC]: 'load-a', __NA: true };
    expect(historyTour(st, 'load-a')).toBe('st-1');
    // after a reload the entry below belongs to the old page: stepping back would load the page again
    expect(historyTour(st, 'load-b')).toBeNull();
    expect(historyTour(null, 'load-a')).toBeNull();
    expect(historyTour({ __NA: true }, 'load-a')).toBeNull();
    expect(historyTour({ [HISTORY_TOUR]: 7, [HISTORY_DOC]: 'load-a' }, 'load-a')).toBeNull();
  });

  it('keeps Next’s own keys when our entry follows the open route', () => {
    const base = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ['x'], [HISTORY_TOUR]: 'st-1', [HISTORY_DOC]: 'a' };
    const next = tourHistoryState(base, 'st-2', 'a');
    expect(next).toEqual({ __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: ['x'], [HISTORY_TOUR]: 'st-2', [HISTORY_DOC]: 'a' });
    expect(historyTour(next, 'a')).toBe('st-2');
    expect(tourHistoryState(null, 'st-3', 'a')).toEqual({ [HISTORY_TOUR]: 'st-3', [HISTORY_DOC]: 'a' });
  });
});
