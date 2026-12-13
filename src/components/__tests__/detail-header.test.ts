/**
 * The detail sheet's header and a route section's sheet (B1, B6, B8): one quiet meta line instead of a region line and
 * four pills; a section's title without a height (its name is the nearest SAC summit, not its top), its generated
 * line, the routes it joins (each with its own mark, grey when missing), no turnaround button on a bare section; and
 * honest copy with a Retry when the bulletin or the tour data didn't load.
 */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// Modal portals into document.body (null on the server): render its content inline.
vi.mock('../Modal', () => ({
  default: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
}));

import { rateTrack } from '@/lib/risk';
import { sectionRisk } from '@/lib/section';
import type { TourDetail, TourIndexEntry } from '@/lib/types';
import { REGION, mkBulletin } from '@/lib/__tests__/helpers';
import { climbTrack } from '@/lib/__tests__/suggest-fixtures';
import BulletinSection from '../BulletinSection';
import RoutePicker from '../RoutePicker';
import {
  JoinsBlock,
  VerdictCard,
  bulletinSectionState,
  headerInfo,
  headerMeta,
  headerMetaSpoken,
  headerRouteText,
  type DetailCut,
} from '../TourDetailPanel';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const TOUR = { difficulty: 'WS-', gain: 1060, km: 3.1, time: '4 h', lo: 1500, hi: 2560, summitEl: 2560 };
const SECTION = { difficulty: '', gain: 130, km: 0.4, time: '', lo: 2812, hi: 2940, summitEl: 2940 };

const entry = (id: string, extra: Partial<TourIndexEntry> = {}): TourIndexEntry => ({
  id,
  n: 'La Rosablanche',
  r: 'Von Siviez',
  d: 'WS',
  lat: 46.06,
  lon: 7.36,
  slat: 46.05,
  slon: 7.35,
  el: 3335,
  g: 1600,
  km: 7,
  t: '5 h',
  lo: 1730,
  hi: 3335,
  rg: REGION,
  mx: 2,
  wz: 0,
  ...extra,
});

describe('headerMeta', () => {
  it('a full tour: "WS- · 1060 m up · 3.1 km · 4 h · Bagnes"', () => {
    expect(headerMeta(TOUR, 'Bagnes', false)).toBe('WS- · 1060 m up · 3.1 km · 4 h · Bagnes');
    expect(headerMetaSpoken(TOUR, 'Bagnes', false)).toBe(
      'Difficulty WS-, 1060 m elevation gain, 3.1 km ascent, 4 hours, region Bagnes',
    );
  });

  it('a tour without grade or time (and without a region)', () => {
    const t = { ...TOUR, difficulty: '', time: '' };
    expect(headerMeta(t, 'Bagnes', false)).toBe('1060 m up · 3.1 km · Bagnes');
    expect(headerMeta(t, '', false)).toBe('1060 m up · 3.1 km');
    expect(headerMetaSpoken({ ...TOUR, time: '3:30 h' }, '', false)).toBe(
      'Difficulty WS-, 1060 m elevation gain, 3.1 km ascent, 3 hours 30 minutes',
    );
  });

  it('gain 0: no "up" part', () => {
    expect(headerMeta({ ...TOUR, gain: 0 }, 'Bagnes', false)).toBe('WS- · 3.1 km · 4 h · Bagnes');
    expect(headerMeta({ ...SECTION, gain: 0 }, 'Bagnes', true)).toBe('2812–2940 m · 0.4 km · no SAC grade · Bagnes');
  });

  it('a section: its span, "no SAC grade", never a summit height in the title', () => {
    expect(headerMeta(SECTION, 'Bagnes', true)).toBe('2812–2940 m · 130 m up · 0.4 km · no SAC grade · Bagnes');
    expect(headerMetaSpoken(SECTION, 'Bagnes', true)).toBe(
      'From 2812 to 2940 m, 130 m elevation gain, 0.4 km long, no SAC grade, region Bagnes',
    );
    // the track rising above the end the build calls its top: the span shows the highest point
    expect(headerMeta({ ...SECTION, hi: 2975 }, '', true)).toBe('2812–2975 m · 130 m up · 0.4 km · no SAC grade');
  });

  it('header info carries the track’s lowest and highest point', () => {
    expect(headerInfo(entry('st-1'), null)).toMatchObject({ lo: 1730, hi: 3335 });
    const d = climbTrack({ n: 10, steep: () => 0 });
    expect(headerInfo(null, d)).toMatchObject({ lo: 1800, hi: 1800 + 9 * 15 });
  });
});

describe('the line under the title', () => {
  const detail = climbTrack({ n: 10, steep: () => 0, el0: 2800 });
  it('route text, a section’s generated line, or an honest fallback', () => {
    expect(headerRouteText({ route: 'Von Siviez' }, false, detail)).toBe('Von Siviez');
    expect(headerRouteText({ route: 'Branches off the Wildhorn route at 2050 m' }, true, null)).toBe(
      'Branches off the Wildhorn route at 2050 m',
    );
    expect(headerRouteText({ route: '' }, true, null)).toBe('Route section from swisstopo’s ski-route map');
  });

  it('a section’s line drops the height span the meta line right below already gives', () => {
    const sec = (route: string) => headerRouteText({ route }, true, null);
    expect(sec('1470–2260 m, 500 m SE of the Conterser Schwendi route')).toBe('500 m SE of the Conterser Schwendi route');
    expect(sec('1860–2000 m, meets the El Madómm route')).toBe('Meets the El Madómm route');
    expect(sec('2000–2200 m, no described route within 1.5 km')).toBe('No described route within 1.5 km');
    expect(sec('Variant of the Piz Sol route, 2120–2380 m')).toBe('Variant of the Piz Sol route');
    expect(sec('Links two Fluchthorn routes, 2400–2600 m')).toBe('Links two Fluchthorn routes');
    // heights that are not the span stay
    expect(sec('Traverse at 1450 m between the Rossstock and Blüemberg routes')).toBe(
      'Traverse at 1450 m between the Rossstock and Blüemberg routes',
    );
    // a tour's SAC text is never touched
    expect(headerRouteText({ route: '1470–2260 m, über den Grat' }, false, null)).toBe('1470–2260 m, über den Grat');
    expect(headerRouteText({ route: '' }, false, detail)).toBe('No SAC description · starts at 2800 m');
    expect(headerRouteText({ route: '' }, false, null)).toBe('No SAC description');
  });
});

describe('route picker: section rows', () => {
  it('shows the section’s name without a height and its generated line', () => {
    const sec = entry('sn-1', {
      n: 'Route near La Rosablanche',
      r: '2810–2940 m, 500 m E of the La Rosablanche route',
      d: '',
      el: 2940,
      x: 1,
    });
    const html = renderToStaticMarkup(
      createElement(RoutePicker, {
        routes: [
          { entry: entry('st-1'), cls: 'orange' },
          { entry: sec, cls: 'unknown' },
        ],
        onPick: () => {},
        onClose: () => {},
      }),
    );
    const t = text(html);
    expect(t).toContain('Route near La Rosablanche 2810–2940 m, 500 m E of the La Rosablanche route');
    expect(t).not.toContain('Route near La Rosablanche 2940 m');
    // a tour keeps its summit height
    expect(t).toContain('La Rosablanche 3335 m');
    // without a generated line (an older cached lines file)
    const old = renderToStaticMarkup(
      createElement(RoutePicker, {
        routes: [{ entry: { ...sec, r: '' }, cls: 'unknown' }, { entry: entry('st-1'), cls: 'orange' }],
        onPick: () => {},
        onClose: () => {},
      }),
    );
    expect(text(old)).toContain('Route section, no SAC description');
  });
});

describe('routes this section joins', () => {
  it('each with its own mark (grey when missing), name with height, route and grade', () => {
    const html = renderToStaticMarkup(
      createElement(JoinsBlock, {
        joins: [entry('st-1'), entry('st-2', { n: 'Mont Fort', el: 3329, r: 'Von Tortin', d: 'ZS' })],
        ratings: { 'st-1': 'orange' },
        onSelect: () => {},
      }),
    );
    const t = text(html);
    expect(t).toContain('Routes this section joins');
    expect(t).toContain('Each is rated from start to top.');
    expect(html).toContain('aria-label="La Rosablanche 3335 m, Be careful, Von Siviez, difficulty WS"');
    expect(html).toContain('aria-label="Mont Fort 3329 m, No verdict, Von Tortin, difficulty ZS"');
    expect(t).toContain('Von Tortin · ZS');
    // missing rating: the grey mark, never green
    expect(html).not.toContain('Favourable');
    const buttons = html.match(/<button\b[^>]*>/g) ?? [];
    expect(buttons).toHaveLength(2);
    for (const b of buttons) expect(b).toMatch(/min-h-\[44px\]/);
  });
});

const B3 = mkBulletin({ level: 3 });
const detail: TourDetail = climbTrack({ steep: (i) => (i >= 60 ? 2 : 0) });
const full = rateTrack(detail, [REGION], B3);

function card(over: Partial<Parameters<typeof VerdictCard>[0]> = {}): string {
  return renderToStaticMarkup(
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
      onEditing: () => {},
      onCut: () => {},
      suggestion: null,
      dayCovered: true,
      ...over,
    }),
  );
}

describe('verdict card on a section', () => {
  it('no "Turn around before the top" without a turnaround of your own', () => {
    const t = text(card({ section: true, risk: sectionRisk(full.risk) }));
    expect(t).not.toContain('Turn around before the top');
    expect(t).not.toContain('Edit your route');
    // a tour keeps it
    expect(text(card())).toContain('Turn around before the top');
  });

  it('keeps "Edit your route" when a section has a turnaround (from a favourite)', () => {
    const cut: DetailCut = { range: [0, 40], rating: null, pending: false };
    expect(text(card({ section: true, risk: sectionRisk(full.risk), cut }))).toContain('Edit your route');
  });

  it('a green section is never shown as Favourable: only this section is rated', () => {
    const green = rateTrack(climbTrack({ steep: () => 0 }), [REGION], B3);
    expect(green.risk.cls).toBe('green');
    const t = text(card({ section: true, risk: sectionRisk(green.risk) }));
    expect(t).toContain('No verdict');
    expect(t).toContain('Only this section is rated, not the way to and from it.');
    expect(t).not.toContain('Favourable');
  });
});

describe('verdict card: data that didn’t load (B8)', () => {
  it('no bulletin: says so, with a Retry', () => {
    const onRetryLive = vi.fn();
    const html = card({ risk: null, track: null, bulletin: null, bulletinState: 'error', onRetryLive });
    const t = text(html);
    expect(t).toContain('No verdict');
    expect(t).toContain('The avalanche bulletin didn’t load.');
    expect(t).toContain('Retry');
    expect(onRetryLive).not.toHaveBeenCalled();
  });

  it('bulletin in, tour data not: says the route couldn’t be rated, with a Retry', () => {
    const html = card({ risk: null, track: null, indexState: 'error', onRetryIndex: () => {} });
    const t = text(html);
    expect(t).toContain('No verdict');
    expect(t).toContain('Couldn’t rate this route: the tour data didn’t load.');
    expect(t).toContain('Retry');
  });

  it('no Retry while things only load, or once there is a verdict', () => {
    expect(text(card({ risk: null, track: null, bulletin: null, bulletinState: 'loading' }))).not.toContain('Retry');
    expect(text(card({ indexState: 'error', onRetryIndex: () => {} }))).not.toContain('Retry');
  });
});

describe('bulletin section states (B8)', () => {
  const section = (state: 'loading' | 'ok' | 'error' | 'none') =>
    text(
      renderToStaticMarkup(
        createElement(BulletinSection, { region: null, regionName: 'Bagnes', state, onRetry: () => {} }),
      ),
    );

  it('“didn’t load” (with a Retry) is not “no rating for this region”', () => {
    const error = section('error');
    expect(error).toContain('The bulletin didn’t load.');
    expect(error).toContain('Retry');
    const none = section('none');
    expect(none).toContain('SLF doesn’t rate this region today.');
    expect(none).not.toContain('Retry');
    expect(none).not.toContain('didn’t load');
  });

  it('keeps the SLF and White Risk links in every state', () => {
    for (const s of ['loading', 'ok', 'error', 'none'] as const) {
      const html = renderToStaticMarkup(createElement(BulletinSection, { region: null, regionName: '', state: s }));
      expect(html).toContain('https://www.slf.ch/en/avalanche-bulletin-and-snow-situation/');
      expect(html).toContain('https://whiterisk.ch');
    }
  });

  it('maps the app’s state', () => {
    expect(bulletinSectionState('loading', false, false)).toBe('loading');
    expect(bulletinSectionState('error', false, false)).toBe('error');
    expect(bulletinSectionState('ok', true, true)).toBe('ok');
    expect(bulletinSectionState('ok', true, false)).toBe('none');
    // a refresh failed but the last bulletin is still there
    expect(bulletinSectionState('error', true, true)).toBe('ok');
  });
});
