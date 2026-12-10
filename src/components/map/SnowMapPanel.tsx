'use client';

import { ChevronDown, ExternalLink, RefreshCw, X } from 'lucide-react';
import { useId, useState } from 'react';
import { fmtAge, fmtCm, fmtM } from '@/lib/format';
import type { SnowStation } from '@/lib/types';
import { fmtNewSnow } from '../ConditionsSections';
import { cx } from '../ui';
import { SNOW_DEPTH_COLORS, SNOW_NO_DATA, SNOW_OUTLINE } from './colors';
import { SNOW_DEPTH_STEPS, newestMeasurement, snowStationView } from './snow-layer';

/** SLF's own snow maps (interpolated depth, new snow, …): the full picture the station layer can't give. */
export const SLF_SNOW_MAP_URL = 'https://www.slf.ch/en/avalanche-bulletin-and-snow-situation/snow-maps/';

/** Where the snow data stands: loading, in, or failed. Unknown (prop not passed) reads as "no data right now". */
export type SnowMapStatus = 'loading' | 'ok' | 'error';

export interface SnowMapPanelProps {
  stations: readonly SnowStation[];
  now: number;
  /** SLF's daily new snow is current (conditions.ts dailySnowCurrent): only then does it count as 24 h new snow. */
  dailyCurrent: boolean;
  /**
   * Last date of SLF's daily new snow (SnowReport.dailyDates), null/absent when it didn't load. Not current: "+N" is
   * the measured change only, and the legend says why (didn't load / out of date).
   */
  dailyLastDate?: string | null;
  fetchedAt?: string | null;
  status?: SnowMapStatus;
  onRetry?: () => void;
  /** The station whose card is open. */
  selected: SnowStation | null;
  onCloseStation: () => void;
  /** Id of the open tour (null = none): opening one folds the legend, so it doesn't cover the framed route. */
  tour?: string | null;
}

const DEPTH_RANGES = SNOW_DEPTH_STEPS.map((s, i) => {
  const next = SNOW_DEPTH_STEPS[i + 1];
  if (s.min === 0 && next?.min === 1) return '0 cm';
  return next ? `${s.min}–${next.min - 1} cm` : `${s.min} cm or more`;
});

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

/** Why "+N" is the measured change only, or null while SLF's daily new snow is current (or there are no stations). */
export function dailyNotice(
  stations: readonly SnowStation[],
  dailyCurrent: boolean,
  dailyLastDate?: string | null,
): string | null {
  if (dailyCurrent || !stations.length) return null;
  return dailyLastDate
    ? 'SLF’s new-snow data is out of date: +N is the measured change only.'
    : 'SLF’s new-snow data didn’t load: +N is the measured change only.';
}

/** "Mon 8 Dec" of a YYYY-MM-DD date. */
function fmtDate(date: string): string {
  const dt = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(dt.getTime())) return date;
  const opts = { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' } as const;
  return dt.toLocaleDateString('en-GB', opts).replace(',', '');
}

/**
 * SLF's last daily new snow at the station, with its date, while that data is out of date: the tour page's station
 * flags still count it, the map's "+N" doesn't, and the card says so. null when current or unknown.
 */
export function oldDailyText(s: SnowStation, dailyCurrent: boolean, dailyLastDate?: string | null): string | null {
  if (dailyCurrent || !dailyLastDate || !Array.isArray(s.hn) || !s.hn.length) return null;
  const v = s.hn[s.hn.length - 1];
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  return `SLF model, 24 h to 07:00 ${fmtDate(dailyLastDate)}: ${fmtNewSnow(v)}`;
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

/** "SLF stations, 25 min ago", or why there's nothing to show. */
export function snowSourceText(
  stations: readonly SnowStation[],
  now: number,
  fetchedAt?: string | null,
  status?: SnowMapStatus,
): string {
  if (!stations.length) {
    if (status === 'loading') return 'Loading SLF stations…';
    if (status === 'error') return 'Snow data didn’t load.';
    return 'No SLF station data right now.';
  }
  const newest = newestMeasurement(stations);
  if (newest) return `SLF stations, ${fmtAge(newest, new Date(now))}`;
  return fetchedAt ? `SLF stations, updated ${fmtAge(fetchedAt, new Date(now))}` : 'SLF stations';
}

function Legend({
  stations,
  now,
  dailyCurrent,
  dailyLastDate,
  fetchedAt,
  status,
  onRetry,
  onCloseStation,
  tour = null,
  collapsed,
}: SnowMapPanelProps & { collapsed: boolean }) {
  const [fold, setFold] = useState<LegendFold>(() =>
    foldForTour({ open: true, tour: null, openBefore: true }, tour ?? null),
  );
  // Another tour opened or the tour closed: adjust while rendering (no frame with the old fold).
  const next = foldForTour(fold, tour ?? null);
  if (next !== fold) setFold(next);
  const open = next.open;
  const setOpen = (o: boolean) => setFold({ ...next, open: o });
  const bodyId = useId();
  const showBody = open && !collapsed;
  const source = snowSourceText(stations, now, fetchedAt, status);
  const notice = dailyNotice(stations, dailyCurrent, dailyLastDate);
  return (
    <section
      aria-label="Snow depth legend"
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
          // Folded for a station card: opening the legend closes the card.
          if (collapsed) {
            onCloseStation();
            setOpen(true);
          } else setOpen(!open);
        }}
        className="flex h-11 w-full shrink-0 items-center gap-2 rounded-full pl-3.5 pr-2.5 text-left"
      >
        <span className="text-[14px] font-semibold text-slate-900">{showBody ? 'Snow depth (cm)' : 'Snow depth'}</span>
        {!showBody ? (
          <span aria-hidden className="flex gap-[2px]">
            {SNOW_DEPTH_COLORS.map((c) => (
              <span key={c} className="h-2.5 w-1.5 rounded-[2px]" style={{ background: c }} />
            ))}
          </span>
        ) : null}
        {/* Folded (e.g. a tour is open): still say when "+N" is only the measured change. */}
        {!showBody && notice ? (
          <span className="whitespace-nowrap text-[12px] font-medium text-amber-700">
            <span aria-hidden>+N measured only</span>
            <span className="sr-only">{notice}</span>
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
          <ul className="flex gap-[2px]" aria-label="Snow depth classes">
            {SNOW_DEPTH_STEPS.map((s, i) => (
              <li key={s.label} className="min-w-0 flex-1">
                <span aria-hidden className="block h-3 rounded-[4px]" style={{ background: SNOW_DEPTH_COLORS[i] }} />
                <span aria-hidden className="tabular mt-0.5 block text-[11px] font-medium leading-tight text-slate-700">
                  {s.label}
                </span>
                <span className="sr-only">{DEPTH_RANGES[i]}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 flex items-center gap-2 text-[12px] leading-snug text-slate-600">
            <Disc color={SNOW_NO_DATA.fill} stroke={SNOW_NO_DATA.stroke} size={9} />
            No current measurement
          </p>
          <p className="mt-1 flex items-center gap-2 text-[12px] leading-snug text-slate-600">
            <Ring color={SNOW_DEPTH_COLORS[3]} size={9} />
            Ring: on a slope, less representative
          </p>
          <p className="mt-1 text-[12px] leading-snug text-slate-600">
            <span className="tabular font-bold text-slate-900">52 +23</span>: depth, new snow in 24 h
          </p>
          {notice ? <p className="mt-1 text-[12px] leading-snug text-slate-600">{notice}</p> : null}
          <p className="mt-1 text-[12px] leading-snug text-slate-500">
            Measured points only. Snow between stations can differ a lot.
          </p>
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <span className="text-[12px] text-slate-500">{source}</span>
            {status === 'error' && !stations.length && onRetry ? (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex h-11 items-center gap-1 text-[13px] font-medium text-sky-700"
              >
                <RefreshCw size={13} strokeWidth={2.4} aria-hidden />
                Try again
              </button>
            ) : null}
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
        </div>
      ) : null}
    </section>
  );
}

/** A slope station's mark: a ring in its class colour (the map draws it the same way). */
function Ring({ color, size = 10 }: { color: string; size?: number }) {
  return (
    <span
      aria-hidden
      className="inline-block shrink-0 rounded-full bg-white"
      style={{ width: size, height: size, boxShadow: `inset 0 0 0 2px ${color}` }}
    />
  );
}

function Stat({ label, value, sub, swatch }: { label: string; value: string; sub?: string; swatch?: string | null }) {
  return (
    <div className="min-w-0">
      <div className="text-[12px] text-slate-500">{label}</div>
      <div className="tabular flex items-center gap-1.5 text-[17px] font-semibold text-slate-900">
        {swatch ? <Disc color={swatch} size={11} /> : null}
        {value}
      </div>
      {sub ? <div className="text-[11px] leading-snug text-slate-500">{sub}</div> : null}
    </div>
  );
}

/** Card of one station: name, elevation, depth, 24 h new snow and when SLF measured it. Old measurements show no values. */
export function StationCard({
  station,
  now,
  dailyCurrent,
  dailyLastDate,
  onClose,
}: {
  station: SnowStation;
  now: number;
  dailyCurrent: boolean;
  dailyLastDate?: string | null;
  onClose: () => void;
}) {
  const v = snowStationView(station, now, dailyCurrent);
  const name = station.label || station.code;
  const age = station.time ? fmtAge(station.time, new Date(now)) : '';
  const slope = station.type === 'SNOW_SLOPE';
  const oldDaily = v.current ? oldDailyText(station, dailyCurrent, dailyLastDate) : null;
  return (
    <section
      aria-label={`Snow station ${name}`}
      className="glass pointer-events-auto mt-2 min-h-0 overflow-y-auto overscroll-contain rounded-2xl"
    >
      <div className="flex items-start gap-1 pl-3.5">
        <div className="min-w-0 flex-1 pt-2.5">
          <h3 className="truncate text-[15px] font-semibold leading-tight text-slate-900">{name}</h3>
          <p className="mt-0.5 text-[13px] leading-snug text-slate-500">
            <span className="tabular">{fmtM(station.elevation)}</span>
            {slope ? ' · Measured on a slope, less representative' : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close station"
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-slate-900/5"
        >
          <X size={18} strokeWidth={2.4} aria-hidden />
        </button>
      </div>
      <div className="px-3.5 pb-3">
        {v.current ? (
          <div className="mt-1 grid grid-cols-2 gap-3">
            <Stat
              label="Snow depth"
              value={fmtCm(v.hs)}
              swatch={v.cls >= 0 ? SNOW_DEPTH_COLORS[v.cls] : null}
            />
            <Stat
              label="New snow, 24 h"
              value={fmtNewSnow(v.n24)}
              sub={dailyCurrent ? undefined : 'Measured change only'}
            />
          </div>
        ) : (
          <p className="mt-1 text-[14px] leading-snug text-slate-700">
            {age ? `Last measured ${age}: too old to show.` : 'Measurement time unknown, so no values are shown.'}
          </p>
        )}
        {oldDaily ? <p className="mt-1.5 text-[12px] leading-snug text-slate-600">{oldDaily}</p> : null}
        <p className="mt-1.5 text-[12px] text-slate-500">{age ? `SLF, ${age}` : 'SLF'}</p>
      </div>
    </section>
  );
}

/**
 * The snow-depth map's floating UI, top left under the search bar: the legend (collapsible) and, after a tap on a
 * station, its card. While a card is open the legend folds to its title, so both fit above a half-open sheet; it also
 * folds when a tour opens (tap its title to open it), so the route stays in view.
 */
export default function SnowMapPanel(props: SnowMapPanelProps) {
  const { selected } = props;
  return (
    <div className="skt-snow flex flex-col">
      <Legend {...props} collapsed={!!selected} />
      {selected ? (
        <StationCard
          station={selected}
          now={props.now}
          dailyCurrent={props.dailyCurrent}
          dailyLastDate={props.dailyLastDate}
          onClose={props.onCloseStation}
        />
      ) : null}
    </div>
  );
}
