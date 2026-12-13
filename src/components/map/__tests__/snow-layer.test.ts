import { createExpression, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { describe, expect, it } from 'vitest';
import { STATION_MAX_AGE_H } from '@/lib/conditions';
import type { MapOverlays, SnowStation } from '@/lib/types';
import { stationNewSnowText } from '../../ConditionsSections';
import { distanceKm } from '@/lib/format';
import { NEW_SNOW_COLORS, ROUTE_BLUE, SNOW_DEPTH_COLORS } from '../colors';
import {
  NEW_SNOW_STEPS,
  SNOW_DEPTH_STEPS,
  SNOW_NO_CLASS,
  STATION_ROW_KM,
  dailySnowState,
  nearestStation,
  newSnowClass,
  snowDepthClass,
  snowStationMode,
  snowStationView,
  stationCurrent,
  stationNewSnow24,
} from '../snow-layer';
import { EMPTY_IMAGE_URL, SNOW_GRID_OPACITY, layerColors } from '../snowmap-image';
import {
  L,
  METEOSWISS_ATTR,
  NET_SNOW_CASING_ZOOM,
  OVERLAY_LAYERS,
  S,
  SNOW_GRID_PLACEHOLDER,
  buildStyle,
  netPaint,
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

});

describe('the spot card’s station row per snow map layer', () => {
  it('depth: the depth; last 24 h: the new snow; 72 h and forecasts: none', () => {
    expect(snowStationMode('depth')).toBe('depth');
    expect(snowStationMode('past24')).toBe('new24');
    expect(snowStationMode('past72')).toBe('off');
    expect(snowStationMode('next24')).toBe('off');
    expect(snowStationMode('next48')).toBe('off');
  });
});

describe('nearestStation: the measurement the spot card names', () => {
  // the tapped spot
  const LON = 8;
  const LAT = 46.5;
  // a station `km` north of the spot
  const north = (km: number) => LAT + km / 111.195;

  it('picks the nearest current flat-field station, with its distance and depth', () => {
    const near = nearestStation(
      [st('FAR', { lat: north(9), hs: 200 }), st('NEAR', { lat: north(3.1), hs: 152.4 }), st('MID', { lat: north(5) })],
      LON,
      LAT,
      'depth',
      NOW,
      true,
    );
    expect(near?.station.code).toBe('NEAR');
    expect(near?.value).toBe(152.4);
    expect(near?.km).toBeCloseTo(3.1, 2);
    expect(near?.km).toBe(distanceKm(LAT, LON, north(3.1), LON));
  });

  it('ignores slope stations, measurements older than 36 h, stations without a value and those over 25 km away', () => {
    expect(STATION_ROW_KM).toBe(25);
    expect(STATION_MAX_AGE_H).toBe(36);
    const ok = st('OK', { lat: north(20) });
    const skipped = [
      st('SLOPE', { lat: north(1), type: 'SNOW_SLOPE' }),
      st('OLD', { lat: north(1), time: ago(STATION_MAX_AGE_H + 0.5) }),
      st('NOTIME', { lat: north(1), time: null }),
      st('NOHS', { lat: north(1), hs: null }),
      st('NOPOS', { lat: NaN }),
    ];
    expect(nearestStation([...skipped, ok], LON, LAT, 'depth', NOW, true)?.station.code).toBe('OK');
    // 36 h is still current
    expect(nearestStation([st('EDGE', { time: ago(STATION_MAX_AGE_H - 0.1) })], LON, LAT, 'depth', NOW, true)?.station.code).toBe(
      'EDGE',
    );
    // in reach up to 25 km, not beyond
    expect(nearestStation([st('IN', { lat: north(24.9) })], LON, LAT, 'depth', NOW, true)?.station.code).toBe('IN');
    expect(nearestStation([st('OUT', { lat: north(25.2) })], LON, LAT, 'depth', NOW, true)).toBeNull();
    expect(nearestStation(skipped, LON, LAT, 'depth', NOW, true)).toBeNull();
  });

  it('last 24 h: the 24 h new snow, SLF’s daily value only while current; skips a station without one', () => {
    const a = st('A', { lat: north(2), hs: 52, hs24: 3, hn: [0, 23] });
    const none = st('NONE', { lat: north(1), hs: 80, hs24: null, hn: undefined });
    expect(nearestStation([a, none], LON, LAT, 'past24', NOW, true)).toMatchObject({ station: a, value: 23 });
    expect(nearestStation([a, none], LON, LAT, 'past24', NOW, false)).toMatchObject({ station: a, value: 3 });
    // settling: a negative change is still the station's figure (the row shows "−5 cm in 24 h")
    expect(nearestStation([st('S', { hs24: -5, hn: undefined })], LON, LAT, 'past24', NOW, true)?.value).toBe(-5);
    // depth needs hs, not new snow: the same station counts there
    expect(nearestStation([a, none], LON, LAT, 'depth', NOW, true)?.station.code).toBe('NONE');
  });

  it('returns null on 72 h and the forecasts, without stations or a spot; a tie goes to the lower code', () => {
    const s = [st('A')];
    for (const layer of ['past72', 'next24', 'next48'] as const) expect(nearestStation(s, LON, LAT, layer, NOW, true), layer).toBeNull();
    expect(nearestStation(null, LON, LAT, 'depth', NOW, true)).toBeNull();
    expect(nearestStation([], LON, LAT, 'depth', NOW, true)).toBeNull();
    expect(nearestStation(s, NaN, LAT, 'depth', NOW, true)).toBeNull();
    expect(nearestStation([st('B'), st('A')], LON, LAT, 'depth', NOW, true)?.station.code).toBe('A');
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

describe('snowStationView', () => {
  it('never shows an old measurement as current: no numbers, no class', () => {
    const old = st('OLD', { hs: 150, hs24: 40, hn: [0, 45], time: ago(STATION_MAX_AGE_H + 1) });
    expect(snowStationView(old, NOW, true)).toEqual({ current: false, hs: null, n24: null, cls: SNOW_NO_CLASS });
    expect(snowStationView(st('A', { hs: 52.4, hs24: 3, hn: [0, 23] }), NOW, true)).toEqual({
      current: true,
      hs: 52, // rounded, as shown
      n24: 23,
      cls: 3,
    });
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
    expect(OVERLAY_LAYERS.snow).toEqual([L.snowGrid, L.snowProbe]);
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

  it('draws no stations: no station layers or source (the spot card names the nearest one)', () => {
    for (const id of ['snow-hit', 'snow-circle', 'snow-sel', 'snow-label']) expect(layer(id), id).toBeUndefined();
    expect(Object.keys(style.sources)).not.toContain('snow');
    expect(style.layers.filter((l) => l.id.startsWith('snow-')).map((l) => l.id)).toEqual([L.snowGrid, L.snowProbe]);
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
    // … below the slope overlay, the danger regions, lifts, routes, tours, labels
    for (const above of [
      'ov-slope',
      L.lifts,
      L.huts,
      L.stops,
      L.dangerFill,
      L.dangerLine,
      L.dangerEdge,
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
