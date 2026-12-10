import { createExpression, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';
import { STATION_MAX_AGE_H } from '@/lib/conditions';
import type { MapOverlays, SnowStation } from '@/lib/types';
import { stationNewSnowText } from '../../ConditionsSections';
import { SNOW_DEPTH_COLORS, SNOW_NO_DATA } from '../colors';
import {
  SNOW_DEPTH_STEPS,
  SNOW_NO_CLASS,
  dailySnowState,
  newestMeasurement,
  snowClassColor,
  snowDepthClass,
  snowStationView,
  snowToGeoJSON,
  stationCurrent,
  stationNewSnow24,
} from '../snow-layer';
import { L, OVERLAY_LAYERS, buildStyle, snowSelFilter } from '../style';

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

  it('colours each class in the style and greys stations without a current depth', () => {
    expect(snowClassColor('#ccc')).toEqual([
      'match',
      ['get', 'cls'],
      ...SNOW_DEPTH_COLORS.flatMap((c, i) => [i, c]),
      '#ccc',
    ]);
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
  const overlays = (snow: boolean): MapOverlays => ({ slope: false, skiRoutes: true, wildlife: false, danger: false, snow });
  const style = buildStyle(overlays(true));
  type AnyLayer = { id: string; minzoom?: number; filter?: unknown; layout: Record<string, unknown>; paint: Record<string, unknown> };
  const layer = (id: string, s = style) => s.layers.find((l) => l.id === id) as unknown as AnyLayer;
  const index = (id: string) => style.layers.findIndex((l) => l.id === id);

  it('is a valid MapLibre style', () => {
    expect(validateStyleMin(style)).toEqual([]);
  });

  it('toggles every snow layer with the overlay (the style is built once)', () => {
    expect(OVERLAY_LAYERS.snow).toEqual([L.snowHit, L.snowCircle, L.snowSel, L.snowLabel]);
    for (const id of OVERLAY_LAYERS.snow) {
      expect(layer(id), id).toBeTruthy();
      expect(layer(id).layout.visibility).toBe('visible');
      expect(layer(id, buildStyle(overlays(false))).layout.visibility).toBe('none');
    }
  });

  it('gives each station a 44 px tap target', () => {
    expect(layer(L.snowHit).paint['circle-radius']).toBeGreaterThanOrEqual(22);
    expect(layer(L.snowHit).paint['circle-opacity']).toBe(0);
  });

  it('colours the discs by class, grey without a current depth', () => {
    const fill = createExpression(layer(L.snowCircle).paint['circle-color']);
    expect(fill.result).toBe('success');
    const at = (p: Record<string, unknown>) => String((fill.value as unknown as Evaluable).evaluate({ zoom: 10 }, { properties: p }));
    SNOW_DEPTH_COLORS.forEach((c, i) => expect(at({ cls: i, slope: 0 })).toBe(c));
    expect(at({ cls: -1, slope: 0 })).toBe(SNOW_NO_DATA.fill);
    expect(at({ cls: -1, slope: 1 })).toBe(SNOW_NO_DATA.fill);
  });

  it('draws slope stations as a ring in their class colour, not like a flat-field disc', () => {
    const ev = (prop: string, p: Record<string, unknown>) => {
      const e = createExpression(layer(L.snowCircle).paint[prop]);
      expect(e.result, prop).toBe('success');
      return String((e.value as unknown as Evaluable).evaluate({ zoom: 10 }, { properties: p }));
    };
    const flat = { cls: 3, slope: 0 };
    const slope = { cls: 3, slope: 1 };
    expect(ev('circle-color', slope)).toBe('#ffffff');
    expect(ev('circle-stroke-color', slope)).toBe(SNOW_DEPTH_COLORS[3]);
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

  it('rings no station until one is picked', () => {
    expect(layer(L.snowSel).filter).toEqual(snowSelFilter(null));
    expect(snowSelFilter(null)).toEqual(['==', ['get', 'code'], '']);
    expect(snowSelFilter('WFJ2')).toEqual(['==', ['get', 'code'], 'WFJ2']);
  });
});
