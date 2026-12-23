import type { ExpressionSpecification } from '@maplibre/maplibre-gl-style-spec';
import type {
  DangerLevel,
  MapAltRoute,
  RiskClass,
  TourDetail,
  TourIndexEntry,
  TourLinesFile,
} from '@/lib/types';
import { decodePolyline } from '@/lib/polyline';
import { DANGER_COLORS, RISK_COLORS } from './colors';

/** Pure helpers: GeoJSON builders, gradient ramps and camera maths. No MapLibre runtime import. */

type Pt = GeoJSON.Feature<GeoJSON.Point>;
export type FC = GeoJSON.FeatureCollection;

export const EMPTY_FC: FC = { type: 'FeatureCollection', features: [] };

/** Switzerland. CH_VIEW frames the country; CH_MAX_BOUNDS is the pan limit on small screens. */
export const CH_VIEW: [number, number, number, number] = [5.96, 45.82, 10.49, 47.81];
export const CH_MAX_BOUNDS: [number, number, number, number] = [5.4, 45.6, 11.0, 48.0];
export const CH_CENTER: [number, number] = [8.23, 46.8];
/**
 * MapLibre zoom levels are based on 512 px tiles (= Leaflet/256-px zoom − 1).
 * 5.5 is just low enough to frame all of Switzerland on a 320 px wide phone.
 */
export const MIN_ZOOM = 5.5;
export const MAX_INITIAL_ZOOM = 7.8;
/** World size in CSS px at zoom z (MapLibre uses 512 px tiles). */
const worldSize = (z: number) => 512 * Math.pow(2, z);

// ─────────────── projections ───────────────

const mercX = (lon: number) => (lon + 180) / 360;
const mercY = (lat: number) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
const latFromMercY = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;

// ─────────────── GeoJSON builders ───────────────

/** Summits closer than this (m) are one summit for the labels (several tours to one top have nearby end points). */
export const SUMMIT_LABEL_RADIUS_M = 150;
/**
 * Tours with the same name and height are one summit for the labels up to this far apart (m): a little more than
 * SUMMIT_LABEL_RADIUS_M (end points of routes to one top), never kilometres (the same name on another summit, or a
 * data slip, would take that summit's label away).
 */
export const SUMMIT_NAME_RADIUS_M = 300;

/** Per tour (same order as the input): its summit group (`sg`, the id of the tour carrying the label) and `lb`. */
export interface SummitGroups {
  sg: string[];
  /** 1 = this tour carries its summit's label. */
  lb: Uint8Array;
  /** tour id → sg */
  byId: Map<string, string>;
}

const groupsOf = new WeakMap<readonly TourIndexEntry[], SummitGroups>();

/**
 * Groups the tours by summit so each summit is labelled once: tours whose summits lie within SUMMIT_LABEL_RADIUS_M, or
 * with the same name and height within SUMMIT_NAME_RADIUS_M (chained). A name never joins tours that are far apart.
 * The label goes to the group's most common name + height, then to the dot shared by the most tours, then to the
 * higher summit, then to the smallest id (never the input order); members of a chain more than SUMMIT_NAME_RADIUS_M
 * from that carrier are labelled among themselves, so every dot has its summit's label within that radius. Once per
 * tours array.
 */
export function summitGroups(tours: readonly TourIndexEntry[]): SummitGroups {
  const hit = groupsOf.get(tours);
  if (hit) return hit;
  const n = tours.length;
  const keys = tours.map((t) => `${(t.n ?? '').trim().toLowerCase()}|${Math.round(t.el)}`);
  const ok = (i: number) => Number.isFinite(tours[i].lat) && Number.isFinite(tours[i].lon);
  const dist = (i: number, j: number) => {
    const a = tours[i];
    const b = tours[j];
    return Math.hypot((b.lat - a.lat) * 111320, (b.lon - a.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180));
  };
  const R = SUMMIT_LABEL_RADIUS_M;
  const RN = SUMMIT_NAME_RADIUS_M;
  const joins = (i: number, j: number) => {
    if (!ok(i) || !ok(j)) return false;
    const d = dist(i, j);
    return d <= R || (d <= RN && keys[i] === keys[j]);
  };

  /** Union-find over `idx` with `joins` (pairs from `pairs`): the groups, as lists of indices. */
  const groupsAmong = (idx: number[], pairs: Iterable<[number, number]>): number[][] => {
    const parent = new Map<number, number>(idx.map((i) => [i, i]));
    const find = (i: number): number => {
      let r = i;
      while (parent.get(r) !== r) r = parent.get(r)!;
      while (parent.get(i) !== r) {
        const next = parent.get(i)!;
        parent.set(i, r);
        i = next;
      }
      return r;
    };
    for (const [a, b] of pairs) {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent.set(Math.max(ra, rb), Math.min(ra, rb));
    }
    const out = new Map<number, number[]>();
    for (const i of idx) {
      const r = find(i);
      const m = out.get(r);
      if (m) m.push(i);
      else out.set(r, [i]);
    }
    return [...out.values()];
  };

  // Every joining pair, from a grid of cells as wide as the larger radius (pairs lie in neighbouring cells).
  const dLat = RN / 111320;
  const dLon = dLat / Math.cos((46.8 * Math.PI) / 180);
  const cells = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    if (!ok(i)) continue;
    const c = `${Math.floor(tours[i].lat / dLat)}|${Math.floor(tours[i].lon / dLon)}`;
    const list = cells.get(c);
    if (list) list.push(i);
    else cells.set(c, [i]);
  }
  const pairs: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    if (!ok(i)) continue;
    const cy = Math.floor(tours[i].lat / dLat);
    const cx = Math.floor(tours[i].lon / dLon);
    for (let y = cy - 1; y <= cy + 1; y++) {
      for (let x = cx - 1; x <= cx + 1; x++) {
        for (const j of cells.get(`${y}|${x}`) ?? []) if (j > i && joins(i, j)) pairs.push([i, j]);
      }
    }
  }

  const sg: string[] = new Array(n);
  const lb = new Uint8Array(n);
  const byId = new Map<string, string>();
  const spotOf = (i: number) => `${tours[i].lat},${tours[i].lon}`;
  /** How many tours in the whole index carry each name + height (a name with tours outside a group is labelled there). */
  const keyTotal = new Map<string, number>();
  for (const k of keys) keyTotal.set(k, (keyTotal.get(k) ?? 0) + 1);
  /**
   * Labels one group: the carrier is the most common name + height, then the dot most tours share, then a name with no
   * tours outside this group (one that is labelled elsewhere would otherwise take a second label here, e.g. a tour with
   * misplaced coordinates sharing a hut's dot), then the higher, then the smallest id. Members more than RN from it (a
   * chain of near summits can be wider) are grouped again among themselves, so every dot has its label within RN.
   */
  const label = (list: number[]) => {
    const byKey = new Map<string, number>();
    const bySpot = new Map<string, number>();
    for (const i of list) {
      byKey.set(keys[i], (byKey.get(keys[i]) ?? 0) + 1);
      bySpot.set(spotOf(i), (bySpot.get(spotOf(i)) ?? 0) + 1);
    }
    const onlyHere = (i: number) => (keyTotal.get(keys[i]) === byKey.get(keys[i]) ? 1 : 0);
    const rank = (i: number) => [byKey.get(keys[i])!, bySpot.get(spotOf(i))!, onlyHere(i), Math.round(tours[i].el) || 0];
    let best = list[0];
    let rb = rank(best);
    for (const i of list) {
      const ri = rank(i);
      const at = ri.findIndex((v, k) => v !== rb[k]);
      const better = at >= 0 ? ri[at] > rb[at] : tours[i].id < tours[best].id;
      if (better) {
        best = i;
        rb = ri;
      }
    }
    lb[best] = 1;
    const far: number[] = [];
    for (const i of list) {
      if (i !== best && ok(i) && ok(best) && dist(i, best) > RN) {
        far.push(i);
        continue;
      }
      sg[i] = tours[best].id;
      byId.set(tours[i].id, tours[best].id);
    }
    if (!far.length) return;
    const farPairs: [number, number][] = [];
    for (let a = 0; a < far.length; a++) for (let b = a + 1; b < far.length; b++) if (joins(far[a], far[b])) farPairs.push([far[a], far[b]]);
    for (const g of groupsAmong(far, farPairs)) label(g);
  };
  for (const g of groupsAmong(Array.from({ length: n }, (_, i) => i), pairs)) label(g);

  const out = { sg, lb, byId };
  groupsOf.set(tours, out);
  return out;
}

/**
 * Tour points. Properties: id, name, el, cls (verdict), top (1 = Be careful only up to a height, the top is Not today), d, sg (summit group: the id of the tour labelling the summit)
 * and lb (1 = carries the summit's label; summitGroups). Every tour keeps its point.
 */
export function toursToGeoJSON(
  tours: TourIndexEntry[],
  ratings: Record<string, RiskClass>,
  upTo: Record<string, number> = {},
): FC {
  const groups = summitGroups(tours);
  const features: Pt[] = new Array(tours.length);
  for (let i = 0; i < tours.length; i++) {
    const t = tours[i];
    features[i] = {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [t.lon, t.lat] },
      properties: {
        id: t.id,
        name: t.n,
        el: Math.round(t.el),
        cls: ratings[t.id] ?? 'unknown',
        top: upTo[t.id] != null ? 1 : 0,
        d: t.d,
        sg: groups.sg[i],
        lb: groups.lb[i],
      },
    };
  }
  return { type: 'FeatureCollection', features };
}

export function pointFC(lon: number, lat: number, properties: Record<string, unknown>): FC {
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] }, properties }],
  };
}

/** Other routes to the selected summit as tappable lines (the selected one excluded). */
export function altRoutesFC(alts: readonly MapAltRoute[], selectedId: string | null): FC {
  const features: GeoJSON.Feature[] = [];
  for (const a of alts) {
    if (a.id === selectedId || a.lat.length < 2 || a.lat.length !== a.lon.length) continue;
    const coords: [number, number][] = [];
    for (let i = 0; i < a.lat.length; i++) coords.push([a.lon[i], a.lat[i]]);
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: coords },
      properties: { id: a.id, label: a.label, cls: a.cls },
    });
  }
  return { type: 'FeatureCollection', features } as FC;
}

/**
 * The route network: one LineString per tour / section, properties {id, k} (k = 1: section without a route
 * description). Lines that don't decode to at least two points are skipped.
 */
export function routeLinesFC(file: TourLinesFile | null | undefined): FC {
  if (!file || !Array.isArray(file.lines)) return EMPTY_FC;
  const features = routeLineFeatures(file.lines, 0, file.lines.length, sectionIds(file));
  return { type: 'FeatureCollection', features } as FC;
}

/** Ids of the network sections in a lines file (drawn dashed: k = 1). */
export function sectionIds(file: TourLinesFile): Set<string> {
  return new Set((file.sections ?? []).map((s) => s.id));
}

/**
 * Rows [from, to) of a lines file as features, each with a numeric feature id (its row) so the map can take them
 * in batches (GeoJSONSource.updateData). Rows that don't decode to two points are skipped.
 */
export function routeLineFeatures(
  rows: TourLinesFile['lines'],
  from: number,
  to: number,
  sections: Set<string>,
): GeoJSON.Feature<GeoJSON.LineString>[] {
  const out: GeoJSON.Feature<GeoJSON.LineString>[] = [];
  for (let i = Math.max(0, from); i < Math.min(to, rows.length); i++) {
    const row = rows[i];
    if (!Array.isArray(row) || typeof row[0] !== 'string' || typeof row[1] !== 'string') continue;
    const coords = decodePolyline(row[1]);
    if (coords.length < 2) continue;
    out.push({
      type: 'Feature',
      id: i,
      geometry: { type: 'LineString', coordinates: coords },
      properties: { id: row[0], k: sections.has(row[0]) ? 1 : 0 },
    });
  }
  return out;
}

export function trackLine(detail: TourDetail): FC {
  const coords: [number, number][] = [];
  for (let i = 0; i < detail.lat.length; i++) coords.push([detail.lon[i], detail.lat[i]]);
  return {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', geometry: { type: 'LineString', coordinates: coords }, properties: {} }],
  };
}

// Snow stations are not drawn on the map: the snow map's spot card names the nearest one (snow-layer.ts nearestStation).

// ─────────────── risk-coloured route ───────────────

/** A colour ramp along the line: [fraction 0..1, colour]. */
export type Stops = [number, string][];

/**
 * Colour stops along the track from per-sample risk classes. Fractions are measured in
 * Web-Mercator distance so they line up with MapLibre's `line-progress`.
 * Colour changes are placed half-way between the two samples, with a hard edge.
 */
export function trackStops(detail: TourDetail, samples: RiskClass[] | undefined): Stops {
  const n = detail.lat.length;
  if (n < 2) return [[0, RISK_COLORS.unknown]];
  const cum = new Float64Array(n);
  let px = mercX(detail.lon[0]);
  let py = mercY(detail.lat[0]);
  for (let i = 1; i < n; i++) {
    const x = mercX(detail.lon[i]);
    const y = mercY(detail.lat[i]);
    cum[i] = cum[i - 1] + Math.hypot(x - px, y - py);
    px = x;
    py = y;
  }
  const total = cum[n - 1] || 1;
  const colorAt = (i: number) => RISK_COLORS[samples?.[i] ?? 'unknown'] ?? RISK_COLORS.unknown;
  const stops: Stops = [[0, colorAt(0)]];
  for (let i = 1; i < n; i++) {
    const c = colorAt(i);
    const prev = stops[stops.length - 1][1];
    if (c === prev) continue;
    const f = (cum[i - 1] + cum[i]) / 2 / total;
    stops.push([Math.max(0, f - 1e-5), prev], [f, c]);
  }
  return stops;
}

function hexToRgba(hex: string, a: number): string {
  const h = hex.replace('#', '');
  const v = h.length === 3 ? h.split('').map((x) => x + x).join('') : h;
  const r = parseInt(v.slice(0, 2), 16);
  const g = parseInt(v.slice(2, 4), 16);
  const b = parseInt(v.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${a})`;
}

export const HIDDEN_RAMP: ExpressionSpecification = [
  'interpolate',
  ['linear'],
  ['line-progress'],
  0,
  'rgba(255,255,255,0)',
  1,
  'rgba(255,255,255,0)',
];

const colorAtFraction = (stops: Stops, p: number): string => {
  let c = stops[0]?.[1] ?? 'rgba(255,255,255,0)';
  for (const [t, col] of stops) {
    if (t > p) break;
    c = col;
  }
  return c;
};

/**
 * `line-gradient` expression for the stops, revealed up to `progress` (0..1).
 * Beyond the reveal point the line is fully transparent (same hue, so no dark fringe).
 */
export function rampExpression(stops: Stops, progress = 1): ExpressionSpecification {
  if (stops.length === 0) return HIDDEN_RAMP;
  const out: (number | string)[] = [];
  let last = -Infinity;
  const push = (t: number, c: string) => {
    if (t > last) {
      out.push(t, c);
      last = t;
    }
  };
  for (const [t, c] of stops) {
    if (t > progress) break;
    push(t, c);
  }
  if (progress < 1) {
    const c = colorAtFraction(stops, progress);
    push(progress, c);
    push(progress + 1e-4, c.startsWith('#') ? hexToRgba(c, 0) : 'rgba(255,255,255,0)');
  }
  if (out.length < 4) push(Math.max(last, 0) + 1e-4, (out[out.length - 1] as string) ?? 'rgba(0,0,0,0)');
  return ['interpolate', ['linear'], ['line-progress'], ...out] as unknown as ExpressionSpecification;
}



/** Single-colour stops (used for the white casing). */
export const solidStops = (color: string): Stops => [[0, color]];

// ─────────────── danger overlay ───────────────

/**
 * Each region's danger level as a number (0 without one), for drawing the higher level last where two regions' outlines
 * touch (line-sort-key).
 */
export function dangerLevelExpression(levels: Record<string, DangerLevel>): ExpressionSpecification | number {
  const byLevel: Record<number, string[]> = {};
  for (const [id, lvl] of Object.entries(levels)) {
    if (!lvl || lvl < 1 || lvl > 5) continue;
    (byLevel[lvl] ||= []).push(id);
  }
  const args: unknown[] = [];
  for (const lvl of [1, 2, 3, 4, 5]) if (byLevel[lvl]?.length) args.push(byLevel[lvl], lvl);
  if (!args.length) return 0;
  return ['match', ['to-string', ['get', 'id']], ...args, 0] as unknown as ExpressionSpecification;
}

export function dangerColorExpression(levels: Record<string, DangerLevel>): ExpressionSpecification | string {
  const byLevel: Record<number, string[]> = {};
  for (const [id, lvl] of Object.entries(levels)) {
    if (!lvl || lvl < 1 || lvl > 5) continue;
    (byLevel[lvl] ||= []).push(id);
  }
  const args: unknown[] = [];
  for (const lvl of [1, 2, 3, 4, 5] as DangerLevel[]) {
    const ids = byLevel[lvl];
    if (ids && ids.length) args.push(ids, DANGER_COLORS[lvl]);
  }
  if (!args.length) return 'rgba(0,0,0,0)';
  return ['match', ['to-string', ['get', 'id']], ...args, 'rgba(0,0,0,0)'] as unknown as ExpressionSpecification;
}

// ─────────────── camera maths ───────────────

export function trackBounds(detail: TourDetail): [[number, number], [number, number]] | null {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  for (let i = 0; i < detail.lat.length; i++) {
    const la = detail.lat[i];
    const lo = detail.lon[i];
    if (!Number.isFinite(la) || !Number.isFinite(lo)) continue;
    if (lo < w) w = lo;
    if (lo > e) e = lo;
    if (la < s) s = la;
    if (la > n) n = la;
  }
  if (!Number.isFinite(w)) return null;
  // Avoid a degenerate box (very short tracks): at least ~300 m.
  const minSpan = 0.003;
  if (e - w < minSpan) {
    const c = (e + w) / 2;
    w = c - minSpan / 2;
    e = c + minSpan / 2;
  }
  if (n - s < minSpan) {
    const c = (n + s) / 2;
    s = c - minSpan / 2;
    n = c + minSpan / 2;
  }
  return [
    [w, s],
    [e, n],
  ];
}

/** Initial compass bearing (degrees, 0 = north) from a to b. */
export function bearingBetween(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const φ1 = (aLat * Math.PI) / 180;
  const φ2 = (bLat * Math.PI) / 180;
  const Δλ = ((bLon - aLon) * Math.PI) / 180;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  const θ = (Math.atan2(y, x) * 180) / Math.PI;
  return ((θ + 540) % 360) - 180;
}

/**
 * Pan limit that keeps Switzerland in view but never forces the camera above `minZoom`:
 * on screens larger than CH at that zoom the box is widened so all of Switzerland stays reachable.
 */
export function maxBoundsFor(
  width: number,
  height: number,
  minZoom: number = MIN_ZOOM,
): [[number, number], [number, number]] {
  const [w, s, e, n] = CH_MAX_BOUNDS;
  const world = worldSize(minZoom);
  const needX = (width / world) * 1.02;
  const needY = (height / world) * 1.02;
  let x0 = mercX(w);
  let x1 = mercX(e);
  let y0 = mercY(n); // top (smaller y)
  let y1 = mercY(s);
  if (x1 - x0 < needX) {
    const c = (x0 + x1) / 2;
    x0 = c - needX / 2;
    x1 = c + needX / 2;
  }
  if (y1 - y0 < needY) {
    const c = (y0 + y1) / 2;
    y0 = c - needY / 2;
    y1 = c + needY / 2;
  }
  return [
    [x0 * 360 - 180, latFromMercY(y1)],
    [x1 * 360 - 180, latFromMercY(y0)],
  ];
}

/** Lowest zoom for this screen: a little wider than "all of Switzerland", never below MIN_ZOOM. */
export function minZoomFor(width: number, height: number): number {
  return Math.max(MIN_ZOOM, Math.min(7, initialZoomFor(width, height, 0, 0) - 0.4));
}

/** Zoom that frames all of Switzerland in the free area of the screen. */
export function initialZoomFor(width: number, height: number, top: number, bottom: number): number {
  const [w, s, e, n] = CH_VIEW;
  const availW = Math.max(120, width - 24);
  const availH = Math.max(120, height - top - bottom - 24);
  const zx = Math.log2(availW / 512 / (mercX(e) - mercX(w)));
  const zy = Math.log2(availH / 512 / (mercY(s) - mercY(n)));
  const z = Math.min(zx, zy);
  return Math.max(MIN_ZOOM, Math.min(MAX_INITIAL_ZOOM, Number.isFinite(z) ? z : MIN_ZOOM));
}
