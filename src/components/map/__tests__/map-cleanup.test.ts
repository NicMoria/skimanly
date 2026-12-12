import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createExpression, validateStyleMin } from '@maplibre/maplibre-gl-style-spec';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { DangerLevel, MapOverlays, SnowMapLayerId, TourIndexEntry, TourIndexFile } from '@/lib/types';
import { DANGER_COLORS } from '../colors';
import {
  SUMMIT_LABEL_RADIUS_M,
  SUMMIT_NAME_RADIUS_M,
  dangerColorExpression,
  dangerLevelExpression,
  summitGroups,
  toursToGeoJSON,
} from '../geo';
import { DEFAULT_LAYERS } from '../layer-prefs';
import { emptyMapTap } from '../map-tap';
import { RESTRICTED_MIN_ZOOM } from '../restricted';
import { NO_VALUE_SWATCH, SNOW_GRID_OPACITY, layerColors, layerSwatches } from '../snowmap-image';
import {
  ACCESS_MIN_ZOOM,
  DANGER_FILL_OPACITY,
  L,
  OVERLAY_LAYERS,
  RESTRICTED_ATTR,
  FOT_ATTR,
  STOPS_MIN_ZOOM,
  DANGER_FILL_CARRIES_LEVEL,
  RESTRICTED_OPACITY,
  buildStyle,
  dangerLayers,
  snowMapVisibility,
  tourLabelFilter,
  RESTRICTED_OPACITY_UNDER_SNOW,
  restrictedOpacity,
} from '../style';

// Modal portals into document.body (null on the server): render its content inline.
vi.mock('../../Modal', () => ({
  default: ({ children, footer }: { children?: ReactNode; footer?: ReactNode }) =>
    createElement('div', null, children, footer),
}));
import LayersSheet, { LAYER_GROUPS } from '../../LayersSheet';
import AboutSheet from '../../AboutSheet';

type Evaluable = { evaluate: (g: { zoom: number }, f?: { properties: Record<string, unknown> }) => unknown };
type AnyLayer = {
  id: string;
  type: string;
  source?: string;
  minzoom?: number;
  filter?: unknown;
  layout?: Record<string, unknown>;
  paint?: Record<string, unknown>;
};
const at = (e: unknown, zoom: number, properties: Record<string, unknown> = {}) => {
  if (typeof e === 'number') return e;
  const ex = createExpression(e as never);
  expect(ex.result).toBe('success');
  return (ex.value as unknown as Evaluable).evaluate({ zoom }, { properties });
};
const layersOf = (o: MapOverlays) => buildStyle(o).layers as unknown as AnyLayer[];
const shown = (l: AnyLayer) => (l.layout?.visibility ?? 'visible') !== 'none';

// ─────────────── colour maths (OKLab, as the legend test) ───────────────

const rgb = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const lin = (c: number) => {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const oklab = (c: number[]) => {
  const [r, g, b] = c.map(lin);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
};
const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const over = (fg: number[], a: number, bg: number[]) => fg.map((c, i) => a * c + (1 - a) * bg[i]);
const WHITE = [255, 255, 255];

/** The legend class whose swatch is nearest (OKLab) to a colour seen on the map. */
const readsAs = (seen: number[], layer: SnowMapLayerId) => {
  const sw = layerSwatches(layer);
  let best = 1;
  for (let j = 1; j < sw.length; j++) if (dist(oklab(seen), oklab(rgb(sw[j]))) < dist(oklab(seen), oklab(rgb(sw[best])))) best = j;
  return best;
};

/**
 * Layers drawn above the snow raster that may tint it only inside their own marked areas or along lines (each with its
 * own legend or switch): partial overlays, not a wash over the whole map. Not the wildlife and firing areas: their
 * danger-like tints are composited (RESTRICTED_TINTS) wherever they are drawn.
 */
const PARTIAL = new Set(['ov-slope', L.lifts, L.huts, L.stops]);

/**
 * geo.admin's colours for the restricted areas, as its WMS draws them (measured on the tiles): binding wildlife rest
 * zones and reserves salmon at half alpha, recommended zones amber at half alpha, firing areas opaque pink (with red
 * hatching on top).
 */
const RESTRICTED_TINTS = {
  binding: { rgb: [251, 51, 23], a: 128 / 255 },
  recommended: { rgb: [251, 201, 0], a: 128 / 255 },
  firing: { rgb: [255, 217, 217], a: 1 },
} as const;
type Tint = (typeof RESTRICTED_TINTS)[keyof typeof RESTRICTED_TINTS] | null;
const TINTS: Tint[] = [null, ...Object.values(RESTRICTED_TINTS)];

/**
 * What a spot looks like under the whole stack, bottom up: white map → a restricted area's tint (if any, where its
 * layer is drawn) → the snow class at the raster's opacity (if `cls` and the raster is shown) → every visible area
 * layer above (fills composited in the region's danger colour at their opacity). Fails on an area layer it doesn't know.
 */
function composite(layers: AnyLayer[], cls: string | null, danger: string, zoom: number, tint: Tint = null): number[] {
  const iGrid = layers.findIndex((l) => l.id === L.snowGrid);
  let c = WHITE;
  layers.forEach((l, i) => {
    if (!shown(l) || (l.minzoom !== undefined && zoom < l.minzoom)) return;
    if (l.id === L.restricted) {
      if (tint) c = over(tint.rgb as unknown as number[], tint.a * Number(at(l.paint?.['raster-opacity'] ?? 1, zoom)), c);
    } else if (l.id === L.snowGrid) {
      if (cls) c = over(rgb(cls), SNOW_GRID_OPACITY, c);
    } else if (l.type === 'fill') {
      const color = l.id === L.dangerFill ? danger : String(l.paint?.['fill-color']);
      c = over(rgb(color), Number(at(l.paint?.['fill-opacity'] ?? 1, zoom)), c);
    } else if (i > iGrid && ['raster', 'background', 'hillshade', 'fill-extrusion'].includes(l.type)) {
      expect(PARTIAL.has(l.id), `${l.id} (${l.type}) covers the snow map`).toBe(true);
    }
    // below the raster: the base map (white here); lines, circles and symbols: outlines, routes, points and labels
  });
  return c;
}

/** The danger level a colour on the plain map reads as: the nearest of the five fills at this zoom over white (0 = none). */
const readsAsLevel = (seen: number[], zoom: number) => {
  const op = Number(at(DANGER_FILL_OPACITY, zoom));
  let best = 0;
  let bd = dist(oklab(seen), oklab(WHITE));
  for (const lvl of [1, 2, 3, 4, 5] as DangerLevel[]) {
    const d = dist(oklab(seen), oklab(over(rgb(DANGER_COLORS[lvl]), op, WHITE)));
    if (d < bd) [best, bd] = [lvl, d];
  }
  return best;
};

/** The snow class a colour reads as, or -1 when it is nearer the "no numbers" grey than any class. */
const readsAsClass = (seen: number[], layer: SnowMapLayerId) => {
  const k = readsAs(seen, layer);
  const nearest = dist(oklab(seen), oklab(rgb(layerSwatches(layer)[k])));
  return dist(oklab(seen), oklab(rgb(NO_VALUE_SWATCH))) < nearest ? -1 : k;
};

const ZOOMS = [7, 8, 9, 10, 11, 11.5, 12, 12.5, 14, 16];

describe('danger regions over the snow map', () => {
  const withSnow: MapOverlays = { ...DEFAULT_LAYERS.overlays, snow: true };
  /** The snow map on, its raster drawn (TourMap shows it once the current layer's image is in). */
  const withGrid = () => buildStyle(withSnow, { snowGrid: true }).layers as unknown as AnyLayer[];

  it('shows outlines in the danger colour instead of the fill while the snow raster is drawn', () => {
    expect(dangerLayers({ danger: true, grid: true })).toEqual({ 'danger-fill': false, 'danger-line': true, 'danger-edge': true });
    expect(dangerLayers({ danger: true, grid: false })).toEqual({ 'danger-fill': true, 'danger-line': true, 'danger-edge': false });
    expect(dangerLayers({ danger: false, grid: true })).toEqual({ 'danger-fill': false, 'danger-line': false, 'danger-edge': false });
    const ls = withGrid();
    const byId = (id: string) => ls.find((l) => l.id === id)!;
    expect(shown(byId(L.snowGrid))).toBe(true);
    expect(shown(byId(L.dangerFill))).toBe(false);
    expect(shown(byId(L.dangerEdge))).toBe(true);
    // clearly visible: 2–3 px, drawn just inside each region (both neighbours' colours show on a shared border)
    for (const z of [7, 10, 13]) {
      const w = Number(at(byId(L.dangerEdge).paint!['line-width'], z));
      expect(w, `z${z}`).toBeGreaterThanOrEqual(2);
      expect(w, `z${z}`).toBeLessThanOrEqual(3);
      expect(Number(at(byId(L.dangerEdge).paint!['line-offset'], z))).toBeCloseTo(w / 2);
    }
    expect(OVERLAY_LAYERS.danger).toEqual([L.dangerFill, L.dangerLine, L.dangerEdge]);
  });

  it('keeps the danger fill while the snow map is on but its raster is not drawn (loading or failed; regression)', () => {
    // before: the switch alone hid the fill, so a snow map that never loaded left no danger colours on the map
    const vis = (gridShown: boolean) => snowMapVisibility({ snow: true, stations: true, danger: true, gridShown });
    expect(vis(false)).toMatchObject({ [L.snowGrid]: false, [L.dangerFill]: true, [L.dangerLine]: true, [L.dangerEdge]: false });
    expect(vis(true)).toMatchObject({ [L.snowGrid]: true, [L.dangerFill]: false, [L.dangerLine]: true, [L.dangerEdge]: true });
    // the switch off: the fill, whatever image is still loaded
    expect(snowMapVisibility({ snow: false, stations: true, danger: true, gridShown: true })).toMatchObject({
      [L.snowGrid]: false,
      [L.dangerFill]: true,
      [L.dangerEdge]: false,
      [L.snowCircle]: false,
    });
    // the style starts that way: no image yet, so the fill shows until TourMap swaps the image in
    const ls = layersOf(withSnow);
    const byId = (id: string) => ls.find((l) => l.id === id)!;
    expect(shown(byId(L.snowGrid))).toBe(false);
    expect(shown(byId(L.dangerFill))).toBe(true);
    expect(shown(byId(L.dangerEdge))).toBe(false);
    expect(shown(byId(L.snowCircle))).toBe(true);
    // and a plain map with the danger switch off shows none of them
    expect(snowMapVisibility({ snow: true, stations: false, danger: false, gridShown: false })).toMatchObject({
      [L.dangerFill]: false,
      [L.dangerLine]: false,
      [L.dangerEdge]: false,
      [L.snowCircle]: false,
    });
  });
  it('colours each outline by its region’s level and draws the higher level last', () => {
    const levels: Record<string, DangerLevel> = { 'CH-1111': 2, 'CH-2222': 4, 'CH-3333': 3 };
    const toHex = (c: unknown) => {
      if (typeof c === 'string') return c.toLowerCase();
      const { r, g, b } = c as { r: number; g: number; b: number };
      return '#' + [r, g, b].map((x) => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
    };
    for (const [id, lvl] of Object.entries(levels)) {
      expect(toHex(at(dangerColorExpression(levels), 9, { id }))).toBe(DANGER_COLORS[lvl].toLowerCase());
      expect(at(dangerLevelExpression(levels), 9, { id })).toBe(lvl);
    }
    // the style's sort key draws a level-4 outline over a level-2 one where they meet
    expect(Number(at(dangerLevelExpression(levels), 9, { id: 'CH-2222' }))).toBeGreaterThan(
      Number(at(dangerLevelExpression(levels), 9, { id: 'CH-1111' })),
    );
    expect(at(dangerLevelExpression(levels), 9, { id: 'CH-9999' })).toBe(0);
    expect(dangerLevelExpression({})).toBe(0);
  });

  it('keeps every snow class at least its own legend class under the default layer stack, restricted areas included (regression)', () => {
    const ls = withGrid();
    for (const layer of ['depth', 'past24', 'next24'] as const) {
      const drawn = layerColors(layer);
      for (let k = 1; k < drawn.length; k++) {
        for (const lvl of [1, 2, 3, 4, 5] as DangerLevel[]) {
          for (const z of ZOOMS) {
            for (const tint of TINTS) {
              const seen = composite(ls, drawn[k], DANGER_COLORS[lvl], z, tint);
              const what = `${layer} class ${k}, danger ${lvl}, z${z}, ${tint ? tint.rgb.join(',') : 'no area'}`;
              // never fewer cm than the legend says, and never the "no numbers" grey
              expect(readsAsClass(seen, layer), what).toBeGreaterThanOrEqual(k);
            }
          }
        }
      }
    }
  });

  it('reads every snow class as itself inside wildlife and firing areas: they dim under a drawn raster (regression)', () => {
    expect(restrictedOpacity(false)).toBe(RESTRICTED_OPACITY);
    expect(restrictedOpacity(true)).toBe(RESTRICTED_OPACITY_UNDER_SNOW);
    const ls = withGrid();
    expect(ls.find((l) => l.id === L.restricted)?.paint?.['raster-opacity']).toBe(RESTRICTED_OPACITY_UNDER_SNOW);
    expect(layersOf(DEFAULT_LAYERS.overlays).find((l) => l.id === L.restricted)?.paint?.['raster-opacity']).toBe(RESTRICTED_OPACITY);
    for (const layer of ['depth', 'past24', 'next24'] as const) {
      const drawn = layerColors(layer);
      for (let k = 1; k < drawn.length; k++) {
        for (const lvl of [1, 3, 5] as DangerLevel[]) {
          for (const z of ZOOMS.filter((z) => z >= RESTRICTED_MIN_ZOOM)) {
            for (const tint of TINTS) {
              const seen = composite(ls, drawn[k], DANGER_COLORS[lvl], z, tint);
              expect(readsAsClass(seen, layer), `${layer} class ${k}, z${z}, ${tint ? tint.rgb.join(',') : 'no area'}`).toBe(k);
            }
          }
        }
      }
    }
    // TourMap sets the same opacity whenever the raster comes or goes
    const src = readFileSync(join(__dirname, '..', 'TourMap.tsx'), 'utf8');
    expect(src).toMatch(/setPaintProperty\(L\.restricted, 'raster-opacity', restrictedOpacity\(shown\[L\.snowGrid\]\)\)/);
  });

  it('keeps every danger level where the fill carries it, restricted areas included (regression)', () => {
    // the plain map, and the snow map before its raster is in: the fill shows in both
    for (const ls of [layersOf(DEFAULT_LAYERS.overlays), layersOf(withSnow)]) {
      for (let z = 7; z <= 16; z += 0.25) {
        if (Number(at(DANGER_FILL_OPACITY, z)) < DANGER_FILL_CARRIES_LEVEL) continue;
        for (const lvl of [1, 2, 3, 4, 5] as DangerLevel[]) {
          for (const tint of TINTS) {
            const seen = composite(ls, null, DANGER_COLORS[lvl], z, tint);
            expect(readsAsLevel(seen, z), `level ${lvl}, z${z}, ${tint ? tint.rgb.join(',') : 'no area'}`).toBe(lvl);
          }
        }
      }
    }
    // the areas start only where the fill is a faint tint (the tours and the bottom panel carry the level there)
    expect(Number(at(DANGER_FILL_OPACITY, RESTRICTED_MIN_ZOOM))).toBeLessThan(DANGER_FILL_CARRIES_LEVEL);
    expect(Number(at(DANGER_FILL_OPACITY, 11))).toBeGreaterThanOrEqual(DANGER_FILL_CARRIES_LEVEL);
  });

  it('would catch a danger fill over the snow map (the old wash read 1–3 classes low)', () => {
    const ls = withGrid().map((l) => (l.id === L.dangerFill ? { ...l, layout: { ...l.layout, visibility: 'visible' } } : l));
    let low = 0;
    for (let k = 1; k < 7; k++) {
      const seen = composite(ls, layerColors('depth')[k], DANGER_COLORS[1], 7);
      if (readsAs(seen, 'depth') < k) low++;
    }
    expect(low).toBeGreaterThan(0);
  });

  it('would catch the restricted areas drawn on top from zoom 8 (they read level 5 as 4, new snow as grey)', () => {
    const onTop = (ls: AnyLayer[]) => {
      const r = { ...ls.find((l) => l.id === L.restricted)!, minzoom: 8 };
      return [...ls.filter((l) => l.id !== L.restricted), r];
    };
    let misread = 0;
    for (const z of [8, 9, 10, 11]) {
      for (const tint of TINTS.slice(1)) {
        for (const lvl of [1, 2, 3, 4, 5] as DangerLevel[]) {
          if (readsAsLevel(composite(onTop(layersOf(DEFAULT_LAYERS.overlays)), null, DANGER_COLORS[lvl], z, tint), z) < lvl) misread++;
        }
        const drawn = layerColors('past24');
        for (let k = 1; k < drawn.length; k++) {
          if (readsAsClass(composite(onTop(withGrid()), drawn[k], DANGER_COLORS[3], z, tint), 'past24') < k) misread++;
        }
      }
    }
    expect(misread).toBeGreaterThan(0);
  });

  it('fades the fill on the plain map: overview strength to zoom 9, a faint tint by 12.5', () => {
    expect(at(DANGER_FILL_OPACITY, 7)).toBeCloseTo(0.36);
    expect(Number(at(DANGER_FILL_OPACITY, 9))).toBeGreaterThanOrEqual(0.28);
    expect(Number(at(DANGER_FILL_OPACITY, 12.5))).toBeGreaterThanOrEqual(0.04);
    expect(Number(at(DANGER_FILL_OPACITY, 12.5))).toBeLessThanOrEqual(0.05);
    expect(Number(at(DANGER_FILL_OPACITY, 15))).toBeCloseTo(Number(at(DANGER_FILL_OPACITY, 12.5)));
    const plain = layersOf(DEFAULT_LAYERS.overlays);
    const fill = plain.find((l) => l.id === L.dangerFill)!;
    expect(shown(fill)).toBe(true);
    expect(fill.paint!['fill-opacity']).toEqual(DANGER_FILL_OPACITY);
    // the region outlines stay at every zoom
    expect(shown(plain.find((l) => l.id === L.dangerLine)!)).toBe(true);
  });
});

describe('map layers for ski touring', () => {
  const ls = layersOf(DEFAULT_LAYERS.overlays);
  const index = (id: string) => ls.findIndex((l) => l.id === id);
  const byId = (id: string) => ls.find((l) => l.id === id)!;

  it('is a valid style with the new overlays on by default', () => {
    expect(validateStyleMin(buildStyle(DEFAULT_LAYERS.overlays))).toEqual([]);
    expect(validateStyleMin(buildStyle({ ...DEFAULT_LAYERS.overlays, snow: true }))).toEqual([]);
    expect(DEFAULT_LAYERS.overlays.restricted).toBe(true);
    expect(DEFAULT_LAYERS.overlays.access).toBe(true);
    for (const id of [...OVERLAY_LAYERS.restricted, ...OVERLAY_LAYERS.access]) expect(shown(byId(id)), id).toBe(true);
    const off = layersOf({ ...DEFAULT_LAYERS.overlays, restricted: false, access: false });
    for (const id of [...OVERLAY_LAYERS.restricted, ...OVERLAY_LAYERS.access]) {
      expect(shown(off.find((l) => l.id === id)!), id).toBe(false);
    }
  });

  it('stacks base → hillshade → restricted areas → snow → slope → danger → lifts, huts, stops → our lines, tours, labels', () => {
    // the restricted areas sit under the snow raster and the danger fill, so their tints never change a class or level
    const order = [
      'base-winter',
      L.hillshade,
      L.restricted,
      L.snowGrid,
      'ov-slope',
      L.dangerFill,
      L.dangerLine,
      L.dangerEdge,
      L.lifts,
      L.huts,
      L.stops,
      L.snowCircle,
      L.netLine,
      L.routeLine,
      L.tourPoint,
      L.tourLabel,
      L.selLabel,
    ];
    const idx = order.map(index);
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });

  it('keeps tile requests down on a phone: areas from z11.5, lifts and huts from z11, stops from z14', () => {
    expect(byId(L.restricted).minzoom).toBe(RESTRICTED_MIN_ZOOM);
    expect(RESTRICTED_MIN_ZOOM).toBe(11.5);
    expect(byId(L.restricted).paint!['raster-opacity']).toBe(RESTRICTED_OPACITY);
    expect(byId(L.lifts).minzoom).toBe(ACCESS_MIN_ZOOM);
    expect(byId(L.huts).minzoom).toBe(ACCESS_MIN_ZOOM);
    expect(ACCESS_MIN_ZOOM).toBe(11);
    expect(byId(L.stops).minzoom).toBe(STOPS_MIN_ZOOM);
    expect(STOPS_MIN_ZOOM).toBe(14);
    const style = buildStyle(DEFAULT_LAYERS.overlays);
    const src = (id: string) => style.sources[byId(id).source!] as { tiles: string[]; attribution?: string };
    // one WMS request per tile for the three area layers
    expect(src(L.restricted).tiles).toHaveLength(1);
    expect(src(L.restricted).tiles[0]).toContain('{bbox-epsg-3857}');
    expect(src(L.restricted).tiles[0]).toContain('ch.bafu.wrz-wildruhezonen_portal');
    expect(src(L.restricted).tiles[0]).toContain('ch.bafu.wrz-jagdbanngebiete_select');
    expect(src(L.restricted).tiles[0]).toContain('ch.vbs.schiessanzeigen');
    expect(src(L.lifts).tiles[0]).toContain('/ch.swisstopo.bahnen-winter/');
    expect(src(L.huts).tiles[0]).toContain('/ch.swisstopo.unterkuenfte-winter/');
    expect(src(L.stops).tiles[0]).toContain('/ch.bav.haltestellen-oev/');
    // credits as geo.admin gives them
    expect(src(L.restricted).attribution).toBe(RESTRICTED_ATTR);
    expect(RESTRICTED_ATTR).toContain('Wildlife areas © cantons / FOEN');
    expect(RESTRICTED_ATTR).toContain('Swiss Armed Forces');
    expect(src(L.stops).attribution).toBe(FOT_ATTR);
    expect(FOT_ATTR).toContain('FOT');
    // no snowshoe / winter hiking / landing-site layers
    expect(JSON.stringify(style.sources)).not.toMatch(/schneeschuh|winterwander|gebirgslandeplaetze/);
  });

  it('a tap on empty map looks for a wildlife or firing area last', () => {
    const tap = (o: Partial<Parameters<typeof emptyMapTap>[0]>) =>
      emptyMapTap({ station: false, cardShown: false, dismisses: false, spot: false, ...o });
    expect(tap({ restricted: true })).toBe('restricted');
    expect(tap({ restricted: false })).toBe('mapClick');
    // the snow map card, a station, a card to close and anything to dismiss all come first
    expect(tap({ restricted: true, spot: true })).toBe('spot');
    expect(tap({ restricted: true, station: true })).toBe('station');
    expect(tap({ restricted: true, cardShown: true })).toBe('closeCard');
    expect(tap({ restricted: true, dismisses: true })).toBe('mapClick');
  });
});

describe('one label per summit', () => {
  const tour = (id: string, n: string, el: number, lat: number, lon: number): TourIndexEntry =>
    ({ id, n, el, lat, lon, r: '', d: '', slat: lat, slon: lon, g: 0, km: 0, t: '', lo: 0, hi: el, rg: '', mx: 0, wz: 0 }) as TourIndexEntry;
  const m = (dLat: number) => dLat / 111320; // metres north → degrees
  const dist = (a: TourIndexEntry, b: TourIndexEntry) =>
    Math.hypot((a.lat - b.lat) * 111320, (a.lon - b.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180));

  it('labels several tours to one summit once (same name and height within ~300 m, or any within ~150 m); the dots all stay', () => {
    const tours = [
      tour('a', 'Gross Schiahorn / Schiahorn (GR)', 2709, 46.81793, 9.80403),
      tour('b', 'Gross Schiahorn / Schiahorn (GR)', 2709, 46.81793, 9.80403),
      tour('c', 'Schiahorn', 2708, 46.81793 + m(80), 9.80403), // another name, 80 m away
      tour('d', 'Pischahorn', 2979, 46.83, 9.86),
      tour('e', 'Pischahorn', 2979, 46.83 + m(250), 9.86), // same name and height, 250 m: one summit
      tour('f', 'Wisshorn', 2700, 46.81793 + m(240), 9.80403), // 240 m from c: its own summit
      tour('g', 'Pischahorn', 2979, 46.83 + m(2500), 9.86), // same name and height 2.5 km away: never merged
    ];
    const fc = toursToGeoJSON(tours, {});
    expect(fc.features).toHaveLength(tours.length);
    const p = Object.fromEntries(fc.features.map((f) => [f.properties!.id, f.properties!]));
    const labelled = fc.features.filter((f) => f.properties!.lb === 1).map((f) => f.properties!.id);
    expect(labelled.sort()).toEqual(['a', 'd', 'f', 'g']);
    expect(p.a.sg).toBe('a');
    expect(p.b.sg).toBe('a');
    expect(p.c.sg).toBe('a');
    expect(p.e.sg).toBe('d');
    expect(p.f.sg).toBe('f');
    expect(p.g.sg).toBe('g');
    expect(SUMMIT_LABEL_RADIUS_M).toBe(150);
    expect(SUMMIT_NAME_RADIUS_M).toBe(300);
  });

  it('never lets a name chain summits kilometres apart (regression: Pizzo Centrale took Fortünéi’s and Rotstock’s labels)', () => {
    // as in the index near the Gotthard: a "Pizzo Centrale" tour ends on the dot shared with Rotstock and Fortünéi,
    // 2.7 km from the real Pizzo Centrale; Rotstock and Fortünéi also have their own dots
    const tours = [
      tour('pc', 'Pizzo Centrale', 2999, 46.57815, 8.61496),
      tour('pc2', 'Pizzo Centrale', 2999, 46.60227, 8.61169),
      tour('rs', 'Rotstock Südgipfel', 2950, 46.60227, 8.61169),
      tour('pf', 'Pizzo Fortünéi', 2810, 46.60227, 8.61169),
      tour('rs2', 'Rotstock Südgipfel', 2950, 46.58271, 8.61157),
      tour('pf2', 'Pizzo Fortünéi', 2810, 46.57475, 8.5881),
    ];
    const g = summitGroups(tours);
    const near = (i: number) => tours.findIndex((t, j) => g.lb[j] && dist(t, tours[i]) <= SUMMIT_NAME_RADIUS_M) >= 0;
    tours.forEach((t, i) => expect(near(i), t.id).toBe(true)); // every dot has a label next to it
    for (const id of ['pc', 'rs2', 'pf2']) expect(g.byId.get(id), id).toBe(id); // each real summit keeps its own
    expect(new Set(['pc2', 'rs', 'pf']).has(g.byId.get('rs')!)).toBe(true); // the shared dot: one of its own names
  });

  it('labels a chain of near summits within ~300 m of every dot', () => {
    // A–B 140 m, B–C 140 m, C–D 140 m: one chain, 420 m long; the far end gets its own label
    const tours = [0, 140, 280, 420].map((d, i) => tour(`t${i}`, `Top ${i}`, 2500 + i, 46.5 + m(d), 9.5));
    const g = summitGroups(tours);
    tours.forEach((t, i) => {
      const carrier = tours.find((u) => u.id === g.sg[i])!;
      expect(dist(t, carrier), t.id).toBeLessThanOrEqual(SUMMIT_NAME_RADIUS_M);
    });
  });

  it('labels the most common name of a summit, then the dot most tours share, then the higher one — never by input order', () => {
    const tours = [
      tour('x', 'Piz A', 3000, 46.5, 9.5),
      tour('y', 'Piz B', 3005, 46.5 + m(50), 9.5),
      tour('z', 'Piz B', 3005, 46.5 + m(50), 9.5),
    ];
    expect(summitGroups(tours).lb).toEqual(new Uint8Array([0, 1, 0]));
    expect(summitGroups([tour('x', 'Piz A', 3000, 46.5, 9.5), tour('y', 'Piz B', 3005, 46.5 + m(50), 9.5)]).lb).toEqual(
      new Uint8Array([0, 1]),
    );
    // one tour each, but two of them end on the same dot: that dot carries the label, though another name is higher
    const shared = [
      tour('h', 'Hoch', 3100, 46.5 + m(60), 9.5),
      tour('p', 'Piz P', 3000, 46.5, 9.5),
      tour('q', 'Piz Q', 2990, 46.5, 9.5),
    ];
    expect(summitGroups(shared).byId.get('h')).toBe('p');
    // the same tours in another order: the same carrier
    expect(summitGroups([...shared].reverse()).byId.get('h')).toBe('p');
    // a tie on one dot: the name with no tours elsewhere wins over one labelled elsewhere, though lower
    const hut = [
      tour('hut', 'Hut', 2300, 46.4, 7.4),
      tour('mis', 'Peak', 2378, 46.4, 7.4), // misplaced: the real Peak is 2 km away
      tour('peak', 'Peak', 2378, 46.4 + m(2000), 7.4),
    ];
    expect(summitGroups(hut).byId.get('mis')).toBe('hut');
    expect(summitGroups(hut).byId.get('peak')).toBe('peak');
  });

  it('shows only the label carrier, and no other label of the open tour’s summit', () => {
    const f = (props: Record<string, unknown>) => Boolean(at(tourLabelFilter(null), 12, props));
    expect(f({ lb: 1, sg: 'a' })).toBe(true);
    expect(f({ lb: 0, sg: 'a' })).toBe(false);
    const open = (props: Record<string, unknown>) => Boolean(at(tourLabelFilter('a'), 12, props));
    expect(open({ lb: 1, sg: 'a' })).toBe(false);
    expect(open({ lb: 1, sg: 'd' })).toBe(true);
    expect(buildStyle(DEFAULT_LAYERS.overlays).layers.find((l) => l.id === L.tourLabel)).toMatchObject({
      filter: tourLabelFilter(null),
    });
  });

  it('on the real index: every tour’s label within ~300 m, one per summit, near Davos the Schiahorn once', () => {
    const idx = JSON.parse(
      readFileSync(join(process.cwd(), 'public/data/tours-index.json'), 'utf8'),
    ) as TourIndexFile;
    const g = summitGroups(idx.tours);
    const labels = g.lb.reduce((a, b) => a + b, 0);
    expect(labels).toBeLessThan(idx.tours.length);
    const byId = new Map(idx.tours.map((t) => [t.id, t]));
    // every tour's label carrier is near it: no summit loses its label to one kilometres away
    idx.tours.forEach((t, i) => {
      const carrier = byId.get(g.sg[i])!;
      expect(g.lb[idx.tours.indexOf(carrier)], t.id).toBe(1);
      expect(dist(t, carrier), `${t.id} ${t.n}`).toBeLessThanOrEqual(SUMMIT_NAME_RADIUS_M);
    });
    const schia = idx.tours.map((t, i) => [t, i] as const).filter(([t]) => /Schiahorn/.test(t.n));
    expect(schia.length).toBeGreaterThan(1);
    expect(schia.filter(([, i]) => g.lb[i] === 1)).toHaveLength(1);
    // no two labels for the same name and height near each other
    const carriers = idx.tours.filter((_, i) => g.lb[i]);
    const key = (t: TourIndexEntry) => `${t.n}|${Math.round(t.el)}`;
    for (let a = 0; a < carriers.length; a++) {
      for (let b = a + 1; b < carriers.length; b++) {
        if (key(carriers[a]) !== key(carriers[b])) continue;
        expect(dist(carriers[a], carriers[b]), key(carriers[a])).toBeGreaterThan(SUMMIT_NAME_RADIUS_M);
      }
    }
    // summits the name chain used to leave bare (checked against swisstopo's gazetteer, Dec 2026)
    for (const name of ['Pizzo Fortünéi', 'Rotstock Südgipfel', 'Hohgant West / Wimmisgütsch', 'Mutschen (SG)', 'Nüssen / Nüssenstock', 'Wildhornhütte SAC']) {
      expect(carriers.some((t) => t.n === name), name).toBe(true);
    }
    // the hut's dot is shared with an Iffighore tour whose coordinates are the hut's: the hut keeps its name there
    expect(carriers.filter((t) => t.n === 'Iffighore / Iffigenhorn')).toHaveLength(1);
  });
});

describe('Map sheet and About', () => {
  const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const sheet = (overlays: MapOverlays = DEFAULT_LAYERS.overlays) =>
    renderToStaticMarkup(
      createElement(LayersSheet, { open: true, onClose: () => undefined, overlays, onOverlays: () => undefined }),
    );

  it('groups the switches: Avalanche, then Getting around', () => {
    expect(LAYER_GROUPS).toEqual([
      { title: 'Avalanche', ids: ['danger', 'slope', 'snow'] },
      { title: 'Getting around', ids: ['skiRoutes', 'access', 'restricted'] },
    ]);
    const html = sheet();
    const t = text(html);
    const order = [
      'Avalanche',
      'Avalanche danger map',
      'Slopes over 30°',
      'Snow map',
      'Getting around',
      'Ski touring routes',
      'Lifts, huts and stops',
      'Wildlife and firing areas',
    ].map((s) => t.indexOf(` ${s} `));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect((html.match(/<section aria-labelledby=/g) ?? []).length).toBe(2);
    expect((html.match(/role="switch"/g) ?? []).length).toBe(6);
    // both appear only zoomed in (lifts and huts from z11, stops z14, the areas z11.5): the hints say so
    expect(t).toContain('Lifts and huts open in winter, bus and train stops — shown as you zoom in');
    expect(t).toContain('Wildlife zones and reserves, military firing — shown as you zoom in');
    expect(t).not.toContain('Wildlife rest zones');
  });

  it('shows the new switches on by default and each switch’s state', () => {
    const checked = (html: string) =>
      [...html.matchAll(/role="switch" aria-checked="(true|false)"/g)].map((m) => m[1] === 'true');
    // danger, slope, snow, routes, access, restricted
    expect(checked(sheet())).toEqual([true, false, false, true, true, true]);
    expect(checked(sheet({ ...DEFAULT_LAYERS.overlays, restricted: false, access: false }))).toEqual([
      true,
      false,
      false,
      true,
      false,
      false,
    ]);
    for (const b of sheet().match(/<button[^>]*role="switch"[^>]*>/g) ?? []) expect(b).toMatch(/min-h-\[60px\]/);
  });

  it('credits the new sources in the sheet and in About', () => {
    const t = text(sheet());
    for (const s of ['© swisstopo', 'Wildlife areas © cantons / FOEN', 'Swiss Armed Forces', 'FOT', 'Snow data © SLF (CC BY 4.0)']) {
      expect(t).toContain(s);
    }
    const about = text(renderToStaticMarkup(createElement(AboutSheet, { open: true, onClose: () => undefined })));
    expect(about).toContain('FOEN and cantons via geo.admin.ch');
    expect(about).toContain('Wildlife rest zones and wildlife reserves');
    // the snow map's depth: the model corrected with SLF's stations, both credited for it
    expect(about).toContain('modelled snow depth (KENDA-CH1, corrected with SLF stations)');
    expect(about).toContain('station depths that correct the snow map’s depth');
    expect(about).toContain('Military firing areas');
    expect(about).toContain('Public transport stops');
    expect(about).toContain('lifts and huts open in winter');
  });
});
