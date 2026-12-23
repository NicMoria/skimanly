'use client';

import { ArrowUp, ChevronDown, ExternalLink, Heart, Snowflake } from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';
import {
  DIFFICULTY_BUCKETS,
  GAIN_BUCKETS,
  fmtM,
  fmtRelativeDayTime,
  type DifficultyBucket,
  type GainBucket,
} from '@/lib/format';
import type { FreshStep, SnowStep, TourSnow } from '@/lib/routes';
import type { DangerLevel, DangerSubdivision, RiskClass, TourIndexEntry } from '@/lib/types';
import { SLF_BULLETIN_URL } from './BulletinSection';
import type { SnowDataStatus } from './SnowFilterSheet';
import {
  Chip,
  DangerBadge,
  LiveNoteLine,
  Quiet,
  RetryButton,
  RiskMark,
  SkeletonLine,
  Spinner,
  cx,
  dangerLabel,
  UpToTag,
  riskLabel,
  verdictText,
  type LiveNote,
} from './ui';

export interface TourFilters {
  favourable: boolean;
  difficulty: DifficultyBucket[];
  gain: GainBucket[];
  saved: boolean;
  snow: 0 | SnowStep; // minimum snow depth (cm) at the nearest SLF stations; 0 = off
  fresh: 0 | FreshStep; // minimum new snow in 3 days (cm, SLF snow model at those stations); 0 = off
}

export const EMPTY_FILTERS: TourFilters = { favourable: false, difficulty: [], gain: [], saved: false, snow: 0, fresh: 0 };

export function hasSnowFilter(f: TourFilters): boolean {
  return f.snow > 0 || f.fresh > 0;
}

export function hasFilter(f: TourFilters): boolean {
  return f.favourable || f.saved || f.difficulty.length > 0 || f.gain.length > 0 || hasSnowFilter(f);
}

/** Text of the Snow chip while a snow filter is on: "60+ cm · 20+ new", "60+ cm", "20+ cm new"; "" when off. */
export function snowChipSummary(f: Pick<TourFilters, 'snow' | 'fresh'>): string {
  if (f.snow && f.fresh) return `${f.snow}+ cm · ${f.fresh}+ new`;
  if (f.snow) return `${f.snow}+ cm`;
  if (f.fresh) return `${f.fresh}+ cm new`;
  return '';
}

/** Snow estimate of a list row: depth, and new snow in 3 days when it is at least 1 cm. */
export interface RowSnow {
  hs: number;
  hn3: number | null;
}

/**
 * A list row's snow from the tour's estimate: the depth, and the 3-day new snow only while SLF's daily new snow is
 * current (dailySnowCurrent); out-of-date new snow is left out, never shown as current.
 */
export function rowSnowOf(s: Pick<TourSnow, 'hs' | 'hn3'> | null | undefined, dailyCurrent: boolean): RowSnow | null {
  return s ? { hs: s.hs, hn3: dailyCurrent ? s.hn3 : null } : null;
}

/** Why the new-snow filter is off: SLF's daily new snow didn't load, or it is out of date (`stale`). */
export function newSnowOffText(stale: boolean, depthOn: boolean): string {
  const why = stale ? 'SLF’s new-snow data is out of date' : 'SLF’s new-snow data didn’t load';
  return `${why}, so ${depthOn ? 'only the depth filter is on' : 'the new-snow filter is off'}.`;
}

/** "45 cm · +12 new" and its spoken form "Snow about 45 cm, 12 cm new in 3 days." */
export function rowSnowText(s: RowSnow): { text: string; aria: string } {
  const hs = Math.round(s.hs);
  const hn = s.hn3 != null && Number.isFinite(s.hn3) && s.hn3 >= 1 ? Math.round(s.hn3) : null;
  return {
    text: `${hs} cm${hn != null ? ` · +${hn} new` : ''}`,
    aria: `Snow about ${hs} cm${hn != null ? `, ${hn} cm new in 3 days` : ''}.`,
  };
}

export interface Situation {
  level: DangerLevel;
  sub?: DangerSubdivision;
  scope: 'view' | 'switzerland';
  validTo: string;
}

export interface ListItem {
  entry: TourIndexEntry;
  cls: RiskClass;
  /** Be careful only up to this height (m): the top is Not today. */
  upTo?: number | null;
}

const PAGE = 40;

/**
 * Per-tour verdicts (from /api/ratings). `updating` / `outdated`: they came from another bulletin than the one
 * shown, so they are hidden while (or because) they could not be brought in line.
 */
export type VerdictState = 'loading' | 'ok' | 'error' | 'updating' | 'outdated';

const VERDICT_TEXT: Record<Exclude<VerdictState, 'ok'>, string> = {
  loading: 'Loading tour verdicts…',
  updating: 'Updating tour verdicts to the latest bulletin…',
  outdated: 'Tour verdicts are out of date, so they’re hidden.',
  error: 'Tour verdicts didn’t load.',
};

export default function TourListPanel({
  situation,
  bulletinState,
  verdictState,
  onRetryLive,
  liveNote,
  items,
  totalInView,
  filters,
  onFilters,
  savedIds,
  regionNames,
  indexState,
  onRetryIndex,
  onSelect,
  snowStatus,
  newSnowStale,
  rowSnow,
  onRetrySnow,
  onOpenSnow,
  dayAhead = false,
}: {
  situation: Situation | null;
  bulletinState: 'loading' | 'ok' | 'error';
  verdictState: VerdictState;
  /** Refetch bulletin + verdicts. */
  onRetryLive: () => void;
  /** Outdated bulletin, failed refresh or a day the bulletin doesn't cover. */
  liveNote: LiveNote | null;
  items: ListItem[];
  totalInView: number;
  filters: TourFilters;
  onFilters: (f: TourFilters) => void;
  savedIds: Set<string>;
  regionNames: Record<string, string>;
  indexState: 'loading' | 'ok' | 'error';
  onRetryIndex: () => void;
  onSelect: (t: TourIndexEntry) => void;
  /** Live SLF snow data behind the snow filters and the row estimates. */
  snowStatus: SnowDataStatus;
  /** With `noNewSnow`: SLF's daily new snow loaded but is out of date (rather than missing). */
  newSnowStale: boolean;
  /** Snow estimate of a row (nearest SLF stations), null = no station near / not loaded. Called for shown rows only. */
  rowSnow: (entry: TourIndexEntry) => RowSnow | null;
  onRetrySnow: () => void;
  /** Open the snow filter sheet. */
  onOpenSnow: () => void;
  /**
   * A later day is picked that the SLF bulletin doesn't cover yet: no verdicts, so "Favourable only" is paused (shown
   * off-looking and not tappable; the user's setting is kept and SkitourApp doesn't apply it).
   */
  dayAhead?: boolean;
}) {
  const [limit, setLimit] = useState(PAGE);
  const bulletinHintId = useId();
  const unknownLabel = bulletinState === 'ok' ? 'No verdict' : riskLabel('unknown');
  const sig = `${items.length}:${items[0]?.entry.id ?? ''}:${JSON.stringify(filters)}`;
  useEffect(() => setLimit(PAGE), [sig]);

  const toggle = <K extends 'difficulty' | 'gain'>(key: K, v: TourFilters[K][number]) => {
    const cur = filters[key] as string[];
    const next = cur.includes(v as string) ? cur.filter((x) => x !== v) : [...cur, v as string];
    onFilters({ ...filters, [key]: next });
  };
  const anyFilter = hasFilter(filters);
  const snowOn = hasSnowFilter(filters);
  const snowSummary = snowChipSummary(filters);
  // Snow is worked out for the rows on screen only, not for every tour in view.
  const shown = useMemo(
    () => items.slice(0, limit).map((it) => ({ ...it, snow: rowSnow(it.entry) })),
    [items, limit, rowSnow],
  );

  return (
    <div className="pb-2">
      {/* Today's situation */}
      <div className="px-5 pb-3 pt-1">
        {bulletinState === 'loading' ? (
          <div className="flex h-11 items-center gap-3" aria-label="Loading avalanche bulletin">
            <SkeletonLine className="h-9 w-9 rounded-lg" />
            <div className="flex-1 space-y-2">
              <SkeletonLine className="h-3.5 w-40" />
              <SkeletonLine className="h-3 w-28" />
            </div>
          </div>
        ) : situation ? (
          <>
            <a
              href={SLF_BULLETIN_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="flex w-full items-center gap-3 text-left"
              aria-describedby={bulletinHintId}
            >
              <DangerBadge level={situation.level} sub={situation.sub} size="lg" />
              <span className="min-w-0 flex-1">
                <span className="block text-[17px] font-semibold leading-tight tracking-[-0.01em] text-slate-900">
                  {dangerLabel(situation.level)} avalanche danger
                </span>
                <span className="block text-[13px] text-slate-500">
                  Highest {situation.scope === 'view' ? 'in view' : 'in Switzerland'}, until{' '}
                  {fmtRelativeDayTime(situation.validTo)}
                </span>
              </span>
              <ExternalLink size={16} className="shrink-0 text-slate-400" aria-hidden />
            </a>
            <span id={bulletinHintId} hidden>
              Opens the SLF bulletin
            </span>
          </>
        ) : (
          <Quiet action={<RetryButton onClick={onRetryLive} />}>No bulletin right now. Tours show without a verdict.</Quiet>
        )}
        {liveNote ? <LiveNoteLine note={liveNote} onRetry={onRetryLive} className="mt-2" /> : null}
        {bulletinState === 'ok' && verdictState !== 'ok' ? (
          <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-[13px] leading-snug text-slate-500" role="status">
            {verdictState === 'loading' || verdictState === 'updating' ? <Spinner size={13} /> : null}
            <span>{VERDICT_TEXT[verdictState]}</span>
            {verdictState === 'error' || verdictState === 'outdated' ? <RetryButton small onClick={onRetryLive} /> : null}
          </p>
        ) : null}
      </div>

      {/* Filters */}
      {/* pt-1/pb-2 leave room for the chips' 44 px hit areas inside the scroll box */}
      <div className="no-scrollbar flex gap-2 overflow-x-auto px-5 pb-2 pt-1" role="group" aria-label="Filter tours">
        {/* No verdicts for a later day without a bulletin: paused (faded, not tappable, not pressed: the filter is not
            in effect), the setting kept for when verdicts are back. */}
        <Chip
          active={filters.favourable && !dayAhead}
          paused={dayAhead}
          onClick={() => onFilters({ ...filters, favourable: !filters.favourable })}
        >
          <span className={cx('h-2 w-2 rounded-full', dayAhead ? 'bg-slate-400' : 'bg-risk-green')} aria-hidden />
          Favourable only
        </Chip>
        {/* Opens the snow sheet: styled like a Chip, but a dialog opener rather than a toggle. */}
        <button
          type="button"
          onClick={onOpenSnow}
          aria-haspopup="dialog"
          aria-label={snowSummary ? `Snow filters: ${snowSummary}` : 'Snow filters'}
          className={cx(
            "relative inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full pl-3.5 pr-2.5 text-[13px] font-medium transition-colors duration-150 before:absolute before:inset-x-0 before:-inset-y-1 before:content-['']",
            snowOn
              ? 'bg-slate-900 text-white'
              : 'bg-slate-900/[0.05] text-slate-700 hover:bg-slate-900/[0.08] active:bg-slate-900/[0.12]',
          )}
        >
          <Snowflake size={13} strokeWidth={2.4} aria-hidden />
          <span className="tabular">{snowSummary || 'Snow'}</span>
          <ChevronDown size={14} strokeWidth={2.4} className={snowOn ? 'text-white/70' : 'text-slate-500'} aria-hidden />
        </button>
        <Chip active={filters.saved} onClick={() => onFilters({ ...filters, saved: !filters.saved })} label="Favorites only">
          <Heart size={14} strokeWidth={2.4} aria-hidden />
          Favorites
        </Chip>
        <span className="mx-0.5 w-px shrink-0 self-stretch bg-slate-900/10" aria-hidden />
        {DIFFICULTY_BUCKETS.map((d) => (
          <Chip key={d} active={filters.difficulty.includes(d)} onClick={() => toggle('difficulty', d)} label={`Difficulty ${d}`}>
            {d}
          </Chip>
        ))}
        <span className="mx-0.5 w-px shrink-0 self-stretch bg-slate-900/10" aria-hidden />
        {GAIN_BUCKETS.map((g) => (
          <Chip key={g.id} active={filters.gain.includes(g.id)} onClick={() => toggle('gain', g.id)} label={`Elevation gain ${g.label}`}>
            <ArrowUp size={13} strokeWidth={2.6} aria-hidden />
            {g.label}
          </Chip>
        ))}
      </div>
      {snowOn && (snowStatus === 'error' || (snowStatus === 'noNewSnow' && filters.fresh > 0)) ? (
        <p className="flex flex-wrap items-center gap-x-1.5 px-5 pb-3 text-[13px] leading-snug text-slate-500">
          <span>
            {snowStatus === 'error'
              ? 'Snow data didn’t load, so snow filters are off.'
              : newSnowOffText(newSnowStale, filters.snow > 0)}
          </span>
          {snowStatus === 'error' ? <RetryButton small onClick={onRetrySnow} /> : null}
        </p>
      ) : snowOn && (snowStatus === 'loading' || snowStatus === 'idle') ? (
        <p className="flex flex-wrap items-center gap-x-1.5 px-5 pb-3 text-[13px] leading-snug text-slate-500">
          <Spinner size={13} />
          <span>Loading snow data from SLF…</span>
        </p>
      ) : snowOn ? (
        <p className="px-5 pb-3 text-[13px] leading-snug text-slate-500">
          Snow from the nearest SLF stations, an estimate. Tours without a station nearby are hidden.
        </p>
      ) : null}

      {/* List */}
      {indexState === 'error' ? (
        <div className="px-5">
          <Quiet action={<RetryButton onClick={onRetryIndex} />}>Tours couldn’t load. Check the connection.</Quiet>
        </div>
      ) : indexState === 'loading' ? (
        <ul className="px-5" aria-label="Loading tours">
          {Array.from({ length: 5 }, (_, i) => (
            <li key={i} className="flex h-[64px] items-center gap-3">
              <SkeletonLine className="h-7 w-7" />
              <div className="flex-1 space-y-2">
                <SkeletonLine className="h-3.5 w-1/2" />
                <SkeletonLine className="h-3 w-1/3" />
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <div className="flex items-baseline justify-between px-5 pb-1 pt-1">
            <h2 className="text-[13px] font-medium text-slate-500">
              {filters.saved
                ? `${items.length} ${items.length === 1 ? 'favorite' : 'favorites'}`
                : totalInView === 0
                ? 'No tours here'
                : items.length === totalInView
                  ? `${totalInView} ${totalInView === 1 ? 'tour' : 'tours'} in view`
                  : `${items.length} of ${totalInView} tours in view`}
            </h2>
            {anyFilter ? (
              <button type="button" onClick={() => onFilters(EMPTY_FILTERS)} className="-my-2 -mr-2 h-11 rounded-full px-3 text-[13px] font-medium text-sky-700 hover:bg-sky-50">
                Clear filters
              </button>
            ) : null}
          </div>
          {items.length === 0 ? (
            <p className="px-5 py-6 text-[15px] leading-relaxed text-slate-500">
              {filters.saved && savedIds.size === 0
                ? 'Tap the heart on a tour and it shows up here.'
                : filters.saved
                  ? 'None of your favorites match these filters.'
                  : totalInView === 0
                    ? 'Move or zoom out the map to find tours.'
                    : 'No tours match these filters here. Try fewer filters or a wider area.'}
            </p>
          ) : (
            <ul className="animate-fade-in">
              {shown.map(({ entry, cls, upTo, snow }) => (
                <li key={entry.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(entry)}
                    className="flex min-h-[64px] w-full items-center gap-3 px-5 py-2 text-left transition-colors hover:bg-slate-900/[0.03] active:bg-slate-900/[0.06]"
                    aria-label={`${entry.n}, ${entry.el} m.${entry.r ? ` ${entry.r}.` : ''}${regionNames[entry.rg] ? ` Region ${regionNames[entry.rg]}.` : ''} ${cls === 'unknown' ? unknownLabel : verdictText(cls, upTo)}. ${entry.d ? `Difficulty ${entry.d}. ` : ''}${entry.g} m gain.${snow ? ` ${rowSnowText(snow).aria}` : ''}`}
                  >
                    <RiskMark cls={cls} size={28} upTo={upTo} title={cls === 'unknown' ? unknownLabel : undefined} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-1.5">
                        <span className="truncate text-[16px] font-semibold tracking-[-0.01em] text-slate-900">{entry.n}</span>
                        <span className="shrink-0 text-[14px] text-slate-500 tabular">{fmtM(entry.el)}</span>
                        {savedIds.has(entry.id) ? (
                          <Heart size={13} strokeWidth={2.6} className="shrink-0 fill-rose-500 text-rose-500" aria-label="Favorite" />
                        ) : null}
                      </span>
                      {upTo != null ? <UpToTag m={upTo} className="block text-[13px]" /> : null}
                      <span className="block truncate text-[13px] text-slate-500">
                        {snow ? (
                          <span className="tabular mr-1.5 inline-flex items-center gap-0.5 font-medium text-sky-700">
                            <Snowflake size={12} strokeWidth={2.4} aria-hidden />
                            {rowSnowText(snow).text}
                          </span>
                        ) : null}
                        {/* the route says which way up (and where it starts); routes to one summit share its region */}
                        {entry.r || regionNames[entry.rg] || ' '}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-0.5 tabular">
                      <span className={cx('text-[14px] font-semibold', entry.d ? 'text-slate-800' : 'text-slate-400')}>
                        {entry.d || '–'}
                      </span>
                      <span className="inline-flex items-center gap-0.5 text-[13px] text-slate-500">
                        <ArrowUp size={12} strokeWidth={2.6} aria-hidden />
                        {fmtM(entry.g)}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {items.length > limit ? (
            <div className="px-5 pt-2">
              <button
                type="button"
                onClick={() => setLimit((l) => l + PAGE)}
                className="h-11 w-full rounded-2xl bg-slate-900/[0.05] text-[15px] font-medium text-slate-800 hover:bg-slate-900/[0.08]"
              >
                Show more
              </button>
            </div>
          ) : null}
          {/* SLF data is CC BY: name the source wherever the rows show snow (the note above does while a filter is on). */}
          {!snowOn && shown.some((it) => it.snow) ? (
            <p className="flex items-center gap-1 px-5 pt-3 text-[12px] text-slate-500">
              <Snowflake size={11} strokeWidth={2.4} className="text-sky-700" aria-hidden />
              Snow from the nearest SLF stations, an estimate.
            </p>
          ) : null}
          <p className="px-5 pt-4 text-[12px] leading-snug text-slate-500">
            A decision aid, not a guarantee.{' '}
            <a
              href={SLF_BULLETIN_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-1 font-medium text-sky-700"
            >
              Check the SLF bulletin <ExternalLink size={12} aria-hidden />
            </a>
          </p>
        </>
      )}
    </div>
  );
}
