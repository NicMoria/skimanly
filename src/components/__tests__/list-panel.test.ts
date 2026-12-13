/**
 * The main screen's list (B3, B5, B7): the danger row opens the official SLF bulletin, a one-line disclaimer with the
 * bulletin link sits under the list in every state, rows show the route (routes to one summit share its region), and
 * "Favourable only" is paused for a day the bulletin doesn't cover.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { TourIndexEntry } from '@/lib/types';
import { SLF_BULLETIN_URL } from '../BulletinSection';
import TourListPanel, { EMPTY_FILTERS, type ListItem, type Situation, type TourFilters } from '../TourListPanel';

const noop = () => {};
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const count = (s: string, sub: string) => s.split(sub).length - 1;

const entry = (i: number, extra: Partial<TourIndexEntry> = {}): TourIndexEntry => ({
  id: `st-${i}`,
  n: `Peak ${i}`,
  r: `Von Alp ${i}`,
  d: 'WS',
  lat: 46.5,
  lon: 8,
  slat: 46.49,
  slon: 8,
  el: 2500,
  g: 1000,
  km: 4,
  t: '3 h',
  lo: 1500,
  hi: 2500,
  rg: 'CH-1',
  mx: 1,
  wz: 0,
  ...extra,
});

const SITUATION: Situation = { level: 3, scope: 'view', validTo: '2026-12-13T16:00:00Z' };

function list(p: {
  items?: ListItem[];
  situation?: Situation | null;
  indexState?: 'loading' | 'ok' | 'error';
  filters?: TourFilters;
  dayAhead?: boolean;
}): string {
  const items = p.items ?? [];
  return renderToStaticMarkup(
    createElement(TourListPanel, {
      situation: p.situation === undefined ? SITUATION : p.situation,
      bulletinState: 'ok',
      verdictState: 'ok',
      onRetryLive: noop,
      liveNote: null,
      items,
      totalInView: items.length,
      filters: p.filters ?? EMPTY_FILTERS,
      onFilters: noop,
      savedIds: new Set<string>(),
      regionNames: { 'CH-1': 'Bagnes' },
      indexState: p.indexState ?? 'ok',
      onRetryIndex: noop,
      onSelect: noop,
      snowStatus: 'ok',
      newSnowStale: false,
      rowSnow: () => null,
      onRetrySnow: noop,
      onOpenSnow: noop,
      dayAhead: p.dayAhead,
    }),
  );
}

describe('danger row and disclaimer (B5)', () => {
  it('the danger row opens the SLF bulletin in a new tab', () => {
    const html = list({ items: [{ entry: entry(1), cls: 'green' }] });
    expect(html).toMatch(
      new RegExp(`<a href="${SLF_BULLETIN_URL}" target="_blank" rel="noopener noreferrer"[^>]*aria-describedby="[^"]+"`),
    );
    expect(text(html)).toContain('Opens the SLF bulletin');
    expect(text(html)).not.toContain('Opens how the verdicts are made');
  });

  it('a one-line disclaimer with the bulletin link, also with no tours or no bulletin', () => {
    const full = list({ items: [{ entry: entry(1), cls: 'green' }] });
    expect(text(full)).toContain('A decision aid, not a guarantee. Check the SLF bulletin');
    // the URL in both places
    expect(count(full, `href="${SLF_BULLETIN_URL}"`)).toBe(2);
    // a 44 px tap target
    expect(full).toMatch(/class="[^"]*\bmin-h-11\b[^"]*"[^>]*>Check the SLF bulletin/);
    for (const html of [list({ items: [] }), list({ items: [], situation: null })]) {
      expect(text(html)).toContain('A decision aid, not a guarantee.');
      expect(html).toContain(`href="${SLF_BULLETIN_URL}"`);
    }
  });

  it('not while the tours load or failed (nothing listed yet)', () => {
    expect(text(list({ indexState: 'loading' }))).not.toContain('A decision aid');
  });
});

describe('list rows show the route (B7)', () => {
  it('the route text when there is one, the region otherwise', () => {
    const html = list({
      items: [
        { entry: entry(1, { r: 'Von der Bergstation über den Grat' }), cls: 'orange' },
        { entry: entry(2, { r: '' }), cls: 'green' },
      ],
    });
    const t = text(html);
    expect(t).toContain('Peak 1 2500 m Von der Bergstation über den Grat');
    expect(t).toContain('Peak 2 2500 m Bagnes');
    expect(html).toContain('aria-label="Peak 1, 2500 m. Von der Bergstation über den Grat. Region Bagnes. Be careful.');
    expect(html).toContain('aria-label="Peak 2, 2500 m. Region Bagnes. Favourable.');
  });
});

describe('a day the bulletin doesn’t cover (B3)', () => {
  const chip = (html: string) => html.match(/<button[^>]*>(?:(?!<\/button>).)*Favourable only<\/button>/)?.[0] ?? '';

  it('pauses "Favourable only": aria-disabled, faded, not pressed (the filter is not in effect), the setting kept', () => {
    const on = { ...EMPTY_FILTERS, favourable: true };
    const html = chip(list({ items: [], filters: on, dayAhead: true }));
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).not.toContain('bg-slate-900 text-white');
    expect(html).toContain('opacity-40');
    expect(html).not.toContain('bg-risk-green');
    // back on a covered day: pressed again, as set
    const back = chip(list({ items: [], filters: on }));
    expect(back).toContain('aria-pressed="true"');
    expect(back).not.toContain('aria-disabled');
  });

  it('a covered day: the usual chip', () => {
    const html = chip(list({ items: [] }));
    expect(html).not.toContain('aria-disabled');
    expect(html).toContain('bg-risk-green');
  });
});
