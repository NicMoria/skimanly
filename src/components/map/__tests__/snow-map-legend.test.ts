import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SnowMapGrid, SnowMapLayerId, SnowStation } from '@/lib/types';
import { NEW_SNOW_COLORS, SNOW_DEPTH_COLORS } from '../colors';
import { nearestStation, type NearestStation } from '../snow-layer';
import {
  NEW_SNOW_NO_VALUE_ALPHA,
  NEW_SNOW_NO_VALUE_COLOR,
  NO_VALUE_COLOR,
  SNOW_GRID_OPACITY,
  cmColor,
  cmSwatch,
  layerColors,
  layerSwatches,
  noValueSwatch,
  overWhite,
} from '../snowmap-image';
import SnowMapPanel, {
  LEGEND_OPEN_QUERY,
  SnowSpotCard,
  legendClasses,
  stationRowText,
  type SnowMapPanelProps,
} from '../SnowMapPanel';
import {
  SNOW_LAYER_TEXT,
  fmtDayTime,
  regionValuesText,
  snowGridStatusText,
  snowGridTimeText,
  snowLayerCaveat,
  snowNoValueText,
  snowPillTime,
  snowSpotLines,
  snowSpotValue,
  type SnowSpot,
} from '../snowmap-text';
import { makeGrid } from './snowmap-fixtures';

const NOW = Date.parse('2026-12-12T10:30:00Z'); // Sat 11:30 in Zurich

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
  time: new Date(NOW - 25 * 60e3).toISOString(),
  type: 'SNOW_FLAT',
  hn: [0, 23],
  ...extra,
});

const GRIDS: Record<SnowMapLayerId, SnowMapGrid> = {
  depth: makeGrid('depth', new Array(12).fill(20), {
    from: '2026-12-12T10:00:00Z',
    to: '2026-12-12T10:00:00Z',
    source: 'slf-imis+meteoswiss-kenda-ch1', // the model corrected by SLF's stations
    stations: 126,
  }),
  past24: makeGrid('past24', new Array(12).fill(12), {
    from: '2026-12-11T16:00:00Z',
    to: '2026-12-12T16:00:00Z',
    partForecast: true,
  }),
  past72: makeGrid('past72', new Array(12).fill(30), { from: '2026-12-09T16:00:00Z', to: '2026-12-12T16:00:00Z' }),
  next24: makeGrid('next24', new Array(12).fill(8), {
    from: '2026-12-12T15:00:00Z',
    to: '2026-12-13T15:00:00Z',
    run: '2026-12-12T12:00:00Z',
  }),
  next48: makeGrid('next48', new Array(12).fill(8), { from: '2026-12-12T15:00:00Z', to: '2026-12-14T15:00:00Z' }),
};

const panel = (p: Partial<SnowMapPanelProps> = {}) => {
  const layer = p.layer ?? 'depth';
  return renderToStaticMarkup(
    createElement(SnowMapPanel, {
      now: NOW,
      dailyCurrent: true,
      layer,
      grid: GRIDS[layer],
      gridStatus: 'ok',
      ...p,
    }),
  );
};
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

describe('times in Europe/Zurich', () => {
  it('formats weekday and clock in Zurich time, winter and summer', () => {
    expect(fmtDayTime('2026-12-12T10:00:00Z')).toBe('Sat 11:00'); // CET, UTC+1
    expect(fmtDayTime('2026-12-12T23:30:00Z')).toBe('Sun 00:30'); // the next day in Zurich already
    expect(fmtDayTime('2026-07-04T15:00:00Z')).toBe('Sat 17:00'); // CEST, UTC+2
    expect(fmtDayTime('2026-12-12T11:00:00+01:00')).toBe('Sat 11:00');
    expect(fmtDayTime('soon')).toBe('');
    expect(fmtDayTime(null)).toBe('');
  });

  it('writes each source’s time line', () => {
    expect(snowGridTimeText(GRIDS.depth)).toBe('SLF stations + MeteoSwiss model · Sat 11:00');
    // depth without the stations' correction: the model alone, and said so (true whether they didn't load on the
    // server or their readings were too old: never "didn't load" while the spot card names a station that did)
    const modelOnly = { ...GRIDS.depth, source: 'meteoswiss-kenda-ch1' as const, stations: 0 };
    expect(snowGridTimeText(modelOnly)).toBe('Model only — not corrected by stations · Sat 11:00');
    expect(snowGridTimeText(modelOnly)).not.toMatch(/didn’t load|didn't load/);
    // a response from before the stations (no `stations`)
    expect(snowGridTimeText({ ...modelOnly, stations: undefined })).toBe('Model, MeteoSwiss · Sat 11:00');
    expect(snowGridTimeText(GRIDS.past24)).toBe('SLF, per region · Fri 17:00 – Sat 17:00 · partly forecast');
    expect(snowGridTimeText(GRIDS.past72)).toBe('SLF, per region · Wed 17:00 – Sat 17:00');
    expect(snowGridTimeText(GRIDS.next24)).toBe('Forecast, MeteoSwiss ICON · Sat 16:00 – Sun 16:00');
    expect(snowGridTimeText(GRIDS.next48)).toBe('Forecast, MeteoSwiss ICON · Sat 16:00 – Mon 16:00');
    // unreadable times: the source alone
    expect(snowGridTimeText({ ...GRIDS.next24, from: 'x', to: 'y' })).toBe('Forecast, MeteoSwiss ICON');
  });

  it('says when there is no grid yet', () => {
    expect(snowGridStatusText('loading')).toBe('Loading snow map…');
    expect(snowGridStatusText(undefined)).toBe('Loading snow map…');
    expect(snowGridStatusText('error')).toBe('Snow map didn’t load.');
  });
});

describe('snow map legend per layer', () => {
  it('titles each layer', () => {
    expect(SNOW_LAYER_TEXT.depth.title).toBe('Snow depth (cm)');
    // SLF's day ends at 17:00, up to ~15 h before now: never "last 24 h" for the data (the chips keep the user's words)
    expect(SNOW_LAYER_TEXT.past24.title).toBe('New snow, 24 h (cm)');
    expect(SNOW_LAYER_TEXT.past72.title).toBe('New snow, 72 h (cm)');
    for (const l of ['past24', 'past72'] as const) {
      const { title, short, what } = SNOW_LAYER_TEXT[l];
      expect(`${title} ${short} ${what}`, l).not.toMatch(/last/i);
    }
    expect(SNOW_LAYER_TEXT.next24.title).toBe('New snow, next 24 h (cm)');
    expect(SNOW_LAYER_TEXT.next48.title).toBe('New snow, next 48 h (cm)');
    for (const l of Object.keys(GRIDS) as SnowMapLayerId[]) expect(panel({ layer: l })).toContain(SNOW_LAYER_TEXT[l].title);
  });

  it('shows both ramps from 1 cm (under 1 cm has no colour), each class as it looks on the map', () => {
    expect(legendClasses('depth').map((c) => c.label)).toEqual(['1', '25', '50', '100', '150', '200+']);
    expect(legendClasses('depth').map((c) => c.range)[0]).toBe('1–24 cm');
    // the raster's colours at its opacity over white, not the raw colours (those would read one or more classes low)
    expect(legendClasses('depth').map((c) => c.color)).toEqual(SNOW_DEPTH_COLORS.slice(1).map((c) => overWhite(c)));
    expect(legendClasses('depth').map((c) => c.color)).not.toContain(SNOW_DEPTH_COLORS[0]);
    expect(legendClasses('past72').map((c) => c.label)).toEqual(['1', '5', '10', '20', '30', '50', '80+']);
    expect(legendClasses('past72').map((c) => c.range)).toEqual([
      '1–4 cm',
      '5–9 cm',
      '10–19 cm',
      '20–29 cm',
      '30–49 cm',
      '50–79 cm',
      '80 cm or more',
    ]);
    expect(legendClasses('next24').map((c) => c.color)).toEqual(NEW_SNOW_COLORS.map((c) => overWhite(c)));
    expect(legendClasses('past24').map((c) => c.color)).toEqual(layerSwatches('past24').slice(1));
    const html = panel({ layer: 'next24' });
    expect(html).toContain('aria-label="New snow classes"');
    for (const r of ['1–4 cm', '80 cm or more']) expect(html).toContain(r);
  });

  it('depth: stations + model time line and the caveat; no station rows, ring or "measured" footer', () => {
    const t = text(panel({ layer: 'depth' }));
    expect(t).toContain('SLF stations + MeteoSwiss model · Sat 11:00');
    expect(t).toContain(
      'Estimates: can be well off, even next to a station. Tap the map for the nearest measurement. No colour: under 1 cm.',
    );
    for (const gone of ['52 +23', 'Ring', 'on a slope', 'No current measurement', 'SLF stations, 25 min ago', 'discs']) {
      expect(t, gone).not.toContain(gone);
    }
    // the model alone (no station correction): the time line says so
    const modelOnly = { ...GRIDS.depth, source: 'meteoswiss-kenda-ch1' as const, stations: 0 };
    const mo = text(panel({ layer: 'depth', grid: modelOnly }));
    expect(mo).toContain('Model only — not corrected by stations · Sat 11:00');
    // … and the legend's caveat is the model-alone one (the panel passes the grid it shows)
    expect(mo).toContain('Model only: it can differ a lot from the stations.');
    expect(mo).not.toContain('even next to a station');
    // the footer is the SLF link alone
    expect(t).toMatch(/SLF snow map\s*$/);
  });

  it('last 24 h: SLF per region, partly forecast; no station rows', () => {
    const t = text(panel({ layer: 'past24' }));
    expect(t).toContain('SLF, per region · Fri 17:00 – Sat 17:00 · partly forecast');
    expect(t).not.toContain('+23');
    expect(t).not.toContain('SLF stations, ');
    expect(t).toContain('Estimates. Snow varies a lot over short distances. Tap the map for the nearest measurement. No colour: under 1 cm.');
    expect(t).not.toContain(snowNoValueText('past24')); // no pixel without SLF numbers in this grid
  });

  it('explains the grey where SLF (or the model) has no value, and only then', () => {
    const holes = { ...GRIDS.past72, values: makeGrid('past72', [30, 254, ...new Array(10).fill(30)]).values, noValue: 254 };
    const html = panel({ layer: 'past72', grid: holes });
    expect(text(html)).toContain(snowNoValueText('past72'));
    expect(snowNoValueText('past72')).toMatch(/no SLF numbers for these days/);
    // the swatch is the solid grey as the map shows it (no hatch: it didn't survive the raster's resampling): on
    // new-snow layers the lighter, partly transparent grey, on depth the darker one
    expect(noValueSwatch('past72')).toBe(overWhite(NEW_SNOW_NO_VALUE_COLOR, (SNOW_GRID_OPACITY * NEW_SNOW_NO_VALUE_ALPHA) / 255));
    expect(noValueSwatch('depth')).toBe(overWhite(NO_VALUE_COLOR));
    expect(noValueSwatch('past72')).not.toBe(noValueSwatch('depth'));
    expect(html).toContain(`background:${noValueSwatch('past72')}`);
    const depthHoles = { ...GRIDS.depth, values: makeGrid('depth', [20, 254, ...new Array(10).fill(20)]).values, noValue: 254 };
    const dh = panel({ layer: 'depth', grid: depthHoles });
    expect(text(dh)).toContain(snowNoValueText('depth'));
    expect(dh).toContain(`background:${noValueSwatch('depth')}`);
    expect(html).not.toContain('repeating-linear-gradient');
    const model = { ...GRIDS.next24, values: holes.values, noValue: 254 };
    expect(text(panel({ layer: 'next24', grid: model }))).toContain(snowNoValueText('next24'));
    expect(snowNoValueText('next24')).toMatch(/no model value/);
    // the row names the grey the map draws (not the old hatch)
    expect(snowNoValueText('past72')).toMatch(/^Grey: /);
    expect(snowNoValueText('depth')).toMatch(/^Grey: /);
    // an older response without noValue: 254 is a value, no grey row
    const old = panel({ layer: 'past72', grid: { ...holes, noValue: undefined } });
    expect(text(old)).not.toContain(snowNoValueText('past72'));
    expect(old).not.toContain(`background:${noValueSwatch('past72')}`);
  });

  it('last 72 h and forecasts: no station lines', () => {
    for (const layer of ['past72', 'next24', 'next48'] as const) {
      const t = text(panel({ layer, dailyCurrent: false }));
      expect(t, layer).not.toContain('station');
      expect(t, layer).not.toContain('SLF stations');
      expect(t, layer).not.toContain('+N is the measured change only'); // nothing on the map uses +N
      expect(t, layer).toContain('SLF snow map');
    }
  });

  it('depth caveat: it can be well off even next to a station (a tap names the nearest one); the model alone can differ a lot', () => {
    // never "away from stations": the estimate at a station's own pixel can be ~60 cm off (7 cm measured, ~66 mapped)
    const generic = 'Estimates: can be well off, even next to a station. Tap the map for the nearest measurement. No colour: under 1 cm.';
    expect(generic).not.toMatch(/away from stations/i);
    expect(snowLayerCaveat('depth')).toBe(generic);
    expect(snowLayerCaveat('depth', GRIDS.depth)).toBe(generic);
    const modelOnly =
      'Estimates. Snow varies a lot over short distances. Model only: it can differ a lot from the stations. Tap the map for the nearest measurement. No colour: under 1 cm.';
    expect(snowLayerCaveat('depth', { ...GRIDS.depth, source: 'meteoswiss-kenda-ch1' })).toBe(modelOnly);
    // an unknown source is read as the model alone (the cautious reading)
    expect(snowLayerCaveat('depth', { ...GRIDS.depth, source: 'something-new' as never })).toBe(modelOnly);
    // a grid of another layer does not change the depth caveat
    expect(snowLayerCaveat('depth', GRIDS.past24)).toBe(generic);
    expect(snowLayerCaveat('past24', GRIDS.depth)).toBe(
      'Estimates. Snow varies a lot over short distances. Tap the map for the nearest measurement. No colour: under 1 cm.',
    );
    // no station row on 72 h and the forecasts: nothing to tap for
    for (const l of ['past72', 'next24', 'next48'] as const) expect(snowLayerCaveat(l), l).not.toContain('nearest measurement');
  });

  it('forecasts say how water becomes snow', () => {
    expect(snowLayerCaveat('next24')).toBe(
      'Estimates. Snow varies a lot over short distances. 1 mm of water ≈ 1 cm of snow. No colour: under 1 cm.',
    );
    expect(snowLayerCaveat('next48')).toContain('1 mm of water ≈ 1 cm of snow');
    expect(snowLayerCaveat('past24')).not.toContain('water');
    const t = text(panel({ layer: 'next48' }));
    expect(t).toContain('Forecast, MeteoSwiss ICON · Sat 16:00 – Mon 16:00');
    expect(t).toContain('1 mm of water ≈ 1 cm of snow.');
  });

  it('never labels a grid of another layer: loading until the right one is in', () => {
    const t = text(panel({ layer: 'past72', grid: GRIDS.past24, gridStatus: 'loading' }));
    expect(t).toContain('Loading snow map…');
    expect(t).not.toContain('Fri 17:00');
  });

  it('says when the grid didn’t load and offers Try again', () => {
    const html = panel({ layer: 'next24', grid: null, gridStatus: 'error', onRetryGrid: () => undefined });
    expect(text(html)).toContain('Snow map didn’t load.');
    expect(html).toContain('aria-label="Try again: snow map"');
    expect(panel({ layer: 'next24', grid: null, gridStatus: 'error' })).not.toContain('Try again');
    // one retry only: the stations have none here (their failure only drops the spot card's station row)
    const depth = panel({ layer: 'depth', grid: null, gridStatus: 'error', onRetryGrid: () => undefined });
    expect((depth.match(/Try again/g) ?? []).length).toBe(2); // its label and its text
    expect(depth).not.toContain('Try again: stations');
  });

  it('offers the layer chips when it can switch, the current one checked (a radio group)', () => {
    const html = panel({ layer: 'next48', onLayer: () => undefined });
    expect(html).toMatch(/role="radiogroup" aria-label="Snow map layer"/);
    expect(html).toMatch(/role="radio" aria-checked="true"[^>]*>(?:<[^>]+>)*Next 48 h</);
    expect((html.match(/aria-checked="true"/g) ?? []).length).toBe(1);
    expect((html.match(/role="radio"/g) ?? []).length).toBe(5);
    expect(html).not.toContain('aria-pressed');
    expect(panel({ layer: 'next48' })).not.toContain('Snow map layer');
  });

  it('chips sit fully inside the legend body (no negative margin clipping their 44 px tap targets)', () => {
    const html = panel({ layer: 'depth', onLayer: () => undefined });
    const group = /<div role="radiogroup"[^>]*class="([^"]*)"/.exec(html)?.[1] ?? '';
    expect(group).not.toMatch(/-mt-/);
  });

  it('folds to a short layer name with its ramp, or for SLF’s days with when they end, while a tour is open', () => {
    const short: Record<SnowMapLayerId, string> = {
      depth: 'Snow depth',
      past24: 'New snow 24 h',
      past72: 'New snow 72 h',
      next24: 'Forecast 24 h',
      next48: 'Forecast 48 h',
    };
    for (const layer of Object.keys(short) as SnowMapLayerId[]) {
      const html = panel({ layer, tour: 'st-1', onLayer: () => undefined });
      expect(html, layer).toContain(`>${short[layer]}<`);
      expect(html, layer).toContain('aria-expanded="false"');
      expect(html, layer).not.toContain(SNOW_LAYER_TEXT[layer].title);
      expect(html, layer).not.toContain('Snow map layer'); // the chips sit in the body
    }
    // past layers: the end of SLF's window instead of the ramp ("New snow 24 h · to Sat 17:00")
    const p24 = panel({ layer: 'past24', tour: 'st-1' });
    expect(text(p24)).toContain('New snow 24 h to Sat 17:00');
    expect(text(panel({ layer: 'past72', tour: 'st-1' }))).toContain('New snow 72 h to Sat 17:00');
    expect(p24).not.toContain(`background:${layerSwatches('past24')[1]}`);
    expect(snowPillTime('past24', null)).toBeNull();
    expect(snowPillTime('past24', GRIDS.past72)).toBeNull(); // another layer's grid
    expect(snowPillTime('next24', GRIDS.next24)).toBeNull();
    // the ramp (as it looks on the map) on the other layers
    expect(panel({ layer: 'next24', tour: 'st-1' })).toContain(`background:${layerSwatches('next24')[1]}`);
    expect(panel({ layer: 'past24', tour: 'st-1', grid: null })).toContain(`background:${layerSwatches('past24')[1]}`);
    // SLF's daily data out of date: the pill stays calm (no "+N measured only", no warning mark)
    for (const layer of ['depth', 'past24'] as const) {
      const stale = panel({ layer, tour: 'st-1', dailyCurrent: false });
      expect(stale, layer).not.toContain('measured only');
      expect(stale, layer).not.toContain('text-amber-700');
    }
    expect(text(panel({ layer: 'past24', tour: 'st-1', dailyCurrent: false }))).toContain('New snow 24 h to Sat 17:00');
  });

  it('keeps every control at least 44 px tall on every layer', () => {
    for (const layer of Object.keys(GRIDS) as SnowMapLayerId[]) {
      const html = panel({
        layer,
        onLayer: () => undefined,
        grid: null,
        gridStatus: 'error',
        onRetryGrid: () => undefined,
      });
      const controls = html.match(/<(button|a)\b[^>]*>/g) ?? [];
      expect(controls.length, layer).toBeGreaterThanOrEqual(8); // header, 5 chips, Try again, link
      for (const c of controls) expect(c, `${layer} ${c}`).toMatch(/\bh-11\b/);
    }
  });
});

describe('snow map spot card', () => {
  const spot = (s: Partial<SnowSpot> = {}): SnowSpot => ({ layer: 'past24', state: 'ok', cm: 35, ...s });

  it('says the value as an estimate', () => {
    expect(snowSpotValue(spot())).toBe('≈ 35 cm');
    expect(snowSpotValue(spot({ cm: 253, capped: true }))).toBe('253 cm or more'); // at the cap: never a bare number
    expect(snowSpotValue(spot({ layer: 'depth', cm: 506, capped: true }))).toBe('506 cm or more');
    expect(snowSpotValue(spot({ cm: 0 }))).toBe('Under 1 cm');
    expect(snowSpotValue(spot({ cm: 0.49 }))).toBe('Under 1 cm');
    expect(snowSpotValue(spot({ cm: -2 }))).toBe('Under 1 cm'); // settling
    expect(snowSpotValue(spot({ state: 'none', cm: null }))).toBe('No data here');
    expect(snowSpotValue(spot({ cm: null }))).toBe('No data here');
    expect(snowSpotValue(spot({ state: 'loading' }))).toBe('Loading…');
  });

  it('a blended 0.5–0.99 cm is drawn in the first class: the number, the swatch and the image pixel agree', () => {
    for (const layer of ['depth', 'past24', 'next24'] as const) {
      for (const cm of [0.5, 0.656, 0.99]) {
        // what the image paints for it (gridRgba: Math.round → gridClass → layerColors) and the card's swatch
        expect(cmColor(layer, cm), `${layer} ${cm}`).toBe(layerColors(layer)[1]);
        expect(cmSwatch(layer, cm), `${layer} ${cm}`).toBe(layerSwatches(layer)[1]);
        expect(snowSpotValue(spot({ layer, cm })), `${layer} ${cm}`).toBe('≈ 1 cm');
      }
      // under 0.5 cm: no colour, no swatch, "Under 1 cm"
      expect(cmColor(layer, 0.49)).toBeNull();
      expect(cmSwatch(layer, 0.49)).toBeNull();
      expect(snowSpotValue(spot({ layer, cm: 0.49 }))).toBe('Under 1 cm');
    }
  });

  it('past layers: SLF’s window, the spot’s height, SLF’s numbers for the region and what the value is', () => {
    const lines = snowSpotLines(
      spot({
        elevation: 2437,
        region: { name: 'Davos', at: [[1500, 29], [2500, 41]] },
        partForecast: true,
        from: '2026-12-11T16:00:00Z',
        to: '2026-12-12T16:00:00Z',
      }),
    );
    expect(lines).toEqual([
      'New snow, 24 h · here, ~2400 m',
      'SLF, Fri 17:00 – Sat 17:00 · partly forecast',
      'SLF for Davos: 29 cm at 1500 m, 41 cm at 2500 m',
      'Estimate from SLF’s numbers for the region, spread by height.',
    ]);
    // at 07:30 on Sunday the card still names Saturday's 17:00 end: the night's snow is not in it
    expect(snowSpotLines(spot({ layer: 'past72', from: '2026-12-09T16:00:00Z', to: '2026-12-12T16:00:00Z' }))).toEqual([
      'New snow, 72 h',
      'SLF, Wed 17:00 – Sat 17:00',
      'Estimate from SLF’s numbers for the region, spread by height.',
    ]);
    // inside Switzerland, but SLF gives no numbers there: said so, never "no snow"
    expect(
      snowSpotLines(spot({ state: 'none', cm: null, missing: true, from: '2026-12-11T16:00:00Z', to: '2026-12-12T16:00:00Z' })),
    ).toEqual(['New snow, 24 h', 'SLF, Fri 17:00 – Sat 17:00', 'SLF gives no new-snow numbers here for these days.']);
    expect(regionValuesText({ at: [[2000, 12]] })).toBe('SLF for this region: 12 cm at 2000 m');
    expect(regionValuesText({ name: 'X', at: [] })).toBeNull();
    expect(regionValuesText(null)).toBeNull();
  });

  it('model layers: a caveat on the card itself (the legend folds meanwhile), no height', () => {
    expect(snowSpotLines(spot({ layer: 'depth', cm: 120, elevation: 2400 }))).toEqual([
      'Snow depth',
      'Model estimate (MeteoSwiss, ~1.5 km): it can differ a lot from the stations.',
    ]);
    // depth corrected by SLF's stations; the model alone when they didn't load
    expect(snowSpotLines(spot({ layer: 'depth', cm: 60, source: 'slf-imis+meteoswiss-kenda-ch1', stations: 126 }))).toEqual([
      'Snow depth',
      'Estimate from SLF stations and the MeteoSwiss model (~1.5 km). It can differ a lot from what a station measures.',
    ]);
    expect(snowSpotLines(spot({ layer: 'depth', cm: 60, source: 'meteoswiss-kenda-ch1', stations: 0 }))).toEqual([
      'Snow depth',
      'Model only (MeteoSwiss, ~1.5 km), not corrected by stations. It can differ a lot from them.',
    ]);
    expect(snowSpotLines(spot({ layer: 'depth', cm: 60, source: 'meteoswiss-kenda-ch1' }))).toEqual([
      'Snow depth',
      'Model estimate (MeteoSwiss, ~1.5 km): it can differ a lot from the stations.',
    ]);
    expect(snowSpotLines(spot({ layer: 'next24', cm: 12 }))).toEqual([
      'Forecast, next 24 h',
      'Model forecast (MeteoSwiss, ~2 km). 1 mm of water ≈ 1 cm of snow.',
    ]);
    expect(snowSpotLines(spot({ layer: 'next48', state: 'loading' }))).toEqual(['Forecast, next 48 h']);
    expect(snowSpotLines(spot({ layer: 'depth', state: 'none', cm: null, missing: true }))).toEqual([
      'Snow depth',
      'No model value here.',
    ]);
  });

  it('renders the card with a 44 px close button and folds the legend meanwhile', () => {
    const card = renderToStaticMarkup(
      createElement(SnowSpotCard, {
        spot: spot({ elevation: 2437, region: { name: 'Davos', at: [[1500, 29], [2500, 41]] } }),
        onClose: () => undefined,
      }),
    );
    const t = text(card);
    expect(card).toContain('aria-label="Snow at this spot"');
    expect(t).toContain('≈ 35 cm');
    expect(t).toContain('New snow, 24 h · here, ~2400 m');
    expect(t).toContain('SLF for Davos: 29 cm at 1500 m, 41 cm at 2500 m');
    expect(card).toMatch(/<button[^>]*aria-label="Close"[^>]*\bh-11 w-11\b|<button[^>]*\bh-11 w-11\b[^>]*aria-label="Close"/);
    expect(card).toContain(`background:${layerSwatches('past24')[5]}`); // its class, as it looks on the map and legend
    const depthCard = text(
      renderToStaticMarkup(createElement(SnowSpotCard, { spot: spot({ layer: 'depth', cm: 110 }), onClose: () => undefined })),
    );
    expect(depthCard).toContain('≈ 110 cm');
    expect(depthCard).toContain('it can differ a lot from the stations');

    // no area under the spot: no area line
    expect(card).not.toContain('Wildlife or firing area');

    const html = panel({ layer: 'past24', spot: spot() });
    expect(html).toContain('Snow at this spot');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain(SNOW_LAYER_TEXT.past24.title);
  });

  it('offers the rules of a wildlife or firing area under the spot as a 44 px line (regression)', () => {
    let opened = 0;
    const card = renderToStaticMarkup(
      createElement(SnowSpotCard, { spot: spot(), onClose: () => undefined, onArea: () => opened++ }),
    );
    expect(text(card)).toContain('Wildlife or firing area here · Rules');
    expect(card).toMatch(/<button[^>]*\bmin-h-11\b[^>]*>.*Wildlife or firing area here/);
    // the panel passes it on to the spot card
    expect(panel({ layer: 'past24', spot: spot(), onSpotArea: () => undefined })).toContain('Wildlife or firing area here');
    expect(panel({ layer: 'past24', spot: spot() })).not.toContain('Wildlife or firing area here');
    expect(opened).toBe(0);
  });
});

describe('the spot card’s nearest station row', () => {
  const spot = (s: Partial<SnowSpot> = {}): SnowSpot => ({ layer: 'depth', state: 'ok', cm: 140, ...s });
  const WFJ = st('WFJ2', { label: 'Weissfluhjoch', elevation: 2540, hs: 152.4, hs24: 3, hn: [0, 23] });
  const near = (layer: SnowMapLayerId, dailyCurrent = true): NearestStation =>
    nearestStation([WFJ], 8, 46.5 - 3.1 / 111.195, layer, NOW, dailyCurrent)!;
  const card = (s: SnowSpot, station: NearestStation | null, dailyCurrent = true) =>
    renderToStaticMarkup(createElement(SnowSpotCard, { spot: s, onClose: () => undefined, station, now: NOW, dailyCurrent }));

  it('depth: "Nearest station · 152 cm", then its name, height, distance and age', () => {
    expect(stationRowText(near('depth'), 'depth', NOW, true)).toEqual([
      'Nearest station · 152 cm',
      'Weissfluhjoch, 2540 m · 3.1 km away · 25 min ago',
    ]);
    const html = card(spot(), near('depth'));
    const t = text(html);
    expect(t).toContain('Nearest station · 152 cm');
    expect(t).toContain('Weissfluhjoch, 2540 m · 3.1 km away · 25 min ago');
    // under a hairline, after the estimate's lines
    expect(html).toMatch(/<div class="border-t border-slate-900\/10[^"]*"><p class="[^"]*text-\[13px\] font-semibold[^"]*text-slate-900[^"]*">Nearest station · 152 cm<\/p><p class="[^"]*text-\[12px\][^"]*text-slate-500[^"]*">Weissfluhjoch/);
    expect(t.indexOf('It can differ a lot')).toBeLessThan(t.indexOf('Nearest station'));
    // the code when there is no name; never a negative depth
    const coded = { ...near('depth'), station: { ...WFJ, label: '' }, value: -2 };
    expect(stationRowText(coded, 'depth', NOW, true)).toEqual(['Nearest station · 0 cm', 'WFJ2, 2540 m · 3.1 km away · 25 min ago']);
  });

  it('last 24 h: "Nearest station · +23 cm in 24 h", "measured change only" while SLF’s daily value is out of date', () => {
    expect(stationRowText(near('past24'), 'past24', NOW, true)).toEqual([
      'Nearest station · +23 cm in 24 h',
      'Weissfluhjoch, 2540 m · 3.1 km away · 25 min ago',
    ]);
    const stale = near('past24', false);
    expect(stale.value).toBe(3);
    expect(stationRowText(stale, 'past24', NOW, false)).toEqual([
      'Nearest station · +3 cm in 24 h',
      'Weissfluhjoch, 2540 m · 3.1 km away · 25 min ago · measured change only',
    ]);
    const t = text(card(spot({ layer: 'past24', cm: 20 }), stale, false));
    expect(t).toContain('Nearest station · +3 cm in 24 h');
    expect(t).toContain('25 min ago · measured change only');
  });

  it('no row on 72 h and the forecasts, while the stations load or failed, or none is in reach', () => {
    for (const layer of ['past72', 'next24', 'next48'] as const) {
      expect(nearestStation([WFJ], 8, 46.5, layer, NOW, true), layer).toBeNull();
      expect(stationRowText(near('depth'), layer, NOW, true), layer).toBeNull();
      expect(text(card(spot({ layer, cm: 12 }), near('depth'))), layer).not.toContain('Nearest station');
    }
    expect(nearestStation(null, 8, 46.5, 'depth', NOW, true)).toBeNull(); // loading or failed: no stations
    expect(nearestStation([WFJ], 8, 47, 'depth', NOW, true)).toBeNull(); // 55 km away
    expect(card(spot(), null)).not.toContain('Nearest station');
    expect(card(spot(), null)).not.toContain('border-t');
  });

  it('the panel passes the station on to the spot card', () => {
    const html = panel({ layer: 'depth', spot: spot(), spotStation: near('depth') });
    expect(text(html)).toContain('Nearest station · 152 cm');
    expect(text(panel({ layer: 'depth', spot: spot() }))).not.toContain('Nearest station');
  });
});

describe('the legend starts folded on a phone, open on a wide screen', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const stubWide = (wide: boolean) => {
    const queries: string[] = [];
    vi.stubGlobal('window', {
      matchMedia: (q: string) => {
        queries.push(q);
        return { matches: wide, media: q };
      },
    });
    return queries;
  };

  it('folded to its pill when the wide-screen query does not match (a phone)', () => {
    const queries = stubWide(false);
    const html = panel({ layer: 'depth' });
    expect(queries).toContain(LEGEND_OPEN_QUERY);
    expect(LEGEND_OPEN_QUERY).toBe('(min-width: 768px)');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('>Snow depth<');
    expect(html).not.toContain(SNOW_LAYER_TEXT.depth.title);
  });

  it('open when it matches (a wide screen)', () => {
    stubWide(true);
    const html = panel({ layer: 'depth' });
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain(SNOW_LAYER_TEXT.depth.title);
  });

  it('a tour open folds it either way', () => {
    stubWide(true);
    expect(panel({ layer: 'depth', tour: 'st-1' })).toContain('aria-expanded="false"');
  });
});
