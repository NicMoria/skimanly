/**
 * "Be careful up to X m" on screen: wherever a tour with a red top shows as Be careful, the height and the red part are
 * shown too (tour page, list, route rows, map marker). Your own turnaround, sections and out-of-date bulletins are untouched.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { REGION, mkBulletin } from '@/lib/__tests__/helpers';
import { climbTrack } from '@/lib/__tests__/suggest-fixtures';
import { rateCut, suggestTurn } from '@/lib/trim';
import { rateTrack } from '@/lib/risk';
import type { SlopeClass, TourIndexEntry } from '@/lib/types';
import { VerdictCard } from '../TourDetailPanel';
import TourListPanel, { EMPTY_FILTERS } from '../TourListPanel';
import { RouteRow } from '../RouteRows';
import { RiskMark, verdictText } from '../ui';
import { toursToGeoJSON } from '../map/geo';

const B3 = mkBulletin({ level: 3 });
const detail = climbTrack({ steep: (i): SlopeClass => (i >= 70 ? 2 : 0) });
const full = rateTrack(detail, [REGION], B3);
const suggestion = suggestTurn(detail, [REGION], B3)!;
const TOP = suggestion.rating.top;
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const noop = () => {};

const card = (over: Partial<Parameters<typeof VerdictCard>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(VerdictCard, {
      risk: full.risk,
      detail,
      track: full,
      bands: [],
      detailLoading: false,
      bulletin: B3,
      bulletinStale: false,
      cut: null,
      section: false,
      editing: false,
      onEditing: noop,
      onCut: noop,
      suggestion,
      dayCovered: true,
      upTo: TOP,
      ...over,
    }),
  );

const entry: TourIndexEntry = {
  id: 'st-1', n: 'Peak', r: 'Von Alp', d: 'WS', lat: 46.5, lon: 8, slat: 46.49, slon: 8, el: 2985, g: 1185, km: 4, t: '3 h', lo: 1800, hi: 2985, rg: 'CH-1', mx: 1, wz: 0,
};

describe('tour page', () => {
  it('says Be careful with its height first, then that the rest is Not today and why', () => {
    const t = text(card());
    expect(t.startsWith(`Be careful up to ${TOP} m`)).toBe(true);
    expect(t).toContain('From there to the top: Not today');
    expect(t.indexOf('Be careful')).toBeLessThan(t.indexOf('Not today'));
    // the reason for the red part is not hidden
    expect(t).toContain(full.risk.reasons.find((r) => r.severity === 'red')!.text.slice(0, 20));
  });

  it('stays Not today without a height, on a later or out-of-date day, and never replaces your own turnaround', () => {
    expect(text(card({ upTo: null })).startsWith('Not today')).toBe(true);
    expect(text(card({ bulletinStale: true })).startsWith('Not today')).toBe(true);
    expect(text(card({ dayCovered: false })).startsWith('Not today')).toBe(true);
    expect(text(card({ noBulletinDay: 'tomorrow' })).startsWith('No verdict yet')).toBe(true);
    const range: [number, number] = [0, suggestion.turn];
    const rating = rateCut(detail, { b: detail.d[suggestion.turn] }, [REGION], B3);
    const cut = text(card({ cut: { range, rating, pending: false } }));
    expect(cut).toContain('Full tour to the top: Not today');
    expect(cut).not.toContain('From there to the top');
  });

  it('never turns another verdict into Be careful', () => {
    const green = { ...full.risk, cls: 'green' as const, reasons: [] };
    expect(text(card({ risk: green })).startsWith('Favourable')).toBe(true);
  });
});

describe('lists and map', () => {
  it('names the height for people who can’t see the colour', () => {
    expect(verdictText('orange', TOP)).toBe(`Be careful up to ${TOP} m, Not today above`);
    expect(verdictText('orange')).toBe('Be careful');
    expect(verdictText('red')).toBe('Not today');
  });

  it('list row: the height next to the route', () => {
    const html = renderToStaticMarkup(
      createElement(TourListPanel, {
        situation: null, bulletinState: 'ok', verdictState: 'ok', onRetryLive: noop, liveNote: null,
        items: [{ entry, cls: 'orange', upTo: TOP }], totalInView: 1, filters: EMPTY_FILTERS, onFilters: noop,
        savedIds: new Set<string>(), regionNames: {}, indexState: 'ok', onRetryIndex: noop, onSelect: noop,
        snowStatus: 'ok', newSnowStale: false, rowSnow: () => null, onRetrySnow: noop, onOpenSnow: noop,
      }),
    );
    expect(text(html)).toContain(`Up to ${TOP} m Von Alp`);
    expect(html).toContain(`Be careful up to ${TOP} m, Not today above`);
    // on a line of its own: next to snow and route it would push both out of a 375 px wide row
    const line = /<span class="block[^"]*truncate[^"]*">(.*?)Von Alp/.exec(html)![1];
    expect(line).not.toContain('Up to');
  });

  it('route row and mark: the height, and a red ring', () => {
    const html = renderToStaticMarkup(
      createElement(RouteRow, { cls: 'orange', upTo: TOP, name: 'Peak', meta: 'Von Alp', ariaLabel: 'x', onClick: noop }),
    );
    expect(text(html)).toContain(`Up to ${TOP} m · Von Alp`);
    const ring = (el: string) => /box-shadow/.test(el);
    expect(ring(renderToStaticMarkup(createElement(RiskMark, { cls: 'orange', upTo: TOP })))).toBe(true);
    expect(ring(renderToStaticMarkup(createElement(RiskMark, { cls: 'orange' })))).toBe(false);
  });

  it('map marker: orange, marked as having a red top', () => {
    const p = toursToGeoJSON([entry], { 'st-1': 'orange' }, { 'st-1': TOP }).features[0].properties!;
    expect([p.cls, p.top]).toEqual(['orange', 1]);
    expect(toursToGeoJSON([entry], { 'st-1': 'orange' }, {}).features[0].properties!.top).toBe(0);
  });
});
