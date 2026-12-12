import type { DangerLevel, RiskClass } from '@/lib/types';

/**
 * Colour tokens for the map. Kept local (instead of importing '@/lib/risk') so the map
 * has no build-order dependency; values match ARCHITECTURE.md.
 */

/** Today's verdict per tour. */
export const RISK_COLORS: Record<RiskClass, string> = {
  green: '#16a34a',
  orange: '#f59e0b',
  red: '#e11d48',
  unknown: '#94a3b8',
};

/** EAWS danger-level colours (1 = low … 5 = very high). */
export const DANGER_COLORS: Record<DangerLevel, string> = {
  1: '#ccff66',
  2: '#ffff00',
  3: '#ff9900',
  4: '#ff0000',
  5: '#9102ff',
};

/** Neutral UI tokens used on top of the map. */
export const INK = '#0f172a'; // labels, start marker
export const INK_SOFT = '#475569'; // secondary label text (elevation)
export const HALO = 'rgba(255,255,255,0.92)';
export const SHADOW = 'rgba(15,23,42,0.28)';
export const USER_BLUE = '#2563eb';
/** Route network lines: the blue of swisstopo's ski-route map, so the lines look like the official ones. */
export const ROUTE_BLUE = '#1d4ed8';

/**
 * Snow-depth classes of the station layer (snow-layer.ts SNOW_DEPTH_STEPS: 0, 1–24, 25–49, 50–99, 100–149,
 * 150–199, 200+ cm): one sequential ramp, light blue → deep blue → violet (OKLCH L 0.77 → 0.33, each step ≥ 0.06
 * darker, hue spread < 40°, the lightest still 2:1 on white). Never the verdict colours. The raster and the legend
 * draw them at SNOW_GRID_OPACITY over white, and the station discs, rings and card use that same look
 * (snowmap-image.ts layerSwatches / STATION_FILL); a station at 0 cm is white ([0] is unused there).
 */
export const SNOW_DEPTH_COLORS = ['#80bce9', '#65a3dd', '#4f89d1', '#406fc2', '#3754b0', '#32399b', '#2d1d83'] as const;
/**
 * New-snow classes of the snow map's new-snow layers (snow-layer.ts NEW_SNOW_STEPS 1–4, 5–9, 10–19, 20–29, 30–49,
 * 50–79, 80+ cm; under 1 cm has no colour): one sequential teal ramp (OKLCH L 0.93 → 0.38, each step ≥ 0.07 darker,
 * hue 182° → 210°). Kept apart from the depth blues/violets, the danger and slope colours and the verdict colours.
 */
export const NEW_SNOW_COLORS = ['#c4f3ea', '#93e3d7', '#5ec9bf', '#31ada8', '#148b8d', '#076b71', '#024b55'] as const;
/** A station disc with under 1 cm of new snow in the new-snow view: white, with the usual outline (its ring: grey). */
export const NEW_SNOW_ZERO = { fill: '#ffffff', ring: '#94a3b8' };
/** A station without a current depth (none measured, or older than STATION_MAX_AGE_H): a small neutral grey disc. */
export const SNOW_NO_DATA = { fill: '#d4d4d4', stroke: '#737373' };
/** Outline of the depth discs: a thin dark ring keeps the pale classes visible on the white winter map. */
export const SNOW_OUTLINE = 'rgba(15,23,42,0.55)';

/** Clear alpine winter sky for the 3D view. */
export const SKY = {
  sky: '#5f9ad8',
  horizon: '#dbe8f6',
  fog: '#eef3f9',
};

/** Pure white: swisstopo small-scale tiles are white outside their coverage, so edges blend in. */
export const MAP_BACKGROUND = '#ffffff';
