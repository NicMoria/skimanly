import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { STATION_MAX_AGE_H } from '@/lib/conditions';
import type { MapOverlays, SnowStation } from '@/lib/types';

// Modal portals into document.body (null on the server): render its content inline.
vi.mock('../../Modal', () => ({
  default: ({ children, footer }: { children?: ReactNode; footer?: ReactNode }) =>
    createElement('div', null, children, footer),
}));

import LayersSheet, { METEOSWISS_URL } from '../../LayersSheet';
import { stationColor } from '../snow-layer';
import { STATION_FILL, layerSwatches } from '../snowmap-image';
import SnowMapPanel, {
  SLF_SNOW_MAP_URL,
  StationCard,
  dailyNotice,
  foldForTour,
  oldDailyText,
  popupInFront,
  snowSourceText,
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
      stations: [st('A')],
      now: NOW,
      dailyCurrent: true,
      dailyLastDate: '2026-12-10',
      selected: null,
      onCloseStation: () => undefined,
      ...p,
    }),
  );

const card = (s: SnowStation, dailyCurrent = true, dailyLastDate: string | null = '2026-12-10') =>
  renderToStaticMarkup(createElement(StationCard, { station: s, now: NOW, dailyCurrent, dailyLastDate, onClose: () => undefined }));
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('snow depth legend', () => {
  it('shows the classes, the source with its age and a link to SLF’s snow map', () => {
    const html = panel();
    expect(html).toContain('Snow depth (cm)');
    for (const label of ['1', '25', '50', '100', '150', '200+']) expect(html).toContain(`>${label}<`);
    expect(html).not.toContain('>0<'); // under 1 cm has no colour on the map: no "0" swatch
    expect(html).toContain('No current measurement');
    expect(html).toContain('SLF stations, 25 min ago');
    expect(html).toContain(`href="${SLF_SNOW_MAP_URL}"`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('SLF snow map');
    expect(html).toContain('Estimates. It can be well off, even next to a station; the discs are the measurements.');
  });

  it('says why there is nothing to show', () => {
    expect(snowSourceText([], NOW, null, 'loading')).toBe('Loading SLF stations…');
    expect(snowSourceText([], NOW, null, 'error')).toBe('SLF stations didn’t load.');
    expect(snowSourceText([], NOW)).toBe('No SLF station data right now.');
    expect(snowSourceText([st('A', { time: null })], NOW, ago(2))).toBe('SLF stations, updated 2 h ago');
    expect(panel({ stations: [], status: 'error', onRetry: () => undefined })).toContain('Try again');
  });

  it('says when SLF’s new-snow data is out of date', () => {
    expect(panel({ dailyLastDate: '2026-12-07', dailyCurrent: false })).toContain(
      'SLF’s new-snow data is out of date: +N is the measured change only.',
    );
    expect(panel()).not.toContain('out of date');
  });

  it('says when SLF’s new-snow data didn’t load (the daily feed is down), not only when it is old', () => {
    // TourMap passes dailyLastDate null when the report has no dailyDates (or SkitourApp doesn't pass them)
    for (const p of [{ dailyLastDate: null }, { dailyLastDate: undefined }]) {
      const html = panel({ ...p, dailyCurrent: false });
      expect(html).toContain('SLF’s new-snow data didn’t load: +N is the measured change only.');
      expect(html).not.toContain('out of date');
    }
    expect(dailyNotice([st('A')], false, null)).toMatch(/didn’t load/);
    expect(dailyNotice([st('A')], true, null)).toBeNull();
    // no stations: nothing to qualify (the source line says why)
    expect(dailyNotice([], false, null)).toBeNull();
  });

  it('marks slope stations in the legend', () => {
    expect(text(panel())).toContain('Ring: on a slope, less representative');
  });

  it('can shrink and scroll above a low sheet: the body scrolls, the header stays', () => {
    const html = panel({ dailyCurrent: false, dailyLastDate: '2026-12-07' });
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

  it('folded, it still says when "+N" is only the measured change', () => {
    expect(panel({ tour: 'st-1' })).not.toContain('measured only');
    const off = panel({ tour: 'st-1', dailyCurrent: false, dailyLastDate: null });
    expect(off).toContain('+N measured only');
    expect(off).toContain('didn’t load: +N is the measured change only.');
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
  });

  it('folds to its title while a station card is open', () => {
    const html = panel({ selected: st('A') });
    expect(html).not.toContain('Snow depth (cm)');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Station A');
  });

  it('keeps every control at least 44 px tall', () => {
    const html = panel({ stations: [], status: 'error', onRetry: () => undefined });
    const controls = html.match(/<(button|a)\b[^>]*>/g) ?? [];
    expect(controls.length).toBeGreaterThanOrEqual(3);
    for (const c of controls) expect(c, c).toMatch(/\bh-11\b/);
    expect(card(st('A'))).toMatch(/<button[^>]*\bh-11 w-11\b/);
  });
});

describe('station card', () => {
  it('shows name, elevation, depth, 24 h new snow and when SLF measured it', () => {
    const html = card(st('A'));
    expect(html).toContain('Station A');
    expect(html).toContain('2450 m');
    expect(html).toContain('52 cm');
    expect(html).toContain('+23 cm');
    expect(html).toContain('SLF, 25 min ago');
    expect(html).not.toContain('Measured on a slope');
    // the swatch is the disc's colour on the map (52 cm: class 3, as the raster and legend show it)
    expect(html).toContain(`background:${stationColor(STATION_FILL, 0, 3)}`);
    expect(stationColor(STATION_FILL, 0, 3)).toBe(layerSwatches('depth')[3]);
  });

  it('uses the measured change only when SLF’s daily data is out of date, and shows SLF’s old value with its date', () => {
    const html = card(st('A', { hn: [0, 23] }), false, '2026-12-08');
    const t = text(html);
    expect(t).toContain('+3 cm');
    expect(t).toContain('Measured change only');
    // the tour page's station flags still count SLF's last value: the card shows it, dated, so the two agree
    expect(t).toContain('SLF model, 24 h to 07:00 Tue 8 Dec: +23 cm');
    expect(oldDailyText(st('A', { hn: [0, 23] }), true, '2026-12-08')).toBeNull();
    expect(oldDailyText(st('A', { hn: [0, null] }), false, '2026-12-08')).toBeNull();
    expect(oldDailyText(st('A', { hn: undefined }), false, null)).toBeNull();
  });

  it('says "Measured change only" when SLF’s daily data didn’t load', () => {
    const t = text(card(st('A', { hn: undefined }), false, null));
    expect(t).toContain('+3 cm');
    expect(t).toContain('Measured change only');
    expect(t).not.toContain('SLF model');
    expect(text(card(st('A')))).not.toContain('Measured change only');
  });

  it('says when a station measures on a slope', () => {
    expect(card(st('S', { type: 'SNOW_SLOPE' }))).toContain('Measured on a slope, less representative');
  });

  it('shows no values for an old measurement', () => {
    const html = card(st('OLD', { hs: 150, time: ago(STATION_MAX_AGE_H + 12) }));
    expect(html).toContain('Last measured 2 days ago: too old to show.');
    expect(html).not.toContain('150 cm');
    expect(html).not.toContain('+23');
    expect(card(st('NT', { time: null }))).toContain('Measurement time unknown');
  });
});

describe('Escape with a station card open', () => {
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
