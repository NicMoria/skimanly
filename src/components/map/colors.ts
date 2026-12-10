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

/** Snow-station colours: depth only → icy blue; fresh snow in the last 24 h → deeper blue/violet. */
export const SNOW_COLORS = {
  none: '#94a3b8',
  base: '#38bdf8',
  fresh: '#3b82f6',
  lots: '#7c3aed',
};

/** Clear alpine winter sky for the 3D view. */
export const SKY = {
  sky: '#5f9ad8',
  horizon: '#dbe8f6',
  fog: '#eef3f9',
};

/** Pure white: swisstopo small-scale tiles are white outside their coverage, so edges blend in. */
export const MAP_BACKGROUND = '#ffffff';
