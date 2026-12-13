import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { MapOverlays, SnowStation } from '@/lib/types';

// Modal portals into document.body (null on the server): render its content inline.
vi.mock('../../Modal', () => ({
  default: ({ children, footer }: { children?: ReactNode; footer?: ReactNode }) =>
    createElement('div', null, children, footer),
}));

import LayersSheet, { METEOSWISS_URL } from '../../LayersSheet';
import { NEW_SNOW_COLORS } from '../colors';
import { nearestStation } from '../snow-layer';
import { layerSwatches, overWhite } from '../snowmap-image';
import SnowMapPanel, {
  SLF_SNOW_MAP_URL,
  SnowSpotCard,
  foldForTour,
  popupInFront,
  type LegendFold,
  type SnowMapPanelProps,
} from '../SnowMapPanel';

const NOW = Date.parse('2026-12-10T09:00:00Z');
const ago = (h: number) => new Date(NOW - h * 3600e3).toISOString();

const st = (code: string, extra: Partial<SnowStation> = {}): SnowStation => ({
  code,
  label: `Station ${code}`,
  lat: 46.5,
  lon: 8,
  elevation: 2450,
  hs: 52,
  hs24: 3,
  ta: -5,
  vw: 10,
  vwMax: 20,
  time: ago(25 / 60),
  type: 'SNOW_FLAT',
  hn: [0, 23],
  ...extra,
});

const panel = (p: Partial<SnowMapPanelProps> = {}) =>
  renderToStaticMarkup(
    createElement(SnowMapPanel, {
      now: NOW,
      dailyCurrent: true,
      ...p,
    }),
  );

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('snow depth legend', () => {
  it('shows the classes, the caveat and a link to SLF’s snow map', () => {
    const html = panel();
    expect(html).toContain('Snow depth (cm)');
    for (const label of ['1', '25', '50', '100', '150', '200+']) expect(html).toContain(`>${label}<`);
    expect(html).not.toContain('>0<'); // under 1 cm has no colour on the map: no "0" swatch
    expect(html).toContain(`href="${SLF_SNOW_MAP_URL}"`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('SLF snow map');
    expect(html).toContain('Estimates: can be well off, even next to a station. Tap the map for the nearest measurement.');
  });

  it('has no station rows, notices or footer line (stations are not drawn)', () => {
    for (const p of [{}, { dailyCurrent: false }, { tour: 'st-1', dailyCurrent: false }] as Partial<SnowMapPanelProps>[]) {
      const t = text(panel(p));
      for (const gone of [
        'No current measurement',
        'Ring: on a slope',
        'SLF stations,',
        'Loading SLF stations',
        'out of date',
        'didn’t load: +N',
        'measured only',
        '+N',
        'Try again: stations',
      ]) {
        expect(t, gone).not.toContain(gone);
      }
    }
  });

  it('can shrink and scroll above a low sheet: the body scrolls, the header stays', () => {
    const html = panel({ dailyCurrent: false });
    const section = /<section aria-label="Snow map legend" class="([^"]*)"/.exec(html)?.[1] ?? '';
    expect(section.split(' ')).toEqual(expect.arrayContaining(['flex', 'min-h-0', 'flex-col']));
    expect(section.split(' ')).not.toContain('shrink-0');
    const header = /<button[^>]*aria-expanded="true"[^>]*class="([^"]*)"/.exec(html)?.[1] ?? '';
    expect(header.split(' ')).toEqual(expect.arrayContaining(['shrink-0', 'h-11']));
    const body = /<div id="[^"]*" class="([^"]*)"/.exec(html)?.[1] ?? '';
    expect(body.split(' ')).toEqual(expect.arrayContaining(['min-h-0', 'overflow-y-auto', 'overscroll-contain']));
  });

  it('folds while a tour is open, so it doesn’t cover the route', () => {
    const html = panel({ tour: 'st-1' });
    expect(html).not.toContain('Snow depth (cm)');
    expect(html).toContain('aria-expanded="false"');
    expect(panel({ tour: null })).toContain('Snow depth (cm)');
  });

  it('fold state: a tour folds it, tapping opens it, another tour folds it again, closing restores it', () => {
    const start: LegendFold = { open: true, tour: null, openBefore: true };
    const a = foldForTour(start, 'st-1');
    expect(a.open).toBe(false);
    expect(foldForTour(a, 'st-1')).toBe(a); // same tour: unchanged
    const opened = { ...a, open: true }; // tap on the title
    expect(foldForTour(opened, 'st-1').open).toBe(true);
    expect(foldForTour(opened, 'st-2').open).toBe(false);
    expect(foldForTour(foldForTour(opened, 'st-2'), null).open).toBe(true); // back as before the first tour
    // folded by hand before: stays folded after the tour closes
    const byHand = foldForTour(foldForTour({ open: false, tour: null, openBefore: true }, 'st-1'), null);
    expect(byHand.open).toBe(false);
    // started folded (a phone): closing a tour leaves it folded
    expect(foldForTour(foldForTour({ open: false, tour: null, openBefore: false }, 'st-1'), null).open).toBe(false);
  });

  it('folds to its title while a spot card is open, the card naming the nearest station', () => {
    const spotStation = nearestStation([st('A')], 8, 46.5, 'depth', NOW, true);
    const html = panel({ spot: { layer: 'depth', state: 'ok', cm: 60 }, spotStation });
    expect(html).not.toContain('Snow depth (cm)');
    expect(html).toContain('aria-expanded="false"');
    expect(text(html)).toContain('Nearest station · 52 cm');
    expect(text(html)).toContain('Station A, 2450 m · under 0.1 km away · 25 min ago'); // a tap on it: never "0 km away"
  });

  it('keeps every control at least 44 px tall', () => {
    const html = panel({ grid: null, gridStatus: 'error', onRetryGrid: () => undefined });
    const controls = html.match(/<(button|a)\b[^>]*>/g) ?? [];
    expect(controls.length).toBeGreaterThanOrEqual(3);
    for (const c of controls) expect(c, c).toMatch(/\bh-11\b/);
    const card = renderToStaticMarkup(
      createElement(SnowSpotCard, { spot: { layer: 'depth', state: 'ok', cm: 60 }, onClose: () => undefined }),
    );
    expect(card).toMatch(/<button[^>]*\bh-11 w-11\b/);
  });
});

describe('Escape with a snow card open', () => {
  /** A fake element: `closest(sel)` matches when one of `on` is in the selector list. */
  const el = (on: string[], parentHasCombobox = false) =>
    ({
      closest: (sel: string) => (sel.split(',').some((x) => on.includes(x.trim())) ? {} : null),
      parentElement: { querySelector: (sel: string) => (parentHasCombobox && sel === '[role="combobox"]' ? {} : null) },
    }) as unknown as Element;
  const doc = (active: Element | null, present: string[] = []) =>
    ({
      activeElement: active,
      querySelector: (sel: string) => (sel.split(',').some((x) => present.includes(x.trim())) ? {} : null),
    }) as unknown as Pick<Document, 'querySelector' | 'activeElement'>;

  it('leaves it to the day menu, the search or a modal in front', () => {
    expect(popupInFront(doc(null, ['[role="menu"]']))).toBe(true); // day menu open, wherever the focus is
    expect(popupInFront(doc(null, ['[role="dialog"][aria-modal="true"]']))).toBe(true);
    expect(popupInFront(doc(el(['[role="combobox"]'])))).toBe(true); // in the search field
    expect(popupInFront(doc(el(['[role="listbox"]'])))).toBe(true); // on a search result
    expect(popupInFront(doc(el([], true)))).toBe(true); // the search's close button
    expect(popupInFront(doc(el(['[aria-haspopup][aria-expanded="true"]'])))).toBe(true); // the day menu's button
  });

  it('closes the card otherwise, also from inside the snow panel', () => {
    expect(popupInFront(doc(null))).toBe(false);
    expect(popupInFront(doc(el([])))).toBe(false);
    expect(popupInFront(doc(el(['.skt-snow', '[aria-haspopup][aria-expanded="true"]'])))).toBe(false);
  });
});

describe('Map layers sheet', () => {
  const overlays = (snow: boolean): MapOverlays => ({
    slope: false,
    skiRoutes: true,
    restricted: false,
    access: false,
    danger: false,
    snow,
  });
  const sheet = (snow: boolean, p: Partial<Parameters<typeof LayersSheet>[0]> = {}) =>
    renderToStaticMarkup(
      createElement(LayersSheet, {
        open: true,
        onClose: () => undefined,
        overlays: overlays(snow),
        onOverlays: () => undefined,
        ...p,
      }),
    );
  const html = sheet(true);

  it('shows every new-snow class in its swatch row, from 1 cm (no white "0" swatch left from the station discs)', () => {
    const on = sheet(true);
    for (const c of NEW_SNOW_COLORS) expect(on.includes(c) || on.includes(overWhite(c)), c).toBe(true);
    expect(layerSwatches('past24').slice(1)).toHaveLength(NEW_SNOW_COLORS.length);
  });

  it('offers the snow map and credits SLF and MeteoSwiss for it', () => {
    expect(html).toContain('>Snow map<');
    expect(html).toContain('Depth, new snow and forecast');
    expect(html).not.toContain('Snow stations');
    expect(html).toContain('Snow data © SLF (CC BY 4.0)');
    expect(text(html)).toContain('Snow model © MeteoSwiss (CC BY 4.0)');
    expect(html).toContain(`href="${METEOSWISS_URL}"`);
    expect(text(html)).toContain('never changes a verdict');
  });

  it('shows the layer chips under the switch while the snow map is on, the chosen one checked', () => {
    const on = sheet(true, { snowLayer: 'past72', onSnowLayer: () => undefined });
    expect(on).toContain('aria-label="Snow map layer"');
    expect(on).toContain('role="radiogroup"');
    const chips = [
      ...on.matchAll(/<button type="button" role="radio" aria-checked="(true|false)"[^>]*>(?:<[^>]+>)*([^<]+)</g),
    ].map((m) => [m[2], m[1]]);
    expect(chips).toEqual([
      ['Depth', 'false'],
      ['Last 24 h', 'false'],
      ['Last 72 h', 'true'],
      ['Next 24 h', 'false'],
      ['Next 48 h', 'false'],
    ]);
    const radios = on.match(/<button type="button" role="radio"[^>]*>/g) ?? [];
    expect(radios).toHaveLength(5);
    for (const b of radios) expect(b).toMatch(/\bh-11\b/);
    // one tab stop: the checked chip (arrow keys move the choice)
    expect(radios.map((b) => /tabindex="(-?\d)"/.exec(b)?.[1])).toEqual(['-1', '-1', '0', '-1', '-1']);
    // off, or no way to change it: no chips
    expect(sheet(false, { snowLayer: 'past72', onSnowLayer: () => undefined })).not.toContain('Snow map layer');
    expect(sheet(true)).not.toContain('Snow map layer');
  });
});
