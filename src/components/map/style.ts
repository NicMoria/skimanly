import type {
  ExpressionSpecification,
  LayerSpecification,
  SourceSpecification,
  StyleSpecification,
} from '@maplibre/maplibre-gl-style-spec';
import type { MapOverlays, SnowMapLayerId } from '@/lib/types';
import {
  HALO,
  INK,
  INK_SOFT,
  MAP_BACKGROUND,
  RISK_COLORS,
  ROUTE_BLUE,
  SKY,
  SNOW_NO_DATA,
  SNOW_OUTLINE,
} from './colors';
import { DONUT_PREFIX } from './images';
import { EMPTY_FC, HIDDEN_RAMP } from './geo';
import { RESTRICTED_MIN_ZOOM, restrictedTileTemplate } from './restricted';
import { snowStationMode, stationClassColor } from './snow-layer';
import { EMPTY_IMAGE_URL, SNOW_GRID_OPACITY, STATION_FILL, STATION_RING } from './snowmap-image';

/** The whole map style, built inline once. Props only ever toggle visibility / paint / data. */

export const FONT_REGULAR = 'Frutiger Neue Regular';
export const FONT_BOLD = 'Frutiger Neue Bold';
const GLYPHS = 'https://vectortiles.geo.admin.ch/fonts/{fontstack}/{range}.pbf';

const SWISSTOPO_ATTR = '<a href="https://www.swisstopo.admin.ch" target="_blank" rel="noopener">© swisstopo</a>';
const TERRAIN_ATTR =
  'Terrain: <a href="https://registry.opendata.aws/terrain-tiles/" target="_blank" rel="noopener">Mapzen / AWS Open Data</a>';
export const SLF_ATTR = '<a href="https://www.slf.ch" target="_blank" rel="noopener">Avalanche and snow data © SLF</a>';
/** The snow map's model layers (MeteoSwiss open data, CC BY 4.0: "Source: MeteoSwiss"). */
export const METEOSWISS_ATTR =
  '<a href="https://www.meteoswiss.admin.ch" target="_blank" rel="noopener">Snow model © MeteoSwiss</a>';
/**
 * Wildlife rest zones (the cantons' data, compiled by FOEN: geo.admin credits "ct. [FOEN]") and reserves (FOEN), and
 * military firing zones (Swiss Armed Forces), credited as geo.admin does.
 */
export const RESTRICTED_ATTR =
  '<a href="https://www.bafu.admin.ch" target="_blank" rel="noopener">Wildlife areas © cantons / FOEN</a>, ' +
  '<a href="https://www.vtg.admin.ch" target="_blank" rel="noopener">firing areas © Swiss Armed Forces</a>';
/** Public transport stops (Federal Office of Transport). */
export const FOT_ATTR = '<a href="https://www.bav.admin.ch" target="_blank" rel="noopener">Stops © FOT</a>';

/**
 * swisstopo's 3857 tile grid (measured): tiles outside roughly [4.0, 44.35, 13.5, 48.75] answer 400,
 * so no requests are made outside this box. Inside it, areas beyond the map's coverage are white.
 */
const SWISSTOPO_BOUNDS: [number, number, number, number] = [4.2, 44.45, 13.3, 48.65];

const wmts = (layer: string, fmt: 'jpeg' | 'png') =>
  `https://wmts.geo.admin.ch/1.0.0/${layer}/default/current/3857/{z}/{x}/{y}.${fmt}`;

/** Lifts running in winter and huts open in winter appear from this zoom; public transport stops from STOPS_MIN_ZOOM. */
export const ACCESS_MIN_ZOOM = 11;
/** Bus and train stops: a dense field of icons in towns before this zoom. */
export const STOPS_MIN_ZOOM = 14;
/** Opacity of the wildlife and firing areas (geo.admin's WMS image: fills at alpha 0.5, firing areas opaque). */
export const RESTRICTED_OPACITY = 0.65;
/**
 * Their opacity while the snow raster is drawn: the raster is 0.7 opaque, so a stronger salmon or pink would show
 * through and shift its classes (about one class deeper inside the areas). Faint, but still there; a tap on the snow
 * card's "Wildlife or firing area here" line gives the rules.
 */
export const RESTRICTED_OPACITY_UNDER_SNOW = 0.25;
/** The wildlife and firing areas' opacity by whether the snow raster is drawn. */
export const restrictedOpacity = (gridShown: boolean) => (gridShown ? RESTRICTED_OPACITY_UNDER_SNOW : RESTRICTED_OPACITY);
/**
 * The danger fill carries the level where it is at least this opaque (to about zoom 11); beyond, it is a faint tint and
 * the tour colours and the bottom panel carry the level. The wildlife and firing areas start only beyond it.
 */
export const DANGER_FILL_CARRIES_LEVEL = 0.15;

// ─────────────── ids ───────────────

/**
 * Layers each overlay switches. The snow map's grid and the station layers have a second condition on top (TourMap):
 * the grid shows once the current layer's image is in, the stations only where their numbers fit the layer
 * (SNOW_STATION_LAYERS, snow-layer.ts snowStationMode).
 */
export const OVERLAY_LAYERS: Record<keyof MapOverlays, string[]> = {
  slope: ['ov-slope'],
  skiRoutes: ['net-casing', 'net-line', 'net-hit'],
  restricted: ['ov-restricted'],
  access: ['ov-lifts', 'ov-huts', 'ov-stops'],
  danger: ['danger-fill', 'danger-line', 'danger-edge'],
  snow: ['snow-grid', 'snow-hit', 'snow-circle', 'snow-sel', 'snow-probe', 'snow-label'],
};

/**
 * Which danger layers show. Without a snow map raster on screen: the fill (fading as you zoom in, DANGER_FILL_OPACITY)
 * and the grey region outlines. With the raster drawn (`grid`), a fill over it would lighten its classes (they would
 * read 1–3 classes lower than the legend), so each region gets an outline in its danger colour instead, drawn just
 * inside its border. It goes by the raster, not the Snow map switch: while the raster is loading or failed to load,
 * the fill stays (it was only ever removed to keep the raster's colours true).
 */
export function dangerLayers(o: { danger: boolean; grid: boolean }): Record<'danger-fill' | 'danger-line' | 'danger-edge', boolean> {
  return { 'danger-fill': o.danger && !o.grid, 'danger-line': o.danger, 'danger-edge': o.danger && o.grid };
}

/**
 * Visibility of every layer that depends on the snow map's state (TourMap applies it whenever an input changes; the
 * style starts from it): the raster only once the current layer's image is in (`gridShown`), the stations where their
 * numbers fit the layer, the spot ring with the switch, and the danger layers by whether the raster is drawn.
 */
export function snowMapVisibility(v: { snow: boolean; stations: boolean; danger: boolean; gridShown: boolean }): Record<string, boolean> {
  const grid = v.snow && v.gridShown;
  const out: Record<string, boolean> = { [L.snowGrid]: grid, [L.snowProbe]: v.snow };
  for (const id of SNOW_STATION_LAYERS) out[id] = v.snow && v.stations;
  return { ...out, ...dangerLayers({ danger: v.danger, grid }) };
}

/**
 * Opacity of the danger fill: the overview strength up to zoom 9, then down to a faint tint by 12.5, where the tour
 * dots and route colours carry the verdict and the bottom panel names the highest level in view (the region outlines
 * stay). A stronger wash would muddy contours, rock and lifts on the winter map.
 */
export const DANGER_FILL_OPACITY: ExpressionSpecification = ['interpolate', ['linear'], ['zoom'], 7, 0.36, 9, 0.3, 12.5, 0.045];

/** The snow stations' layers: hidden on the snow map layers whose numbers they don't match. */
export const SNOW_STATION_LAYERS = ['snow-hit', 'snow-circle', 'snow-sel', 'snow-label'] as const;

export const L = {
  hillshade: 'hillshade',
  dangerFill: 'danger-fill',
  dangerLine: 'danger-line',
  snowGrid: 'snow-grid',
  snowProbe: 'snow-probe',
  snowHit: 'snow-hit',
  snowCircle: 'snow-circle',
  snowSel: 'snow-sel',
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
  dangerEdge: 'danger-edge',
  restricted: 'ov-restricted',
  lifts: 'ov-lifts',
  huts: 'ov-huts',
  stops: 'ov-stops',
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
  snowGrid: 'snow-grid',
  snowProbe: 'snow-probe',
  lines: 'route-lines',
  route: 'route',
  routeStart: 'route-start',
  routeTurn: 'route-turn',
  alts: 'alt-routes',
  tours: 'tours',
  selected: 'selected',
} as const;

/**
 * Summit labels: one per summit (only the tour carrying `lb`, geo.ts toursToGeoJSON), none for the open tour's summit
 * group (`sg`, it has its own larger label).
 */
export function tourLabelFilter(selectedGroup: string | null): ExpressionSpecification {
  const one: ExpressionSpecification = ['all', ['!', ['has', 'point_count']], ['==', ['get', 'lb'], 1]];
  return selectedGroup == null ? one : ['all', one, ['!=', ['get', 'sg'], selectedGroup]];
}

/** Layers a tap can hit, in priority order. */
export const TAP_LAYERS = [L.selPoint, L.tourPoint, L.altHit, L.netHit, L.cluster] as const;

/** Filter of the ring around the snow station whose card is open ('' = none: station codes are never empty). */
export const snowSelFilter = (code: string | null): ExpressionSpecification => ['==', ['get', 'code'], code ?? ''];

/**
 * Where the snow map image sits until the first grid is in (the grid's own bbox replaces it): Switzerland. The image
 * there is a transparent pixel.
 */
export const SNOW_GRID_PLACEHOLDER: [[number, number], [number, number], [number, number], [number, number]] = [
  [5.9, 47.86],
  [10.55, 47.86],
  [10.55, 45.78],
  [5.9, 45.78],
];

/** Route lines appear from this zoom (below it they would be a solid blue mesh). */
export const NET_MIN_ZOOM = 10;

/** Paint of the route network that changes with the map's state (see netPaint). */
export interface NetPaint {
  lineOpacity: ExpressionSpecification;
  casingOpacity: ExpressionSpecification;
  casingWidth: ExpressionSpecification;
}

/** Over the snow map the route network's casing is the strong one from this zoom (below it, as on the plain map). */
export const NET_SNOW_CASING_ZOOM = 11;

/**
 * The route network's line and white-casing paint. With a route open the network steps back (× 0.45), so the open
 * route and its alternatives stand out. Over the snow map, from NET_SNOW_CASING_ZOOM, the casing is wider and nearly
 * opaque and the line a little stronger: the depth layer's deeper classes are blue / violet like the lines, and the
 * casing keeps the lines as readable as on the plain map (line vs casing ≥ the plain map's line vs white, at every
 * snow class). Below that zoom the lines are a dense mesh and a strong casing would whiten much of the view, so the
 * casing is the plain map's.
 */
export function netPaint(o: { open: boolean; snow: boolean }): NetPaint {
  const k = o.open ? 0.45 : 1;
  const z = (a: number, b: number): ExpressionSpecification => ['interpolate', ['linear'], ['zoom'], 10, a * k, 12, b * k];
  const zs = NET_SNOW_CASING_ZOOM;
  return o.snow
    ? {
        lineOpacity: ['interpolate', ['linear'], ['zoom'], 10, 0.55 * k, zs, 0.8 * k, 12, 0.92 * k],
        casingOpacity: ['interpolate', ['linear'], ['zoom'], 10, 0.35 * k, zs - 0.5, 0.5 * k, zs, 0.92 * k, 12, 0.97 * k],
        casingWidth: ['interpolate', ['linear'], ['zoom'], 10, 2.6, zs - 0.5, 3.1, zs, 4.5, 13, 5.5, 16, 7],
      }
    : {
        lineOpacity: z(0.55, 0.9),
        casingOpacity: z(0.35, 0.7),
        casingWidth: ['interpolate', ['linear'], ['zoom'], 10, 2.6, 13, 4, 16, 5.5],
      };
}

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

/** A snow station with a current depth (cls ≥ 0); grey stations (cls −1) have no numbers. */
const snowCurrent: ExpressionSpecification = ['>=', ['get', 'cls'], 0];
/** A current station measured on a slope (snow-layer.ts `slope`): a ring in its class colour, not a filled disc. */
const snowSlopeRing: ExpressionSpecification = ['all', snowCurrent, ['==', ['get', 'slope'], 1]];

// ─────────────── style ───────────────

function raster(layer: string, fmt: 'jpeg' | 'png', maxzoom: number, attribution = SWISSTOPO_ATTR): SourceSpecification {
  return {
    type: 'raster',
    tiles: [wmts(layer, fmt)],
    tileSize: 256,
    maxzoom,
    bounds: SWISSTOPO_BOUNDS,
    attribution,
  };
}

const vis = (on: boolean) => (on ? 'visible' : 'none') as 'visible' | 'none';

/**
 * `snowLayer`: the snow map's layer at build time (stations show only where they fit it; default depth). `snowGrid`:
 * whether its raster image is in (default false: the style starts with a placeholder, so the danger fill shows until
 * TourMap swaps the image in).
 */
export function buildStyle(overlays: MapOverlays, opts: { snowLayer?: SnowMapLayerId; snowGrid?: boolean } = {}): StyleSpecification {
  const snowVis = snowMapVisibility({
    snow: overlays.snow,
    stations: snowStationMode(opts.snowLayer ?? 'depth') !== 'off',
    danger: overlays.danger,
    gridShown: opts.snowGrid ?? false,
  });
  const stationsOn = snowVis[L.snowCircle];
  const sources: Record<string, SourceSpecification> = {
    'src-winter': raster('ch.swisstopo.pixelkarte-farbe-winter', 'jpeg', 18),
    'src-slope': raster('ch.swisstopo.hangneigung-ueber_30', 'png', 17),
    // Wildlife rest zones, wildlife reserves and military firing zones: one WMS image per tile with the three layers
    // (a third of the requests of three WMTS layers; measured as fast; areas only, so no symbol is cut at tile edges)
    'src-restricted': {
      type: 'raster',
      tiles: [restrictedTileTemplate()],
      tileSize: 256,
      minzoom: Math.floor(RESTRICTED_MIN_ZOOM),
      maxzoom: 18,
      bounds: SWISSTOPO_BOUNDS,
      attribution: RESTRICTED_ATTR,
    },
    // Lifts, huts and stops: WMTS (cached for long at the CDN; their icons stay whole across tile edges)
    'src-lifts': raster('ch.swisstopo.bahnen-winter', 'png', 18),
    'src-huts': raster('ch.swisstopo.unterkuenfte-winter', 'png', 18),
    'src-stops': raster('ch.bav.haltestellen-oev', 'png', 18, FOT_ATTR),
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
    // the snow map grid: one image (a PNG data URL drawn from /api/snowmap), swapped with updateImage
    [S.snowGrid]: { type: 'image', url: EMPTY_IMAGE_URL, coordinates: SNOW_GRID_PLACEHOLDER },
    [S.snowProbe]: { type: 'geojson', data: EMPTY_FC },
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

    // areas to keep out of or to cross only on marked routes: wildlife rest zones, wildlife reserves, military firing.
    // Part of the map under our own colours: geo.admin draws them salmon, amber and pink, danger-like colours that,
    // drawn on top, made danger levels and snow classes read as others (a level 5 as 4, new snow as "no numbers"). Under
    // the snow raster and the danger fill those keep their legend's colours; and they start where the danger fill is a
    // faint tint (RESTRICTED_MIN_ZOOM), not where it carries the level.
    {
      id: L.restricted,
      type: 'raster',
      source: 'src-restricted',
      minzoom: RESTRICTED_MIN_ZOOM,
      layout: { visibility: vis(overlays.restricted) },
      paint: { 'raster-opacity': restrictedOpacity(snowVis[L.snowGrid]) },
    },

    // the snow map (depth, new snow, forecast): an estimate on a ~1.45 km grid. Right above the base map and the
    // restricted areas, so the slope overlay, the danger regions, lifts, the routes, the tours and every label stay on
    // top of it.
    {
      id: L.snowGrid,
      type: 'raster',
      source: S.snowGrid,
      layout: { visibility: vis(snowVis[L.snowGrid]) },
      // one opacity at every zoom: the legend shows the classes as they look at it (snowmap-image.ts layerSwatches)
      paint: {
        'raster-opacity': SNOW_GRID_OPACITY,
        'raster-resampling': 'linear',
        'raster-fade-duration': 0,
      },
    },

    // swisstopo slope classes
    {
      id: 'ov-slope',
      type: 'raster',
      source: 'src-slope',
      layout: { visibility: vis(overlays.slope) },
      paint: { 'raster-opacity': 0.55 },
    },

    // SLF danger levels per micro-region: a fill (fading as you zoom in) on the plain map; over the snow map an
    // outline in the danger colour instead (dangerLayers), so the snow classes keep the colours of their legend
    {
      id: L.dangerFill,
      type: 'fill',
      source: S.regions,
      layout: { visibility: vis(snowVis[L.dangerFill]) },
      paint: {
        'fill-color': 'rgba(0,0,0,0)',
        'fill-opacity': DANGER_FILL_OPACITY,
        'fill-antialias': false,
      },
    },
    {
      id: L.dangerLine,
      type: 'line',
      source: S.regions,
      layout: { visibility: vis(snowVis[L.dangerLine]), 'line-join': 'round' },
      paint: {
        'line-color': 'rgba(15,23,42,0.28)',
        'line-width': ['interpolate', ['linear'], ['zoom'], 7, 0.4, 12, 1],
      },
    },
    {
      // each region's danger colour as a band just inside its border (a positive offset insets a polygon's outline),
      // so two neighbours show both their colours; the higher level is drawn last where they touch
      id: L.dangerEdge,
      type: 'line',
      source: S.regions,
      layout: {
        visibility: vis(snowVis[L.dangerEdge]),
        'line-join': 'round',
        // set with the levels (geo.ts dangerLevelExpression)
        'line-sort-key': 0,
      },
      paint: {
        'line-color': 'rgba(0,0,0,0)',
        'line-width': ['interpolate', ['linear'], ['zoom'], 7, 2, 10, 2.5, 13, 3],
        'line-offset': ['interpolate', ['linear'], ['zoom'], 7, 1, 10, 1.25, 13, 1.5],
      },
    },

    // lifts running in winter, huts open in winter, then bus and train stops
    {
      id: L.lifts,
      type: 'raster',
      source: 'src-lifts',
      minzoom: ACCESS_MIN_ZOOM,
      layout: { visibility: vis(overlays.access) },
      paint: { 'raster-opacity': 0.9 },
    },
    {
      id: L.huts,
      type: 'raster',
      source: 'src-huts',
      minzoom: ACCESS_MIN_ZOOM,
      layout: { visibility: vis(overlays.access) },
      paint: { 'raster-opacity': 0.9 },
    },
    {
      id: L.stops,
      type: 'raster',
      source: 'src-stops',
      minzoom: STOPS_MIN_ZOOM,
      layout: { visibility: vis(overlays.access) },
      paint: { 'raster-opacity': 0.85 },
    },

    // SLF snow stations: one disc each, coloured by class (depth, or 24 h new snow on the last-24-h layer)
    {
      // invisible 44 px tap target (queried on tap; opacity 0 is still hit-testable)
      id: L.snowHit,
      type: 'circle',
      source: S.snow,
      layout: { visibility: vis(stationsOn) },
      // viewport scale: still 44 px on screen when the 3D view is pitched
      paint: {
        'circle-radius': 22,
        'circle-color': '#000000',
        'circle-opacity': 0,
        'circle-stroke-width': 0,
        'circle-pitch-scale': 'viewport',
      },
    },
    {
      id: L.snowCircle,
      type: 'circle',
      source: S.snow,
      layout: { visibility: vis(stationsOn), 'circle-sort-key': ['get', 'cls'] },
      paint: {
        'circle-radius': [
          'interpolate',
          ['linear'],
          ['zoom'],
          6,
          ['case', snowCurrent, 4.5, 3],
          9,
          ['case', snowCurrent, 6, 4],
          13,
          ['case', snowCurrent, 8.5, 5.5],
        ],
        // the class colours as the raster shows them (layerSwatches): a disc matches its own legend swatch
        'circle-color': ['case', snowSlopeRing, '#ffffff', stationClassColor(STATION_FILL) as ExpressionSpecification],
        'circle-stroke-color': [
          'case',
          snowSlopeRing,
          stationClassColor(STATION_RING) as ExpressionSpecification,
          snowCurrent,
          SNOW_OUTLINE,
          SNOW_NO_DATA.stroke,
        ],
        'circle-stroke-width': [
          'interpolate',
          ['linear'],
          ['zoom'],
          6,
          ['case', snowSlopeRing, 2, 1],
          12,
          ['case', snowSlopeRing, 3, 1.4],
        ],
      },
    },
    {
      // ring around the station whose card is open
      id: L.snowSel,
      type: 'circle',
      source: S.snow,
      filter: snowSelFilter(null),
      layout: { visibility: vis(stationsOn) },
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, 8.5, 9, 10.5, 13, 13.5],
        'circle-color': 'rgba(0,0,0,0)',
        'circle-stroke-color': INK,
        'circle-stroke-width': 2.5,
      },
    },
    {
      // the spot whose snow map card is open: a ring where the finger landed
      id: L.snowProbe,
      type: 'circle',
      source: S.snowProbe,
      layout: { visibility: vis(snowVis[L.snowProbe]) },
      paint: {
        'circle-radius': 7,
        'circle-color': 'rgba(255,255,255,0.35)',
        'circle-stroke-color': INK,
        'circle-stroke-width': 2.5,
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
        'line-width': netPaint({ open: false, snow: overlays.snow }).casingWidth,
        'line-opacity': netPaint({ open: false, snow: overlays.snow }).casingOpacity,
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
        'line-opacity': netPaint({ open: false, snow: overlays.snow }).lineOpacity,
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

    // snow station labels: "52 +23" (depth, new snow in 24 h) or "+23" (new snow in 24 h, on the last-24-h layer).
    // Above the network lines, below the alternatives, the
    // open route and the tours, so they never hide a route's colours. Colliding labels drop out; the discs stay.
    {
      id: L.snowLabel,
      type: 'symbol',
      source: S.snow,
      filter: snowCurrent,
      layout: {
        visibility: vis(stationsOn),
        'text-field': ['format', ['get', 'label'], {}, ['get', 'fresh'], { 'font-scale': 0.92 }],
        'text-font': [FONT_BOLD],
        'text-size': ['interpolate', ['linear'], ['zoom'], 7, 11, 12, 12.5],
        'text-variable-anchor': ['left', 'right', 'top', 'bottom'],
        'text-radial-offset': ['interpolate', ['linear'], ['zoom'], 7, 0.55, 12, 0.8],
        'text-justify': 'auto',
        'text-padding': 1,
        'symbol-sort-key': ['get', 'sk'],
      },
      paint: {
        'text-color': INK,
        'text-halo-color': HALO,
        'text-halo-width': 1.6,
        'text-halo-blur': 0.3,
      },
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
      id: L.tourLabel,
      type: 'symbol',
      source: S.tours,
      minzoom: 11,
      filter: tourLabelFilter(null),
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
