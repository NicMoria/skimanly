import { createExpression, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';
import { STATION_MAX_AGE_H } from '@/lib/conditions';
import type { MapOverlays, SnowStation } from '@/lib/types';
import { stationNewSnowText } from '../../ConditionsSections';
import { NEW_SNOW_COLORS, NEW_SNOW_ZERO, ROUTE_BLUE, SNOW_DEPTH_COLORS, SNOW_NO_DATA } from '../colors';
import {
  NEW_SNOW_STEPS,
  SNOW_DEPTH_STEPS,
  SNOW_NO_CLASS,
  dailySnowState,
  newSnowClass,
  newSnowClassColor,
  newestMeasurement,
  snowClassColor,
  snowDepthClass,
  snowStationMode,
  snowStationView,
  snowToGeoJSON,
  stationColor,
  stationCurrent,
  stationNewSnow24,
} from '../snow-layer';
import { EMPTY_IMAGE_URL, SNOW_GRID_OPACITY, STATION_FILL, STATION_RING, layerColors, layerSwatches } from '../snowmap-image';
import {
  L,
  METEOSWISS_ATTR,
  NET_SNOW_CASING_ZOOM,
  OVERLAY_LAYERS,
  S,
  SNOW_GRID_PLACEHOLDER,
  SNOW_STATION_LAYERS,
  buildStyle,
  netPaint,
  snowSelFilter,
} from '../style';

const NOW = Date.parse('2026-12-10T09:00:00Z');
const ago = (h: number) => new Date(NOW - h * 3600e3).toISOString();

const st = (code: string, extra: Partial<SnowStation> = {}): SnowStation => ({
  code,
  label: `Station ${code}`,
  lat: 46.5,
  lon: 8,
  elevation: 2200,
  hs: 80,
  hs24: 0,
  ta: -5,
  vw: 10,
  vwMax: 20,
  time: ago(0.5),
  type: 'SNOW_FLAT',
  ...extra,
});

type Evaluable = { evaluate: (g: { zoom: number }, f: { properties: Record<string, unknown> }) => unknown };

const props = (fc: ReturnType<typeof snowToGeoJSON>, i = 0) => fc.features[i].properties as Record<string, unknown>;

describe('snow depth classes', () => {
  it('has one colour per class, light to dark', () => {
    expect(SNOW_DEPTH_STEPS).toHaveLength(SNOW_DEPTH_COLORS.length);
    expect(SNOW_DEPTH_STEPS.map((s) => s.min)).toEqual([0, 1, 25, 50, 100, 150, 200]);
  });

  it('classes the depth as the label shows it (rounded cm)', () => {
    const cases: [number, number][] = [
      [0, 0],
      [0.4, 0],
      [-3, 0],
      [0.6, 1],
      [1, 1],
      [24, 1],
      [24.4, 1],
      [24.6, 2],
      [49, 2],
      [50, 3],
      [99, 3],
      [100, 4],
      [149, 4],
      [150, 5],
      [199, 5],
      [200, 6],
      [480, 6],
    ];
    for (const [hs, cls] of cases) expect(snowDepthClass(hs), `hs ${hs}`).toBe(cls);
  });

  it('colours each class in the style, `zero` at 0 cm, and greys stations without a current depth', () => {
    const depth = ['', '#a1', '#a2', '#a3', '#a4', '#a5', '#a6'];
    expect(snowClassColor({ noData: '#ccc', zero: '#fff', depth })).toEqual([
      'match',
      ['get', 'cls'],
      0,
      '#fff',
      ...depth.slice(1).flatMap((c, i) => [i + 1, c]),
      '#ccc',
    ]);
  });
});

describe('new snow classes', () => {
  it('has one colour per class from 1 cm, light to dark; under 1 cm has none', () => {
    expect(NEW_SNOW_STEPS.map((s) => s.min)).toEqual([0, 1, 5, 10, 20, 30, 50, 80]);
    expect(NEW_SNOW_COLORS).toHaveLength(NEW_SNOW_STEPS.length - 1);
    // no colour shared with the depth ramp
    for (const c of NEW_SNOW_COLORS) expect(SNOW_DEPTH_COLORS as readonly string[]).not.toContain(c);
  });

  it('classes new snow as rounded cm; settling counts as none', () => {
    const cases: [number, number][] = [
      [-4, 0],
      [0, 0],
      [0.4, 0],
      [0.6, 1],
      [4, 1],
      [4.6, 2],
      [9, 2],
      [10, 3],
      [19, 3],
      [20, 4],
      [29, 4],
      [30, 5],
      [49, 5],
      [50, 6],
      [79, 6],
      [80, 7],
      [254, 7],
    ];
    for (const [cm, cls] of cases) expect(newSnowClass(cm), `cm ${cm}`).toBe(cls);
  });

  it('builds the new-snow colour expression', () => {
    const newSnow = ['', ...NEW_SNOW_COLORS];
    expect(newSnowClassColor({ noData: '#ccc', zero: '#fff', newSnow })).toEqual([
      'match',
      ['get', 'cls'],
      0,
      '#fff',
      ...NEW_SNOW_COLORS.flatMap((c, i) => [i + 1, c]),
      '#ccc',
    ]);
  });
});

describe('stations per snow map layer', () => {
  it('depth: depth discs; last 24 h: new snow; 72 h and forecast: hidden', () => {
    expect(snowStationMode('depth')).toBe('depth');
    expect(snowStationMode('past24')).toBe('new24');
    expect(snowStationMode('past72')).toBe('off');
    expect(snowStationMode('next24')).toBe('off');
    expect(snowStationMode('next48')).toBe('off');
  });

  it('last 24 h: discs classed by 24 h new snow, labelled "+N" ("0" under 1 cm), most new snow placed first', () => {
    const fc = snowToGeoJSON(
      [
        st('A', { hs: 52, hs24: 3, hn: [0, 23] }),
        st('B', { hs: 80, hs24: -5, hn: [0, 0] }),
        st('C', { hs: 40, hs24: 0.4, hn: undefined }),
        st('OLD', { hs: 150, hs24: 40, hn: [0, 45], time: ago(STATION_MAX_AGE_H + 1) }),
        st('U', { hs: 30, hs24: null, hn: undefined }),
      ],
      { now: NOW, dailyCurrent: true, mode: 'new24' },
    );
    expect(props(fc, 0)).toMatchObject({ code: 'A', cls: newSnowClass(23), m: 1, label: '+23', fresh: '' });
    expect(props(fc, 1)).toMatchObject({ cls: 0, label: '0' }); // settling: no new snow
    expect(props(fc, 2)).toMatchObject({ cls: 0, label: '0' });
    expect(props(fc, 3)).toMatchObject({ cls: SNOW_NO_CLASS, label: '' }); // too old: grey, no number
    expect(props(fc, 4)).toMatchObject({ cls: SNOW_NO_CLASS, label: '' }); // unknown
    expect(props(fc, 0).sk as number).toBeLessThan(props(fc, 1).sk as number);
    // SLF's daily value only while current: else the measured change
    const stale = snowToGeoJSON([st('A', { hs: 52, hs24: 3, hn: [0, 23] })], { now: NOW, dailyCurrent: false, mode: 'new24' });
    expect(props(stale).label).toBe('+3');
  });

  it('depth mode is the default and marks its discs m = 0; off draws none', () => {
    expect(props(snowToGeoJSON([st('A')], { now: NOW, dailyCurrent: true })).m).toBe(0);
    expect(snowToGeoJSON([st('A')], { now: NOW, dailyCurrent: true, mode: 'off' }).features).toHaveLength(0);
  });
});

describe('stationCurrent', () => {
  it(`is current up to ${STATION_MAX_AGE_H} h, never with an unknown time`, () => {
    expect(stationCurrent({ time: ago(1) }, NOW)).toBe(true);
    expect(stationCurrent({ time: ago(STATION_MAX_AGE_H - 0.1) }, NOW)).toBe(true);
    expect(stationCurrent({ time: ago(STATION_MAX_AGE_H + 0.1) }, NOW)).toBe(false);
    expect(stationCurrent({ time: null }, NOW)).toBe(false);
    expect(stationCurrent({ time: 'yesterday' }, NOW)).toBe(false);
  });
});

describe('stationNewSnow24: the same 24 h figure as the rest of the app', () => {
  it('takes the higher of the measured change and SLF’s last daily value, the daily value only while current', () => {
    const s = st('A', { hs24: 4, hn: [0, 10, 23] });
    expect(stationNewSnow24(s, true)).toBe(23);
    expect(stationNewSnow24(s, false)).toBe(4);
    expect(stationNewSnow24(st('B', { hs24: 30, hn: [0, 0, 12] }), true)).toBe(30);
    expect(stationNewSnow24(st('C', { hs24: null, hn: [5, null] }), true)).toBeNull();
    expect(stationNewSnow24(st('D', { hs24: null, hn: [5, 7] }), false)).toBeNull();
    expect(stationNewSnow24(st('E', { hs24: -3 }), true)).toBe(-3);
  });

  it('agrees with the station rows of the detail view (ConditionsSections.stationNewSnowText)', () => {
    const cases: SnowStation[] = [
      st('a', { hs24: 4, hn: [0, 10, 23] }),
      st('b', { hs24: 30, hn: [0, 0, 12] }),
      st('c', { hs24: -3.4, hn: undefined }),
      st('d', { hs24: null, hn: [2, null] }),
      st('e', { hs24: null, hn: [2, 6] }),
      st('f', { hs24: 0.4, hn: [0, 0] }),
      st('g', { hs24: null, hn: undefined }),
      st('h', { hs24: 12.6, hn: [] }),
    ];
    const parse = (text: string): number | null => {
      if (text === 'snow depth') return null;
      const m = /^([+−]?)(\d+) cm in 24 h$/.exec(text);
      if (!m) throw new Error(`unexpected text ${text}`);
      return m[1] === '−' ? -Number(m[2]) : Number(m[2]);
    };
    for (const s of cases) {
      const n = stationNewSnow24(s, true);
      expect(n == null ? null : Math.round(n), s.code).toBe(parse(stationNewSnowText(s)));
      // Out-of-date daily data: the detail rows' figure without SLF's daily value.
      const m = stationNewSnow24(s, false);
      expect(m == null ? null : Math.round(m), `${s.code} stale`).toBe(parse(stationNewSnowText({ ...s, hn: undefined })));
    }
  });
});

describe('dailySnowState: what the map does with SLF’s daily new snow', () => {
  it('missing (feed down, or not passed): not current and no date, so the legend says it didn’t load', () => {
    expect(dailySnowState(null, NOW)).toEqual({ current: false, lastDate: null });
    expect(dailySnowState(undefined, NOW)).toEqual({ current: false, lastDate: null });
    expect(dailySnowState([], NOW)).toEqual({ current: false, lastDate: null });
  });

  it('current or out of date, with its last date', () => {
    expect(dailySnowState(['2026-12-09', '2026-12-10'], NOW)).toEqual({ current: true, lastDate: '2026-12-10' });
    expect(dailySnowState(['2026-12-01', '2026-12-02'], NOW)).toEqual({ current: false, lastDate: '2026-12-02' });
  });
});

describe('snowToGeoJSON', () => {
  it('labels a current station with its depth and, from 1 cm, the 24 h new snow', () => {
    const fc = snowToGeoJSON([st('A', { hs: 52.4, hs24: 3, hn: [0, 23] })], { now: NOW, dailyCurrent: true });
    expect(fc.features[0].geometry.coordinates).toEqual([8, 46.5]);
    expect(props(fc)).toMatchObject({ code: 'A', name: 'Station A', cls: 3, label: '52', fresh: ' +23' });
  });

  it('leaves SLF’s daily value out when it is out of date', () => {
    const fc = snowToGeoJSON([st('A', { hs: 52, hs24: 3, hn: [0, 23] })], { now: NOW, dailyCurrent: false });
    expect(props(fc).fresh).toBe(' +3');
  });

  it('adds no new snow under 1 cm, or when the depth fell', () => {
    const fc = snowToGeoJSON([st('A', { hs24: 0.4, hn: [0] }), st('B', { hs24: -6 })], { now: NOW, dailyCurrent: true });
    expect(props(fc, 0).fresh).toBe('');
    expect(props(fc, 1).fresh).toBe('');
    expect(props(fc, 0).label).toBe('80');
  });

  it('never shows an old measurement as current: grey, no numbers', () => {
    const old = st('OLD', { hs: 150, hs24: 40, hn: [0, 45], time: ago(STATION_MAX_AGE_H + 1) });
    const noTime = st('NT', { time: null });
    const noDepth = st('ND', { hs: null });
    const fc = snowToGeoJSON([old, noTime, noDepth], { now: NOW, dailyCurrent: true });
    for (let i = 0; i < 3; i++) expect(props(fc, i)).toMatchObject({ cls: SNOW_NO_CLASS, label: '', fresh: '' });
    expect(snowStationView(old, NOW, true)).toEqual({ current: false, hs: null, n24: null, cls: SNOW_NO_CLASS });
  });

  it('flags slope stations, so they don’t look like flat-field ones', () => {
    const fc = snowToGeoJSON([st('SL', { type: 'SNOW_SLOPE', hs: 0 }), st('FL', { hs: 0 })], { now: NOW, dailyCurrent: true });
    expect(props(fc, 0).slope).toBe(1);
    expect(props(fc, 1).slope).toBe(0);
    expect(props(fc, 0)).not.toEqual(props(fc, 1));
  });

  it('skips stations without coordinates and survives no data', () => {
    expect(snowToGeoJSON([st('X', { lat: NaN })], { now: NOW, dailyCurrent: true }).features).toHaveLength(0);
    expect(snowToGeoJSON(null, { now: NOW, dailyCurrent: true }).features).toHaveLength(0);
  });

  it('places the labels with the most new snow first, then the deepest', () => {
    const fc = snowToGeoJSON(
      [st('deep', { hs: 250, hs24: 0 }), st('fresh', { hs: 40, hs24: 20 }), st('thin', { hs: 10, hs24: 0 })],
      { now: NOW, dailyCurrent: true },
    );
    const sk = Object.fromEntries(fc.features.map((f) => [f.properties?.code, f.properties?.sk as number]));
    expect(sk.fresh).toBeLessThan(sk.deep);
    expect(sk.deep).toBeLessThan(sk.thin);
  });
});

describe('newestMeasurement', () => {
  it('returns the newest time, null without any', () => {
    expect(newestMeasurement([st('A', { time: ago(3) }), st('B', { time: ago(1) }), st('C', { time: null })])).toBe(ago(1));
    expect(newestMeasurement([st('C', { time: null })])).toBeNull();
    expect(newestMeasurement([])).toBeNull();
  });
});

describe('snow layers in the map style', () => {
  const overlays = (snow: boolean): MapOverlays => ({
    slope: false,
    skiRoutes: true,
    restricted: false,
    access: false,
    danger: false,
    snow,
  });
  const style = buildStyle(overlays(true));
  type AnyLayer = { id: string; minzoom?: number; filter?: unknown; layout: Record<string, unknown>; paint: Record<string, unknown> };
  const layer = (id: string, s = style) => s.layers.find((l) => l.id === id) as unknown as AnyLayer;
  const index = (id: string) => style.layers.findIndex((l) => l.id === id);

  it('is a valid MapLibre style', () => {
    expect(validateStyleMin(style)).toEqual([]);
  });

  it('toggles every snow layer with the overlay (the style is built once)', () => {
    expect(OVERLAY_LAYERS.snow).toEqual([L.snowGrid, L.snowHit, L.snowCircle, L.snowSel, L.snowProbe, L.snowLabel]);
    expect(SNOW_STATION_LAYERS).toEqual([L.snowHit, L.snowCircle, L.snowSel, L.snowLabel]);
    // the raster once its image is in (TourMap swaps it in; the style starts with a placeholder, the raster hidden)
    const withImage = buildStyle(overlays(true), { snowGrid: true });
    for (const id of OVERLAY_LAYERS.snow) {
      expect(layer(id), id).toBeTruthy();
      expect(layer(id, withImage).layout.visibility, id).toBe('visible');
      expect(layer(id, buildStyle(overlays(false))).layout.visibility).toBe('none');
      expect(layer(id, buildStyle(overlays(false), { snowGrid: true })).layout.visibility).toBe('none');
    }
    expect(layer(L.snowGrid).layout.visibility).toBe('none');
  });

  it('builds the stations hidden on the layers they don’t fit (72 h, forecast), shown on depth and last 24 h', () => {
    for (const snowLayer of ['depth', 'past24'] as const) {
      const st = buildStyle(overlays(true), { snowLayer });
      for (const id of SNOW_STATION_LAYERS) expect(layer(id, st).layout.visibility, `${snowLayer} ${id}`).toBe('visible');
    }
    for (const snowLayer of ['past72', 'next24', 'next48'] as const) {
      const st = buildStyle(overlays(true), { snowLayer });
      for (const id of SNOW_STATION_LAYERS) expect(layer(id, st).layout.visibility, `${snowLayer} ${id}`).toBe('none');
      expect(layer(L.snowGrid, buildStyle(overlays(true), { snowLayer, snowGrid: true })).layout.visibility).toBe('visible');
      expect(validateStyleMin(st)).toEqual([]);
    }
  });

  it('gives each station a 44 px tap target', () => {
    expect(layer(L.snowHit).paint['circle-radius']).toBeGreaterThanOrEqual(22);
    expect(layer(L.snowHit).paint['circle-opacity']).toBe(0);
  });

  // a colour the style evaluates to (MapLibre Color) as #rrggbb
  const hexOf = (v: unknown) => {
    const c = v as { r: number; g: number; b: number; a: number };
    if (typeof v !== 'object' || v === null) return v as string;
    return '#' + [c.r, c.g, c.b].map((x) => Math.round((x / (c.a || 1)) * 255).toString(16).padStart(2, '0')).join('');
  };
  const paintAt = (prop: string, p: Record<string, unknown>) => {
    const e = createExpression(layer(L.snowCircle).paint[prop]);
    expect(e.result, prop).toBe('success');
    return hexOf((e.value as unknown as Evaluable).evaluate({ zoom: 10 }, { properties: p }));
  };

  it('colours the discs by class exactly as the legend swatches (the raster’s look), white at 0 cm, grey without data', () => {
    const sw = layerSwatches('depth');
    for (let i = 1; i < SNOW_DEPTH_COLORS.length; i++) {
      expect(paintAt('circle-color', { cls: i, m: 0, slope: 0 }), `cls ${i}`).toBe(sw[i]);
      // never the raw ramp colour (a disc would read 1–2 classes higher than its swatch)
      expect(sw[i]).not.toBe(SNOW_DEPTH_COLORS[i]);
    }
    expect(paintAt('circle-color', { cls: 0, m: 0, slope: 0 })).toBe(NEW_SNOW_ZERO.fill);
    expect(paintAt('circle-color', { cls: -1, slope: 0 })).toBe(SNOW_NO_DATA.fill);
    expect(paintAt('circle-color', { cls: -1, slope: 1 })).toBe(SNOW_NO_DATA.fill);
    // the expression is built from the same palette the legend and card use
    expect(STATION_FILL.depth).toEqual(layerSwatches('depth'));
    expect(STATION_FILL.newSnow).toEqual(layerSwatches('past24'));
    expect(STATION_RING.depth).toEqual(layerSwatches('depth'));
    // the station card's swatch is the disc's colour
    for (let i = 0; i < SNOW_DEPTH_COLORS.length; i++) {
      expect(stationColor(STATION_FILL, 0, i)).toBe(paintAt('circle-color', { cls: i, m: 0, slope: 0 }));
    }
    for (let i = 0; i < NEW_SNOW_COLORS.length + 1; i++) {
      expect(stationColor(STATION_FILL, 1, i)).toBe(paintAt('circle-color', { cls: i, m: 1, slope: 0 }));
    }
    expect(stationColor(STATION_FILL, 0, -1)).toBe(SNOW_NO_DATA.fill);
  });

  it('draws slope stations as a ring in their class colour, not like a flat-field disc', () => {
    const ev = (prop: string, p: Record<string, unknown>) => String(paintAt(prop, p));
    const flat = { cls: 3, slope: 0 };
    const slope = { cls: 3, slope: 1 };
    expect(ev('circle-color', slope)).toBe('#ffffff');
    expect(ev('circle-stroke-color', slope)).toBe(layerSwatches('depth')[3]);
    expect(ev('circle-stroke-color', { cls: 0, slope: 1 })).toBe(NEW_SNOW_ZERO.ring); // 0 cm: never a white ring
    expect(Number(ev('circle-stroke-width', slope))).toBeGreaterThan(Number(ev('circle-stroke-width', flat)));
    for (const prop of ['circle-color', 'circle-stroke-color', 'circle-stroke-width'])
      expect(ev(prop, slope), prop).not.toBe(ev(prop, flat));
  });

  it('labels from zoom 7 with a halo, only current stations', () => {
    const l = layer(L.snowLabel);
    expect(l.minzoom ?? 0).toBeLessThanOrEqual(7);
    expect(l.paint['text-halo-width']).toBeGreaterThan(1);
    expect(l.filter).toEqual(['>=', ['get', 'cls'], 0]);
  });

  it('draws stations under the route network, the open route, its alternatives and the tours', () => {
    for (const id of [L.snowHit, L.snowCircle, L.snowSel]) expect(index(id)).toBeLessThan(index(L.netLine));
    for (const above of [L.altLine, L.routeLine, L.routeGlow, L.cluster, L.tourPoint, L.tourLabel, L.selPoint]) {
      expect(index(L.snowLabel), above).toBeLessThan(index(above));
    }
  });

  it('draws the snow map grid as one image right above the base map and the restricted areas, under everything else', () => {
    const src = style.sources[S.snowGrid] as { type: string; url: string; coordinates: unknown };
    expect(src.type).toBe('image');
    expect(src.url).toBe(EMPTY_IMAGE_URL); // a transparent pixel until a grid is in
    expect(src.coordinates).toEqual(SNOW_GRID_PLACEHOLDER);
    const g = layer(L.snowGrid);
    expect((g as unknown as { type: string; source: string }).type).toBe('raster');
    expect((g as unknown as { source: string }).source).toBe(S.snowGrid);
    expect(g.paint['raster-resampling']).toBe('linear');
    // one opacity at every zoom: the legend shows each class as it looks at exactly this opacity
    expect(g.paint['raster-opacity']).toBe(SNOW_GRID_OPACITY);
    expect(SNOW_GRID_OPACITY).toBeCloseTo(0.7);
    // above the base map, the hillshade and the restricted areas (their danger-like tints would change its classes) …
    expect(index(L.snowGrid)).toBeGreaterThan(index('base-winter'));
    expect(index(L.snowGrid)).toBeGreaterThan(index(L.hillshade));
    expect(index(L.snowGrid)).toBeGreaterThan(index(L.restricted));
    // … below the slope overlay, the danger regions, lifts, the stations, routes, tours, labels
    for (const above of [
      'ov-slope',
      L.lifts,
      L.huts,
      L.stops,
      L.dangerFill,
      L.dangerLine,
      L.dangerEdge,
      L.snowCircle,
      L.snowLabel,
      L.netLine,
      L.altLine,
      L.routeLine,
      L.cluster,
      L.tourPoint,
      L.tourLabel,
      L.selPoint,
      L.selLabel,
    ]) {
      expect(index(L.snowGrid), above).toBeLessThan(index(above));
    }
  });

  it('marks the spot of an open snow map card with a ring, under the routes and tours', () => {
    const p = layer(L.snowProbe);
    expect((p as unknown as { source: string }).source).toBe(S.snowProbe);
    expect(p.paint['circle-stroke-width']).toBeGreaterThan(1);
    for (const above of [L.netLine, L.routeLine, L.tourPoint]) expect(index(L.snowProbe), above).toBeLessThan(index(above));
  });

  it('credits MeteoSwiss for the snow model in the map attribution', () => {
    expect(METEOSWISS_ATTR).toContain('Snow model © MeteoSwiss');
    expect(METEOSWISS_ATTR).toContain('href="https://www.meteoswiss.admin.ch"');
  });

  it('colours stations on the last-24-h layer by their new snow as the legend shows it (white under 1 cm)', () => {
    const ev = (prop: string, p: Record<string, unknown>) => String(paintAt(prop, p));
    const sw = layerSwatches('past24');
    NEW_SNOW_COLORS.forEach((_, i) => expect(ev('circle-color', { cls: i + 1, m: 1, slope: 0 })).toBe(sw[i + 1]));
    expect(ev('circle-color', { cls: 0, m: 1, slope: 0 })).toBe(NEW_SNOW_ZERO.fill);
    expect(ev('circle-color', { cls: -1, m: 1, slope: 0 })).toBe(SNOW_NO_DATA.fill);
    // slope stations: a ring in the class colour; under 1 cm a grey ring, never an invisible white one
    expect(ev('circle-stroke-color', { cls: 4, m: 1, slope: 1 })).toBe(sw[4]);
    expect(ev('circle-stroke-color', { cls: 0, m: 1, slope: 1 })).toBe(NEW_SNOW_ZERO.ring);
  });

  it('rings no station until one is picked', () => {
    expect(layer(L.snowSel).filter).toEqual(snowSelFilter(null));
    expect(snowSelFilter(null)).toEqual(['==', ['get', 'code'], '']);
    expect(snowSelFilter('WFJ2')).toEqual(['==', ['get', 'code'], 'WFJ2']);
  });
});

describe('route network over the snow map', () => {
  const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const over = (fg: number[], a: number, bg: number[]) => fg.map((c, i) => c * a + bg[i] * (1 - a));
  const lin = (c: number) => {
    c /= 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = (c: number[]) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
  const contrast = (a: number[], b: number[]) => {
    const [x, y] = [lum(a), lum(b)];
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  const at = (e: unknown, zoom: number) => {
    const ex = createExpression(e as never);
    expect(ex.result).toBe('success');
    return Number((ex.value as unknown as Evaluable).evaluate({ zoom }, { properties: {} }));
  };
  const WHITE = [255, 255, 255];

  it('keeps the blue lines as readable on every depth class as on the plain map (the deep classes are blue too)', () => {
    const plain = netPaint({ open: false, snow: false });
    const snow = netPaint({ open: false, snow: true });
    // from NET_SNOW_CASING_ZOOM (below it the casing is the plain map's, see the next test)
    expect(NET_SNOW_CASING_ZOOM).toBeLessThanOrEqual(11);
    for (const z of [11, 12, 14]) {
      const plainContrast = contrast(over(hex(ROUTE_BLUE), at(plain.lineOpacity, z), WHITE), WHITE);
      for (const c of layerColors('depth').filter(Boolean)) {
        const bg = over(hex(c), SNOW_GRID_OPACITY, WHITE);
        const casing = over(WHITE, at(snow.casingOpacity, z), bg);
        const line = over(hex(ROUTE_BLUE), at(snow.lineOpacity, z), casing);
        expect(contrast(line, casing), `z${z} ${c}`).toBeGreaterThanOrEqual(plainContrast * 0.99);
      }
      // a casing that shows: at least 1 px on each side of the line
      const lineW = at(['interpolate', ['linear'], ['zoom'], 10, 1, 13, 1.9, 16, 3], z);
      expect((at(snow.casingWidth, z) - lineW) / 2, `z${z}`).toBeGreaterThanOrEqual(1);
    }
  });

  it('keeps the plain casing below zoom 11 over the snow map (a strong casing on the dense mesh whitens the view)', () => {
    const snow = netPaint({ open: false, snow: true });
    for (const open of [false, true]) {
      const p = netPaint({ open, snow: true });
      const ref = netPaint({ open, snow: false });
      expect(at(p.casingOpacity, 10)).toBeCloseTo(at(ref.casingOpacity, 10));
      expect(at(p.lineOpacity, 10)).toBeCloseTo(at(ref.lineOpacity, 10));
      expect(at(p.casingWidth, 10)).toBeCloseTo(at(ref.casingWidth, 10));
      // only a little more by 10.5, the strong casing from 11
      expect(at(p.casingOpacity, 10.5)).toBeLessThan(0.6);
    }
    expect(at(snow.casingOpacity, NET_SNOW_CASING_ZOOM)).toBeGreaterThan(0.9);
  });

  it('builds the style with the snow casing when the snow map starts on, and steps back with a route open', () => {
    const on = buildStyle({ slope: false, skiRoutes: true, restricted: true, access: true, danger: false, snow: true });
    const casing = on.layers.find((l) => l.id === L.netCasing) as unknown as { paint: Record<string, unknown> };
    expect(casing.paint['line-opacity']).toEqual(netPaint({ open: false, snow: true }).casingOpacity);
    expect(at(netPaint({ open: true, snow: true }).lineOpacity, 12)).toBeCloseTo(0.45 * at(netPaint({ open: false, snow: true }).lineOpacity, 12));
    expect(netPaint({ open: false, snow: false }).casingOpacity).toEqual(['interpolate', ['linear'], ['zoom'], 10, 0.35, 12, 0.7]);
  });
});
