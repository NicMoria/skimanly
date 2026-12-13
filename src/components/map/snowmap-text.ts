import { ZURICH } from '@/lib/format';
import type { SnowMapGrid, SnowMapLayerId, SnowMapRegionValues, SnowMapSource } from '@/lib/types';
import { isForecastLayer, isPastLayer } from './snowmap-image';
import { roundHeight } from './snowmap-probe';

/** Words of the snow map (legend, chips, tap card). Short, plain English; all times in Europe/Zurich. Pure. */

export interface SnowLayerText {
  /** Layer chip (Map sheet and legend). */
  chip: string;
  /** Legend title. */
  title: string;
  /** Folded legend pill. */
  short: string;
  /** What a value is, in the tap card. */
  what: string;
}

/**
 * The past layers show SLF's 17:00–17:00 days, which end up to ~15 h before now (from 17:00 to 08:00 the last full
 * day ended at 17:00): their title, pill and card say "24 h" / "72 h" and name the window ("… to Sat 17:00"), never
 * "last 24 h", so a night's snow is not thought to be in them.
 */
export const SNOW_LAYER_TEXT: Record<SnowMapLayerId, SnowLayerText> = {
  depth: { chip: 'Depth', title: 'Snow depth (cm)', short: 'Snow depth', what: 'Snow depth' },
  past24: { chip: 'Last 24 h', title: 'New snow, 24 h (cm)', short: 'New snow 24 h', what: 'New snow, 24 h' },
  past72: { chip: 'Last 72 h', title: 'New snow, 72 h (cm)', short: 'New snow 72 h', what: 'New snow, 72 h' },
  next24: { chip: 'Next 24 h', title: 'New snow, next 24 h (cm)', short: 'Forecast 24 h', what: 'Forecast, next 24 h' },
  next48: { chip: 'Next 48 h', title: 'New snow, next 48 h (cm)', short: 'Forecast 48 h', what: 'Forecast, next 48 h' },
};

const DAY_TIME = new Intl.DateTimeFormat('en-GB', {
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: ZURICH,
});

/** "Sat 11:00" in Europe/Zurich ('' for a missing or unreadable time). */
export function fmtDayTime(iso: string | null | undefined): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  return DAY_TIME.format(new Date(t)).replace(',', '');
}

function span(from: string, to: string): string {
  const a = fmtDayTime(from);
  const b = fmtDayTime(to);
  return a && b ? `${a} – ${b}` : b || a;
}

/** The depth layer's source: the model corrected by SLF's stations. */
const DEPTH_BLENDED: SnowMapSource = 'slf-imis+meteoswiss-kenda-ch1';
/** The legend's time line for a depth grid without the stations' correction (stations 0). */
export const DEPTH_MODEL_ONLY = 'Model only — not corrected by stations';

/** A source we don't know falls back to the model's (depth: the model alone, the cautious reading). */
function sourceOf(grid: Pick<SnowMapGrid, 'layer' | 'source'>): SnowMapSource {
  const known: SnowMapSource[] = [DEPTH_BLENDED, 'meteoswiss-kenda-ch1', 'meteoswiss-icon-ch2', 'slf-bulletin'];
  if (known.includes(grid.source)) return grid.source;
  return isPastLayer(grid.layer) ? 'slf-bulletin' : grid.layer === 'depth' ? 'meteoswiss-kenda-ch1' : 'meteoswiss-icon-ch2';
}

/**
 * A depth grid that is the model alone: no station correction (stations 0 — the server's stations didn't load in time,
 * or none had a reading under 6 h old), or a response from before them.
 */
function depthModelOnly(grid: Pick<SnowMapGrid, 'layer' | 'source'>): boolean {
  return grid.layer === 'depth' && sourceOf(grid) !== DEPTH_BLENDED;
}

/**
 * The legend's source and time line: "SLF stations + MeteoSwiss model · Sat 11:00" (depth; "Model only — not
 * corrected by stations · …" without the correction, "Model, MeteoSwiss · …" from an older server), "SLF, per region ·
 * Thu 17:00 – Sat 17:00 · partly forecast", "Forecast, MeteoSwiss ICON · Sat 16:00 – Sun 16:00". The model-only wording
 * is true whatever the reason (the stations didn't load on the server, or their readings were over 6 h old while the
 * spot card's station row still shows them, up to 36 h): it never says the stations didn't load next to a station
 * reading that did.
 */
export function snowGridTimeText(
  grid: Pick<SnowMapGrid, 'layer' | 'source' | 'from' | 'to' | 'partForecast' | 'stations'>,
): string {
  const parts: string[] = [];
  switch (sourceOf(grid)) {
    case 'slf-imis+meteoswiss-kenda-ch1':
      parts.push('SLF stations + MeteoSwiss model', fmtDayTime(grid.to || grid.from));
      break;
    case 'meteoswiss-kenda-ch1':
      parts.push(grid.stations === 0 ? DEPTH_MODEL_ONLY : 'Model, MeteoSwiss', fmtDayTime(grid.to || grid.from));
      break;
    case 'slf-bulletin':
      parts.push('SLF, per region', span(grid.from, grid.to));
      if (grid.partForecast) parts.push('partly forecast');
      break;
    default:
      parts.push('Forecast, MeteoSwiss ICON', span(grid.from, grid.to));
  }
  return parts.filter(Boolean).join(' · ');
}

/**
 * The folded legend's time for a past layer: "to Sat 17:00" (when SLF's window ends), so "New snow 24 h" is never read
 * as the 24 h up to now. null for the other layers or without a grid of the layer.
 */
export function snowPillTime(
  layer: SnowMapLayerId,
  grid: Pick<SnowMapGrid, 'layer' | 'to'> | null | undefined,
): string | null {
  if (!isPastLayer(layer) || !grid || grid.layer !== layer) return null;
  const t = fmtDayTime(grid.to);
  return t ? `to ${t}` : null;
}

/** "SLF, Fri 17:00 – Sat 17:00 · partly forecast": the window of a past layer, for the tap card. '' without times. */
export function pastWindowText(from: string | null | undefined, to: string | null | undefined, partForecast?: boolean): string {
  const w = span(from ?? '', to ?? '');
  if (!w) return '';
  return `SLF, ${w}${partForecast ? ' · partly forecast' : ''}`;
}

/** The legend's line while there is no grid to show: loading, or failed. */
export function snowGridStatusText(status: 'loading' | 'ok' | 'error' | undefined): string {
  return status === 'error' ? 'Snow map didn’t load.' : 'Loading snow map…';
}

/** The legend's pointer to the measurements (the spot card's station row, depth and last 24 h). */
export const TAP_FOR_MEASUREMENT = 'Tap the map for the nearest measurement.';

/**
 * The legend's caveat for a layer (one line). Depth: SLF's stations correct the model near them (in distance and
 * height), but the estimate can still be well off even at a station's own cell (12 Dec 2026: ~22 of ~126 stations
 * off by more than 30 cm, thin sites overstated most, e.g. 7 cm measured and ~66 cm mapped), so it never suggests a
 * spot next to a station is trustworthy, and points to the measurements: a tap shows the nearest station's (depth and
 * last 24 h). With `grid` a depth grid that is the model alone (no station correction, or an older server), it says
 * the model can differ a lot from the stations. "No colour" is only ever "under 1 cm": cells without a value are solid
 * grey (snowNoValueText).
 */
export function snowLayerCaveat(layer: SnowMapLayerId, grid?: Pick<SnowMapGrid, 'layer' | 'source'> | null): string {
  const base = 'Estimates. Snow varies a lot over short distances.';
  if (layer === 'depth') {
    const modelOnly = grid?.layer === 'depth' && depthModelOnly(grid);
    return modelOnly
      ? `${base} Model only: it can differ a lot from the stations. ${TAP_FOR_MEASUREMENT} No colour: under 1 cm.`
      : `Estimates: can be well off, even next to a station. ${TAP_FOR_MEASUREMENT} No colour: under 1 cm.`;
  }
  if (layer === 'past24') return `${base} ${TAP_FOR_MEASUREMENT} No colour: under 1 cm.`;
  if (isForecastLayer(layer)) return `${base} 1 mm of water ≈ 1 cm of snow. No colour: under 1 cm.`;
  return `${base} No colour: under 1 cm.`;
}

/** The legend's row for grey pixels (inside Switzerland, no value). */
export function snowNoValueText(layer: SnowMapLayerId): string {
  return isPastLayer(layer) ? 'Grey: no SLF numbers for these days' : 'Grey: no model value';
}

// ─────────────── tap card ───────────────

/** What the tap card shows for a spot on the snow map (the nearest station's row goes under it: SnowMapPanel). */
export interface SnowSpot {
  layer: SnowMapLayerId;
  /** 'loading': the layer's grid isn't in yet; 'none': no data at this spot. */
  state: 'ok' | 'loading' | 'none';
  /** Centimetres at the spot (state 'ok'). */
  cm?: number | null;
  source?: SnowMapSource;
  /** Depth: SnowMapGrid.stations (0 = no station correction), when known. */
  stations?: number;
  partForecast?: boolean;
  /** Past layers: the pixel's terrain height (m), when known. */
  elevation?: number | null;
  /** Past layers: SLF's numbers for the pixel's warning region, when known. */
  region?: SnowMapRegionValues | null;
  /** Inside Switzerland, but the layer has no value here (grey on the map). */
  missing?: boolean;
  /** The value is at the grid's cap: it is this much or more. */
  capped?: boolean;
  /** Past layers: SLF's window (ISO), named on the card. */
  from?: string;
  to?: string;
}

/**
 * The card's big number: "≈ 35 cm", "253 cm or more" (at the cap), "Under 1 cm", or why there is none. Rounded the way
 * the image and the classes round it (gridRgba, stepClass), so a blended 0.5–0.99 cm, drawn in the first class's
 * colour, reads "≈ 1 cm" next to that swatch, never "Under 1 cm".
 */
export function snowSpotValue(spot: Pick<SnowSpot, 'state' | 'cm' | 'capped'>): string {
  if (spot.state === 'loading') return 'Loading…';
  if (spot.state === 'none' || spot.cm == null || !Number.isFinite(spot.cm)) return 'No data here';
  const cm = Math.round(spot.cm);
  if (spot.capped) return `${cm} cm or more`;
  if (cm < 1) return 'Under 1 cm';
  return `≈ ${cm} cm`;
}

/** "SLF for Davos: 29 cm at 1500 m, 41 cm at 2500 m" (null without numbers). */
export function regionValuesText(region: SnowMapRegionValues | null | undefined): string | null {
  const at = (region?.at ?? []).filter(
    (p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]),
  );
  if (!at.length) return null;
  const vals = at.map(([z, cm]) => `${Math.round(cm)} cm at ${Math.round(z)} m`).join(', ');
  return `SLF for ${region?.name?.trim() || 'this region'}: ${vals}`;
}

/**
 * The card's lines under the number: what it is (with "here, ~2400 m" for past layers); for past layers SLF's window
 * ("SLF, Fri 17:00 – Sat 17:00 · partly forecast"), SLF's numbers for the region and how the spot's value was made;
 * for model layers what the value is made from and how far to trust it (depth: from `source` / `stations`; without
 * them, the model-alone wording). The caveat sits on the card itself: the legend folds while a card is open.
 */
export function snowSpotLines(spot: SnowSpot): string[] {
  const t = SNOW_LAYER_TEXT[spot.layer];
  const past = isPastLayer(spot.layer);
  const elev = past && spot.state === 'ok' && spot.elevation != null && Number.isFinite(spot.elevation)
    ? `here, ~${roundHeight(spot.elevation)} m`
    : '';
  const lines = [elev ? `${t.what} · ${elev}` : t.what];
  if (spot.state === 'loading') return lines;
  const none = spot.state === 'none' || spot.cm == null || !Number.isFinite(spot.cm);
  if (past) {
    const w = pastWindowText(spot.from, spot.to, spot.partForecast);
    if (w) lines.push(w);
    if (none) {
      lines.push('SLF gives no new-snow numbers here for these days.');
      return lines;
    }
    const r = regionValuesText(spot.region);
    if (r) lines.push(r);
    lines.push('Estimate from SLF’s numbers for the region, spread by height.');
  } else if (none) {
    lines.push('No model value here.');
  } else if (spot.layer === 'depth') {
    if (spot.source === DEPTH_BLENDED) {
      lines.push('Estimate from SLF stations and the MeteoSwiss model (~1.5 km). It can differ a lot from what a station measures.');
    } else if (spot.stations === 0) {
      lines.push('Model only (MeteoSwiss, ~1.5 km), not corrected by stations. It can differ a lot from them.');
    } else {
      lines.push('Model estimate (MeteoSwiss, ~1.5 km): it can differ a lot from the stations.');
    }
  } else {
    lines.push('Model forecast (MeteoSwiss, ~2 km). 1 mm of water ≈ 1 cm of snow.');
  }
  return lines;
}
