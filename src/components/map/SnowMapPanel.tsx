'use client';

import { ChevronDown, ExternalLink, RefreshCw, X } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { fmtAge, fmtKm, fmtM } from '@/lib/format';
import type { SnowMapGrid, SnowMapLayerId } from '@/lib/types';
import { fmtNewSnow } from '../ConditionsSections';
import { cx } from '../ui';
import { SNOW_OUTLINE } from './colors';
import { SPOT_AREA_LINE } from './map-tap';
import SnowLayerChips from './SnowLayerChips';
import { NEW_SNOW_STEPS, SNOW_DEPTH_STEPS, snowStationMode, type NearestStation } from './snow-layer';
import { cmSwatch, gridHasMissing, layerSwatches, noValueSwatch } from './snowmap-image';
import {
  SNOW_LAYER_TEXT,
  snowGridStatusText,
  snowGridTimeText,
  snowLayerCaveat,
  snowNoValueText,
  snowPillTime,
  snowSpotLines,
  snowSpotValue,
  type SnowSpot,
} from './snowmap-text';

/** SLF's own snow maps (interpolated depth, new snow, …), for the full picture next to our estimates. */
export const SLF_SNOW_MAP_URL = 'https://www.slf.ch/en/avalanche-bulletin-and-snow-situation/snow-maps/';

/** Where the snow map grid stands: loading, in, or failed. Unknown (prop not passed) reads as "loading". */
export type SnowMapStatus = 'loading' | 'ok' | 'error';

export interface SnowMapPanelProps {
  now: number;
  /** SLF's daily new snow is current (conditions.ts dailySnowCurrent): only then does it count as 24 h new snow. */
  dailyCurrent: boolean;
  /** Id of the open tour (null = none): opening one folds the legend, so it doesn't cover the framed route. */
  tour?: string | null;
  /** The snow map's layer (default depth). It decides the title, ramp, time line and caveat. */
  layer?: SnowMapLayerId;
  /** Switch the layer from the legend (without it the legend has no layer chips). */
  onLayer?: (layer: SnowMapLayerId) => void;
  /** The layer's grid (a grid of another layer is ignored), null while it loads or when it failed. */
  grid?: SnowMapGrid | null;
  gridStatus?: SnowMapStatus;
  onRetryGrid?: () => void;
  /** The tap card for a spot on the snow map (null = none). */
  spot?: SnowSpot | null;
  /** The nearest station's measurement at the spot (snow-layer.ts nearestStation), shown in its card; null = none. */
  spotStation?: NearestStation | null;
  onCloseSpot?: () => void;
  /** Set when a wildlife or firing area lies under the spot: the spot card offers its rules (opens its card). */
  onSpotArea?: () => void;
  /** Another card from a map tap (a wildlife or firing area), shown like the spot card. */
  card?: ReactNode;
  onCloseCard?: () => void;
}

const ranges = (steps: readonly { min: number }[]) =>
  steps.map((s, i) => {
    const next = steps[i + 1];
    if (s.min === 0 && next?.min === 1) return '0 cm';
    return next ? `${s.min}–${next.min - 1} cm` : `${s.min} cm or more`;
  });
const DEPTH_RANGES = ranges(SNOW_DEPTH_STEPS);
const NEW_RANGES = ranges(NEW_SNOW_STEPS);

/**
 * A layer's legend classes from 1 cm (under 1 cm has no colour on the map): label, range (for screen readers) and the
 * colour as the class looks on the map (the raster's colour at its opacity over white, snowmap-image layerSwatches),
 * so a colour on the map matches its own class here, not a lower one.
 */
export function legendClasses(layer: SnowMapLayerId): { label: string; range: string; color: string }[] {
  const sw = layerSwatches(layer);
  if (layer === 'depth') {
    return SNOW_DEPTH_STEPS.slice(1).map((s, i) => ({ label: s.label, range: DEPTH_RANGES[i + 1], color: sw[i + 1] }));
  }
  return NEW_SNOW_STEPS.slice(1).map((s, i) => ({ label: s.label, range: NEW_RANGES[i + 1], color: sw[i + 1] }));
}

function Disc({ color, stroke = SNOW_OUTLINE, size = 10 }: { color: string; stroke?: string; size?: number }) {
  return (
    <span
      aria-hidden
      className="inline-block shrink-0 rounded-full"
      style={{ width: size, height: size, background: color, boxShadow: `0 0 0 1px ${stroke}` }}
    />
  );
}

/**
 * Something in front of the map that handles its own Escape: a modal dialog, an open menu (day picker), or focus in
 * a popup such as the search field and its results. The snow card's Escape then leaves it alone.
 */
export function popupInFront(doc: Pick<Document, 'querySelector' | 'activeElement'>): boolean {
  if (doc.querySelector('[role="dialog"][aria-modal="true"], [role="menu"]')) return true;
  const a = doc.activeElement;
  if (!a || typeof a.closest !== 'function' || a.closest('.skt-snow')) return false;
  if (a.closest('[role="combobox"], [role="listbox"], [role="menu"], [aria-haspopup][aria-expanded="true"]')) return true;
  // a button next to the search field (its close button)
  return !!a.parentElement?.querySelector('[role="combobox"]');
}

/**
 * The legend's fold state. A tour opening folds it (it would cover most of the route framed between the search bar
 * and the sheet); tapping its title opens it again. Closing the tour puts it back as it was before.
 */
export interface LegendFold {
  open: boolean;
  tour: string | null;
  /** `open` before the first tour opened. */
  openBefore: boolean;
}

export function foldForTour(s: LegendFold, tour: string | null): LegendFold {
  if (tour === s.tour) return s;
  if (tour) return { open: false, tour, openBefore: s.tour ? s.openBefore : s.open };
  return { open: s.openBefore, tour: null, openBefore: s.openBefore };
}

/** The legend's media query for a wide screen: there it starts open; on a phone it starts folded (a pill). */
export const LEGEND_OPEN_QUERY = '(min-width: 768px)';

/**
 * Whether the legend starts open: on a wide screen yes, on a phone no (open, it covers about half the map the user just
 * switched the overlay on to see; the pill opens it with one tap). Without a window (server) open.
 */
export function legendStartsOpen(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
  return window.matchMedia(LEGEND_OPEN_QUERY).matches;
}

function TryAgain({ what, onClick }: { what: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`Try again: ${what}`}
      className="inline-flex h-11 items-center gap-1 text-[13px] font-medium text-sky-700"
    >
      <RefreshCw size={13} strokeWidth={2.4} aria-hidden />
      Try again
    </button>
  );
}

function Legend({
  onCloseSpot,
  onCloseCard,
  tour = null,
  layer = 'depth',
  onLayer,
  grid,
  gridStatus,
  onRetryGrid,
  collapsed,
}: SnowMapPanelProps & { collapsed: boolean }) {
  const [fold, setFold] = useState<LegendFold>(() => {
    const open = legendStartsOpen();
    return foldForTour({ open, tour: null, openBefore: open }, tour ?? null);
  });
  // Another tour opened or the tour closed: adjust while rendering (no frame with the old fold).
  const next = foldForTour(fold, tour ?? null);
  if (next !== fold) setFold(next);
  const open = next.open;
  const setOpen = (o: boolean) => setFold({ ...next, open: o });
  const bodyId = useId();
  const showBody = open && !collapsed;
  const text = SNOW_LAYER_TEXT[layer] ?? SNOW_LAYER_TEXT.depth;
  const shown = grid && grid.layer === layer ? grid : null;
  const classes = legendClasses(layer);
  // Past layers: the folded pill names when SLF's window ends ("New snow 24 h · to Sat 17:00").
  const pillTime = snowPillTime(layer, shown);
  const hatched = !!shown && gridHasMissing(shown);
  return (
    <section
      aria-label="Snow map legend"
      // flex column that may shrink: above a low sheet the body scrolls instead of running under it
      className={cx(
        'glass pointer-events-auto flex min-h-0 flex-col',
        showBody ? 'w-full rounded-2xl' : 'self-start rounded-full',
      )}
    >
      <button
        type="button"
        aria-expanded={showBody}
        aria-controls={showBody ? bodyId : undefined}
        onClick={() => {
          // Folded for a card: opening the legend closes the card.
          if (collapsed) {
            onCloseSpot?.();
            onCloseCard?.();
            setOpen(true);
          } else setOpen(!open);
        }}
        className="flex h-11 w-full shrink-0 items-center gap-2 rounded-full pl-3.5 pr-2.5 text-left"
      >
        <span className="whitespace-nowrap text-[14px] font-semibold text-slate-900">
          {showBody ? text.title : text.short}
        </span>
        {/* Past layers always name the end of SLF's window ("to Sat 17:00"), so a day's numbers are never read as the
            last 24 h; the other layers show the ramp. */}
        {!showBody && pillTime ? (
          <span className="whitespace-nowrap text-[12px] font-medium text-slate-600">{pillTime}</span>
        ) : null}
        {!showBody && !pillTime ? (
          <span aria-hidden className="flex gap-[2px]">
            {classes.map((c) => (
              <span key={c.color} className="h-2.5 w-1.5 rounded-[2px]" style={{ background: c.color }} />
            ))}
          </span>
        ) : null}
        <ChevronDown
          size={16}
          strokeWidth={2.4}
          aria-hidden
          className={cx('ml-auto shrink-0 text-slate-500 transition-transform duration-150', showBody && 'rotate-180')}
        />
      </button>
      {showBody ? (
        <div id={bodyId} className="min-h-0 overflow-y-auto overscroll-contain px-3.5 pb-1">
          {onLayer ? <SnowLayerChips value={layer} onChange={onLayer} className="mb-0.5" /> : null}
          <ul className="flex gap-[2px]" aria-label={layer === 'depth' ? 'Snow depth classes' : 'New snow classes'}>
            {classes.map((c) => (
              <li key={c.label} className="min-w-0 flex-1">
                <span aria-hidden className="block h-3 rounded-[4px]" style={{ background: c.color }} />
                <span aria-hidden className="tabular mt-0.5 block text-[11px] font-medium leading-tight text-slate-700">
                  {c.label}
                </span>
                <span className="sr-only">{c.range}</span>
              </li>
            ))}
          </ul>
          <div className="flex min-h-[28px] flex-wrap items-center justify-between gap-x-3">
            <span className="text-[12px] leading-snug text-slate-600">
              {shown ? snowGridTimeText(shown) : snowGridStatusText(gridStatus)}
            </span>
            {!shown && gridStatus === 'error' && onRetryGrid ? <TryAgain what="snow map" onClick={onRetryGrid} /> : null}
          </div>
          {hatched ? (
            <p className="mb-0.5 flex items-center gap-2 text-[12px] leading-snug text-slate-600">
              <span
                aria-hidden
                className="inline-block h-2.5 w-5 shrink-0 rounded-[2px] ring-1 ring-inset ring-slate-900/10"
                style={{ background: noValueSwatch(layer) }}
              />
              {snowNoValueText(layer)}
            </p>
          ) : null}
          <p className="mt-1 text-[12px] leading-snug text-slate-500">{snowLayerCaveat(layer, shown)}</p>
          <a
            href={SLF_SNOW_MAP_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-11 items-center gap-1 text-[13px] font-medium text-sky-700 hover:underline"
          >
            SLF snow map
            <ExternalLink size={13} aria-hidden />
          </a>
        </div>
      ) : null}
    </section>
  );
}

function CloseButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-slate-900/5"
    >
      <X size={18} strokeWidth={2.4} aria-hidden />
    </button>
  );
}

/**
 * The spot card's station row: "Nearest station · 152 cm" (depth) or "Nearest station · +23 cm in 24 h" (last 24 h),
 * then "Weissfluhjoch, 2540 m · 3.1 km away · 25 min ago" (its height: flat-field stations sit well below the summits,
 * so the number is not read as the one at the spot), with " · measured change only" on last 24 h while SLF's daily new
 * snow isn't current. null on the layers without a row (72 h, forecasts).
 */
export function stationRowText(
  near: NearestStation,
  layer: SnowMapLayerId,
  now: number,
  dailyCurrent: boolean,
): [string, string] | null {
  const mode = snowStationMode(layer);
  if (mode === 'off') return null;
  const s = near.station;
  const first =
    mode === 'depth'
      ? `Nearest station · ${Math.round(Math.max(0, near.value))} cm`
      : `Nearest station · ${fmtNewSnow(near.value)} in 24 h`;
  const name = s.label || s.code;
  const where = Number.isFinite(s.elevation) ? `${name}, ${fmtM(s.elevation)}` : name;
  const age = fmtAge(s.time, new Date(now));
  // a tap right on the station: never "0 km away"
  const dist = near.km < 0.05 ? 'under 0.1 km away' : `${fmtKm(near.km)} away`;
  const parts = [where, dist, age, mode === 'new24' && !dailyCurrent ? 'measured change only' : ''];
  return [first, parts.filter(Boolean).join(' · ')];
}

/**
 * Card of a spot on the snow map (a tap where no tour, route or line was hit): "≈ 35 cm", what it is and, for SLF's
 * past layers, the height of the spot and SLF's own numbers for the region; for model layers their resolution. On the
 * depth and last-24-h layers, the nearest station's measurement under a hairline. An estimate: the card says so, and
 * it never feeds a verdict.
 */
export function SnowSpotCard({
  spot,
  onClose,
  onArea,
  station,
  now,
  dailyCurrent = false,
}: {
  spot: SnowSpot;
  onClose: () => void;
  onArea?: () => void;
  /** The nearest station's measurement (null / absent: no row). */
  station?: NearestStation | null;
  now?: number;
  dailyCurrent?: boolean;
}) {
  const lines = snowSpotLines(spot);
  // the class colour as it looks on the map (and in the legend)
  const color = spot.state === 'ok' && spot.cm != null ? cmSwatch(spot.layer, spot.cm) : null;
  const row = station ? stationRowText(station, spot.layer, now ?? Date.now(), dailyCurrent) : null;
  const after = !!row || !!onArea;
  return (
    <section
      aria-label="Snow at this spot"
      className="glass pointer-events-auto mt-2 min-h-0 overflow-y-auto overscroll-contain rounded-2xl"
    >
      <div className="flex items-start gap-1 pl-3.5">
        <div className="min-w-0 flex-1 pt-2.5">
          <h3 className="tabular flex items-center gap-1.5 text-[17px] font-semibold leading-tight text-slate-900">
            {color ? <Disc color={color} size={11} /> : null}
            {snowSpotValue(spot)}
          </h3>
          <p className="mt-0.5 text-[13px] leading-snug text-slate-500">{lines[0]}</p>
        </div>
        <CloseButton label="Close" onClick={onClose} />
      </div>
      {lines.length > 1 ? (
        <div className={after ? 'px-3.5 pb-2' : 'px-3.5 pb-3'}>
          {lines.slice(1).map((l) => (
            <p key={l} className="mt-1 text-[12px] leading-snug text-slate-600">
              {l}
            </p>
          ))}
        </div>
      ) : (
        <div className={after ? 'pb-1' : 'pb-2'} />
      )}
      {row ? (
        // a measurement next to the estimate: the nearest current flat-field station
        <div className="border-t border-slate-900/10 px-3.5 pb-2.5 pt-2">
          <p className="tabular text-[13px] font-semibold leading-snug text-slate-900">{row[0]}</p>
          <p className="mt-0.5 text-[12px] leading-snug text-slate-500">{row[1]}</p>
        </div>
      ) : null}
      {onArea ? (
        // a wildlife or firing area under the spot: its card is a tap away (the snow map takes the tap otherwise)
        <button
          type="button"
          onClick={onArea}
          className="flex min-h-11 w-full items-center gap-1.5 border-t border-slate-900/10 px-3.5 text-left text-[13px] font-semibold text-red-700 hover:bg-slate-900/5"
        >
          <span aria-hidden className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm bg-[#fb3317]/60" />
          {SPOT_AREA_LINE}
        </button>
      ) : null}
    </section>
  );
}

/**
 * The snow map's floating UI, top left under the search bar: the legend (collapsible, with the layer chips; folded on
 * a phone at first) and, after a tap on a spot, its card. While a card is open the legend folds to its title, so both
 * fit above a half-open sheet; it also folds when a tour opens (tap its title to open it), so the route stays in view.
 */
export default function SnowMapPanel(props: SnowMapPanelProps) {
  const { spot, card } = props;
  return (
    <div className="skt-snow flex flex-col">
      <Legend {...props} collapsed={!!spot || !!card} />
      {card ? (
        card
      ) : spot ? (
        <SnowSpotCard
          spot={spot}
          onClose={props.onCloseSpot ?? (() => undefined)}
          onArea={props.onSpotArea}
          station={props.spotStation}
          now={props.now}
          dailyCurrent={props.dailyCurrent}
        />
      ) : null}
    </div>
  );
}
