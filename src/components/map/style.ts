import type {
  ExpressionSpecification,
  LayerSpecification,
  SourceSpecification,
  StyleSpecification,
} from '@maplibre/maplibre-gl-style-spec';
import type { MapOverlays } from '@/lib/types';
import { HALO, INK, INK_SOFT, MAP_BACKGROUND, RISK_COLORS, ROUTE_BLUE, SKY, SNOW_COLORS } from './colors';
import { DONUT_PREFIX } from './images';
import { EMPTY_FC, HIDDEN_RAMP } from './geo';

/** The whole map style, built inline once. Props only ever toggle visibility / paint / data. */

export const FONT_REGULAR = 'Frutiger Neue Regular';
export const FONT_BOLD = 'Frutiger Neue Bold';
const GLYPHS = 'https://vectortiles.geo.admin.ch/fonts/{fontstack}/{range}.pbf';

const SWISSTOPO_ATTR = '<a href="https://www.swisstopo.admin.ch" target="_blank" rel="noopener">© swisstopo</a>';
const TERRAIN_ATTR =
  'Terrain: <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">Mapzen / AWS Open Data</a>';
export const SLF_ATTR = '<a href="https://www.slf.ch" target="_blank" rel="noopener">Avalanche data © SLF</a>';

/**
 * swisstopo's 3857 tile grid (measured): tiles outside roughly [4.0, 44.35, 13.5, 48.75] answer 400,
 * so no requests are made outside this box. Inside it, areas beyond the map's coverage are white.
 */
const SWISSTOPO_BOUNDS: [number, number, number, number] = [4.2, 44.45, 13.3, 48.65];

const wmts = (layer: string, fmt: 'jpeg' | 'png') =>
  `https://wmts.geo.admin.ch/1.0.0/${layer}/default/current/3857/{z}/{x}/{y}.${fmt}`;

// ─────────────── ids ───────────────

export const OVERLAY_LAYERS: Record<keyof MapOverlays, string[]> = {
  slope: ['ov-slope'],
  skiRoutes: ['net-casing', 'net-line', 'net-hit'],
  wildlife: ['ov-wildlife'],
  danger: ['danger-fill', 'danger-line'],
  snow: ['snow-circle', 'snow-label'],
};

export const L = {
  hillshade: 'hillshade',
  dangerFill: 'danger-fill',
  dangerLine: 'danger-line',
  snowCircle: 'snow-circle',
  snowLabel: 'snow-label',
  netCasing: 'net-casing',
  netLine: 'net-line',
  netHit: 'net-hit',
  altCasing: 'alt-casing',
  altLine: 'alt-line',
  altHit: 'alt-hit',
  altLabel: 'alt-label',
  routeGlow: 'route-glow',
  routeCasing: 'route-casing',
  routeLine: 'route-line',
  routeStart: 'route-start',
  routeStartLabel: 'route-start-label',
  routeTurn: 'route-turn',
  routeTurnLabel: 'route-turn-label',
  cluster: 'tour-cluster',
  tourShadow: 'tour-shadow',
  tourPoint: 'tour-point',
  tourGlyph: 'tour-glyph',
  tourLabel: 'tour-label',
  selHalo: 'sel-halo',
  selPoint: 'sel-point',
  selIcon: 'sel-icon',
  selLabel: 'sel-label',
} as const;

export const S = {
  terrain: 'dem-terrain',
  shade: 'dem-shade',
  regions: 'regions',
  snow: 'snow',
  lines: 'route-lines',
  route: 'route',
  routeStart: 'route-start',
  routeTurn: 'route-turn',
  alts: 'alt-routes',
  tours: 'tours',
  selected: 'selected',
} as const;

/** Layers a tap can hit, in priority order. */
export const TAP_LAYERS = [L.selPoint, L.tourPoint, L.altHit, L.netHit, L.cluster] as const;

/** Route lines appear from this zoom (below it they would be a solid blue mesh). */
export const NET_MIN_ZOOM = 10;

export const TERRAIN_EXAGGERATION = 1.4;

// ─────────────── expressions ───────────────

/**
 * White verdict glyphs (✓ / ! / ✕ / ?) drawn inside tour points, so the verdict never relies on colour alone
 * (green and red look alike with red-green colour blindness). Image ids: "verdict-{cls}-{s|l}", drawn on demand.
 */
export const GLYPH_PREFIX = 'verdict-';
const verdictGlyph = (size: 's' | 'l'): ExpressionSpecification => [
  'match',
  ['get', 'cls'],
  'green',
  `${GLYPH_PREFIX}green-${size}`,
  'orange',
  `${GLYPH_PREFIX}orange-${size}`,
  'red',
  `${GLYPH_PREFIX}red-${size}`,
  `${GLYPH_PREFIX}unknown-${size}`,
];

const verdictColor: ExpressionSpecification = [
  'match',
  ['get', 'cls'],
  'green',
  RISK_COLORS.green,
  'orange',
  RISK_COLORS.orange,
  'red',
  RISK_COLORS.red,
  RISK_COLORS.unknown,
];

/** Share of a cluster in twelfths; any red/orange member always shows as at least one slice. */
const twelfths = (key: 'g' | 'o' | 'r', atLeastOne: boolean): ExpressionSpecification => {
  const share: ExpressionSpecification = ['round', ['*', 12, ['/', ['get', key], ['get', 'point_count']]]];
  return atLeastOne ? ['case', ['>', ['get', key], 0], ['max', 1, share], 0] : share;
};

const donutImage: ExpressionSpecification = [
  'concat',
  DONUT_PREFIX,
  ['step', ['get', 'point_count'], 's', 10, 'm', 50, 'l', 200, 'x'],
  '-',
  twelfths('g', false),
  '-',
  twelfths('o', true),
  '-',
  twelfths('r', true),
];

const summitLabel = (scale = 1): ExpressionSpecification => [
  'format',
  ['get', 'name'],
  { 'text-font': ['literal', [FONT_BOLD]] },
  '  ',
  {},
  ['to-string', ['get', 'el']],
  { 'text-font': ['literal', [FONT_REGULAR]], 'font-scale': 0.84 * scale, 'text-color': INK_SOFT },
];

const hasHs: ExpressionSpecification = ['==', ['typeof', ['get', 'hs']], 'number'];
const hsValue: ExpressionSpecification = ['coalesce', ['get', 'hs'], 0];
const hsRadius = (k: number): ExpressionSpecification => [
  'case',
  hasHs,
  ['*', k, ['interpolate', ['linear'], hsValue, 0, 3, 50, 4.5, 150, 7, 300, 10]],
  2.5 * k,
];

// ─────────────── style ───────────────

function raster(layer: string, fmt: 'jpeg' | 'png', maxzoom: number): SourceSpecification {
  return {
    type: 'raster',
    tiles: [wmts(layer, fmt)],
    tileSize: 256,
    maxzoom,
    bounds: SWISSTOPO_BOUNDS,
    attribution: SWISSTOPO_ATTR,
  };
}

const vis = (on: boolean) => (on ? 'visible' : 'none') as 'visible' | 'none';

export function buildStyle(overlays: MapOverlays): StyleSpecification {
  const sources: Record<string, SourceSpecification> = {
    'src-winter': raster('ch.swisstopo.pixelkarte-farbe-winter', 'jpeg', 18),
    'src-slope': raster('ch.swisstopo.hangneigung-ueber_30', 'png', 17),
    'src-wildlife': raster('ch.bafu.wrz-wildruhezonen_portal', 'png', 18),
    // Two DEM sources on purpose: MapLibre renders terrain and hillshade better from separate sources.
    [S.terrain]: {
      type: 'raster-dem',
      tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
      tileSize: 256,
      encoding: 'terrarium',
      maxzoom: 14,
      attribution: TERRAIN_ATTR,
    },
    [S.shade]: {
      type: 'raster-dem',
      tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
      tileSize: 256,
      encoding: 'terrarium',
      maxzoom: 12,
      attribution: TERRAIN_ATTR,
    },
    [S.regions]: { type: 'geojson', data: EMPTY_FC },
    [S.snow]: { type: 'geojson', data: EMPTY_FC },
    [S.lines]: { type: 'geojson', data: EMPTY_FC },
    [S.route]: { type: 'geojson', data: EMPTY_FC, lineMetrics: true },
    [S.routeStart]: { type: 'geojson', data: EMPTY_FC },
    [S.routeTurn]: { type: 'geojson', data: EMPTY_FC },
    [S.alts]: { type: 'geojson', data: EMPTY_FC },
    [S.tours]: {
      type: 'geojson',
      data: EMPTY_FC,
      cluster: true,
      clusterMaxZoom: 9,
      clusterRadius: 36,
      clusterProperties: {
        g: ['+', ['case', ['==', ['get', 'cls'], 'green'], 1, 0]],
        o: ['+', ['case', ['==', ['get', 'cls'], 'orange'], 1, 0]],
        r: ['+', ['case', ['==', ['get', 'cls'], 'red'], 1, 0]],
      },
    },
    [S.selected]: { type: 'geojson', data: EMPTY_FC },
  };

  const layers: LayerSpecification[] = [
    { id: 'background', type: 'background', paint: { 'background-color': MAP_BACKGROUND } },

    // base map: the swisstopo winter national map (winter only — no summer or aerial map)
    {
      id: 'base-winter',
      type: 'raster',
      source: 'src-winter',
      paint: { 'raster-fade-duration': 250 },
    },
    {
      id: L.hillshade,
      type: 'hillshade',
      source: S.shade,
      minzoom: 9,
      paint: {
        'hillshade-exaggeration': ['interpolate', ['linear'], ['zoom'], 9, 0.12, 13, 0.22],
        'hillshade-shadow-color': '#2c3e5c',
        'hillshade-highlight-color': 'rgba(255,255,255,0.35)',
        'hillshade-accent-color': '#2c3e5c',
      },
    },

    // swisstopo overlays
    {
      id: 'ov-slope',
      type: 'raster',
      source: 'src-slope',
      layout: { visibility: vis(overlays.slope) },
      paint: { 'raster-opacity': 0.55 },
    },
    {
      id: 'ov-wildlife',
      type: 'raster',
      source: 'src-wildlife',
      layout: { visibility: vis(overlays.wildlife) },
      paint: { 'raster-opacity': 0.6 },
    },

    // SLF danger levels per micro-region
    {
      id: L.dangerFill,
      type: 'fill',
      source: S.regions,
      layout: { visibility: vis(overlays.danger) },
      paint: {
        'fill-color': 'rgba(0,0,0,0)',
        'fill-opacity': ['interpolate', ['linear'], ['zoom'], 7, 0.36, 12, 0.12],
        'fill-antialias': false,
      },
    },
    {
      id: L.dangerLine,
      type: 'line',
      source: S.regions,
      layout: { visibility: vis(overlays.danger), 'line-join': 'round' },
      paint: {
        'line-color': 'rgba(15,23,42,0.28)',
        'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.4, 12, 1],
      },
    },

    // snow stations (dots)
    {
      id: L.snowCircle,
      type: 'circle',
      source: S.snow,
      layout: { visibility: vis(overlays.snow) },
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 7, hsRadius(0.85), 12, hsRadius(1.35)],
        'circle-color': [
          'case',
          hasHs,
          [
            'interpolate',
            ['linear'],
            ['coalesce', ['get', 'hs24'], 0],
            0,
            SNOW_COLORS.base,
            2,
            SNOW_COLORS.fresh,
            25,
            SNOW_COLORS.lots,
          ],
          SNOW_COLORS.none,
        ],
        'circle-opacity': 0.9,
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 1.5,
      },
    },

    // the route network: every tour and network section as a thin swisstopo-blue line; tap one to open it.
    // Sections without a route description (k = 1) are dashed.
    {
      id: L.netCasing,
      type: 'line',
      source: S.lines,
      minzoom: NET_MIN_ZOOM,
      layout: { visibility: vis(overlays.skiRoutes), 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#ffffff',
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 2.6, 13, 4, 16, 5.5],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.35, 12, 0.7],
      },
    },
    {
      id: L.netLine,
      type: 'line',
      source: S.lines,
      minzoom: NET_MIN_ZOOM,
      layout: { visibility: vis(overlays.skiRoutes), 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ROUTE_BLUE,
        'line-width': ['interpolate', ['linear'], ['zoom'], 10, 1, 13, 1.9, 16, 3],
        'line-opacity': ['interpolate', ['linear'], ['zoom'], 10, 0.55, 12, 0.9],
        'line-dasharray': ['case', ['==', ['get', 'k'], 1], ['literal', [2, 1.6]], ['literal', [1, 0]]],
      },
    },
    {
      // invisible, finger-wide hit area (transparent colour keeps it hit-testable)
      id: L.netHit,
      type: 'line',
      source: S.lines,
      minzoom: NET_MIN_ZOOM,
      layout: { visibility: vis(overlays.skiRoutes), 'line-cap': 'round', 'line-join': 'round' },
      // opacity 0: MapLibre skips drawing it, while taps still find it (queryRenderedFeatures)
      paint: { 'line-color': '#000000', 'line-opacity': 0, 'line-width': 22 },
    },

    // other routes to the selected summit: thin dashed lines in their verdict colour, tap to switch
    {
      id: L.altCasing,
      type: 'line',
      source: S.alts,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': '#ffffff',
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 3, 12, 5, 15, 7],
        'line-opacity': 0.85,
      },
    },
    {
      id: L.altLine,
      type: 'line',
      source: S.alts,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': verdictColor,
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 1.6, 12, 2.8, 15, 4],
        'line-dasharray': [1.6, 1.4],
        'line-opacity': 0.9,
      },
    },
    {
      // invisible, finger-wide hit area (queried on tap; transparent colour keeps it hit-testable)
      id: L.altHit,
      type: 'line',
      source: S.alts,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': '#000000', 'line-opacity': 0, 'line-width': 26 },
    },
    {
      id: L.altLabel,
      type: 'symbol',
      source: S.alts,
      minzoom: 10.5,
      layout: {
        'symbol-placement': 'line',
        'symbol-spacing': 320,
        'text-field': ['get', 'label'],
        'text-font': [FONT_BOLD],
        'text-size': 12,
        'text-max-angle': 35,
        'text-padding': 8,
      },
      paint: { 'text-color': INK, 'text-halo-color': HALO, 'text-halo-width': 1.6 },
    },

    // selected route: glow, white casing, risk-coloured core
    {
      id: L.routeGlow,
      type: 'line',
      source: S.route,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 10, 12, 18, 15, 26],
        'line-blur': ['interpolate', ['linear'], ['zoom'], 8, 5, 12, 9, 15, 13],
        'line-opacity': 0.5,
        'line-gradient': HIDDEN_RAMP,
      },
    },
    {
      id: L.routeCasing,
      type: 'line',
      source: S.route,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 4.5, 12, 7.5, 15, 10.5],
        'line-gradient': HIDDEN_RAMP,
      },
    },
    {
      id: L.routeLine,
      type: 'line',
      source: S.route,
      layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-width': ['interpolate', ['linear'], ['zoom'], 8, 2.4, 12, 4.4, 15, 6.5],
        'line-gradient': HIDDEN_RAMP,
      },
    },

    // tours: clusters (canvas donuts) …
    {
      id: L.cluster,
      type: 'symbol',
      source: S.tours,
      filter: ['has', 'point_count'],
      layout: {
        'icon-image': donutImage,
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'text-field': ['get', 'point_count_abbreviated'],
        'text-font': [FONT_BOLD],
        'text-size': ['step', ['get', 'point_count'], 12, 50, 13, 200, 14],
        'text-allow-overlap': true,
        'text-ignore-placement': true,
        'text-offset': [0, 0.05],
      },
      paint: { 'text-color': INK },
    },
    // … and single summits
    {
      id: L.tourShadow,
      type: 'circle',
      source: S.tours,
      filter: ['!', ['has', 'point_count']],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 6, 12, 8, 15, 10],
        'circle-color': 'rgba(15,23,42,0.32)',
        'circle-blur': 0.9,
        'circle-translate': [0, 1.5],
      },
    },
    {
      id: L.tourPoint,
      type: 'circle',
      source: S.tours,
      filter: ['!', ['has', 'point_count']],
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 4.5, 12, 6.2, 15, 7.8],
        'circle-color': verdictColor,
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 9, 1.6, 13, 2.2],
        'circle-opacity-transition': { duration: 300 },
        'circle-stroke-opacity-transition': { duration: 300 },
      },
    },
    {
      // From the zoom where clusters break up into single points (clusterMaxZoom 9); grey "no verdict" points
      // stay plain.
      id: L.tourGlyph,
      type: 'symbol',
      source: S.tours,
      minzoom: 10,
      filter: ['all', ['!', ['has', 'point_count']], ['!=', ['get', 'cls'], 'unknown']],
      layout: {
        'icon-image': verdictGlyph('s'),
        'icon-size': ['interpolate', ['linear'], ['zoom'], 10, 0.78, 12, 0.95, 15, 1.15],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
      paint: { 'icon-opacity-transition': { duration: 300 } },
    },

    // route start
    {
      id: L.routeStart,
      type: 'circle',
      source: S.routeStart,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 4, 13, 5.5],
        'circle-color': INK,
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 2.5,
      },
    },

    // where you turn around (your own version of the route): a white ring, so it never reads as a verdict
    {
      id: L.routeTurn,
      type: 'circle',
      source: S.routeTurn,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 9, 5, 13, 7],
        'circle-color': '#ffffff',
        'circle-stroke-color': INK,
        'circle-stroke-width': 3,
      },
    },

    // selected summit
    {
      id: L.selHalo,
      type: 'circle',
      source: S.selected,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 17, 14, 23],
        'circle-color': verdictColor,
        'circle-opacity': 0.2,
        'circle-blur': 0.25,
      },
    },
    {
      id: L.selPoint,
      type: 'circle',
      source: S.selected,
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 8, 10.5, 14, 12.5],
        'circle-color': verdictColor,
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 3,
      },
    },
    {
      id: L.selIcon,
      type: 'symbol',
      source: S.selected,
      layout: {
        'icon-image': verdictGlyph('l'),
        'icon-size': ['interpolate', ['linear'], ['zoom'], 8, 0.85, 14, 1],
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
      },
    },

    // labels (top of the stack = placed first)
    {
      id: L.snowLabel,
      type: 'symbol',
      source: S.snow,
      minzoom: 9,
      layout: {
        visibility: vis(overlays.snow),
        'text-field': ['format', ['get', 'label'], {}, ['get', 'fresh'], { 'text-color': SNOW_COLORS.lots }],
        'text-font': [FONT_BOLD],
        'text-size': 11,
        'text-anchor': 'top',
        'text-offset': [0, 0.75],
        'text-padding': 2,
      },
      paint: {
        'text-color': '#0c4a6e',
        'text-halo-color': HALO,
        'text-halo-width': 1.4,
      },
    },
    {
      id: L.tourLabel,
      type: 'symbol',
      source: S.tours,
      minzoom: 11,
      filter: ['!', ['has', 'point_count']],
      layout: {
        'text-field': summitLabel(),
        'text-font': [FONT_BOLD],
        'text-size': ['interpolate', ['linear'], ['zoom'], 11, 11.5, 15, 13.5],
        'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
        'text-radial-offset': 0.85,
        'text-justify': 'auto',
        'text-max-width': 12,
        'text-padding': 3,
        'symbol-sort-key': ['-', 0, ['coalesce', ['get', 'el'], 0]],
      },
      paint: {
        'text-color': INK,
        'text-halo-color': HALO,
        'text-halo-width': 1.6,
        'text-halo-blur': 0.4,
      },
    },
    {
      id: L.routeStartLabel,
      type: 'symbol',
      source: S.routeStart,
      minzoom: 10,
      layout: {
        'text-field': summitLabel(),
        'text-font': [FONT_BOLD],
        'text-size': 12,
        'text-variable-anchor': ['left', 'right', 'bottom', 'top'],
        'text-radial-offset': 0.8,
        'text-justify': 'auto',
        'text-max-width': 12,
      },
      paint: {
        'text-color': INK,
        'text-halo-color': HALO,
        'text-halo-width': 1.6,
        'text-halo-blur': 0.4,
      },
    },
    {
      id: L.routeTurnLabel,
      type: 'symbol',
      source: S.routeTurn,
      minzoom: 10,
      layout: {
        'text-field': summitLabel(),
        'text-font': [FONT_BOLD],
        'text-size': 12,
        'text-variable-anchor': ['left', 'right', 'bottom', 'top'],
        'text-radial-offset': 0.9,
        'text-justify': 'auto',
        'text-max-width': 12,
      },
      paint: {
        'text-color': INK,
        'text-halo-color': HALO,
        'text-halo-width': 1.6,
        'text-halo-blur': 0.4,
      },
    },
    {
      id: L.selLabel,
      type: 'symbol',
      source: S.selected,
      layout: {
        'text-field': summitLabel(),
        'text-font': [FONT_BOLD],
        'text-size': ['interpolate', ['linear'], ['zoom'], 8, 13, 14, 15],
        'text-anchor': 'top',
        'text-offset': [0, 1.45],
        'text-max-width': 14,
        'text-allow-overlap': true,
      },
      paint: {
        'text-color': INK,
        'text-halo-color': '#ffffff',
        'text-halo-width': 2,
        'text-halo-blur': 0.3,
      },
    },
  ];

  return {
    version: 8,
    glyphs: GLYPHS,
    sources,
    layers,
    sky: {
      'sky-color': SKY.sky,
      'horizon-color': SKY.horizon,
      'fog-color': SKY.fog,
      'sky-horizon-blend': 0.6,
      'horizon-fog-blend': 0.7,
      'fog-ground-blend': 0.75,
      'atmosphere-blend': 0,
    },
  };
}
