'use client';

import { Download, ExternalLink, Heart, PawPrint, Scissors, Share, Sparkles, Watch, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { PROBLEM_LABEL, coreProblems, sampleLength } from '@/lib/risk';
import { fmtKm, fmtM, fmtRelativeDayTime, type DayOption } from '@/lib/format';
import type { AsyncState } from '@/lib/data';
import {
  ASPECTS,
  SLOPE_CLASS_LABEL,
  type BulletinSummary,
  type ConditionFlag,
  type DayWeather,
  type RegionBulletin,
  type RiskClass,
  type SnowReport,
  type SnowStation,
  type TourDetail,
  type TourIndexEntry,
  type TourRisk,
  type TrackRisk,
  type WeatherForecast,
} from '@/lib/types';
import AspectRose from './AspectRose';
import BulletinSection, { IGNORED_PROBLEMS, aspectMask } from './BulletinSection';
import { TourSnowSection, WeatherSection, type BuildStations } from './ConditionsSections';
import ElevationProfile, { SLOPE_STRIP_COLORS, type ProfileBand } from './ElevationProfile';
import RouteEditor from './RouteEditor';
import { RouteRow } from './RouteRows';
import SnowStartCard from './SnowStartCard';
import type { CutRating, TurnSuggestion } from '@/lib/trim';
import type { PowderEstimate } from '@/lib/powder';
import type { TourSnow } from '@/lib/routes';
import { isDescentTrack, type HigherStart, type SnowStart } from '@/lib/snow-start';
import { isSectionId } from '@/lib/section';
import {
  DangerBadge,
  FlagLine,
  LiveNoteLine,
  Quiet,
  RISK_ICON,
  RISK_INK,
  RetryButton,
  RiskMark,
  Section,
  SkeletonLine,
  cx,
  dangerLabel,
  riskColor,
  riskLabel,
  verdictText,
  type LiveNote,
} from './ui';

export interface DetailHeaderInfo {
  id: string;
  name: string;
  route: string;
  difficulty: string;
  summitEl: number;
  gain: number;
  km: number;
  time: string;
  /** lowest point of the track (m) */
  lo: number;
  /** highest point of the track (m) */
  hi: number;
}

export function headerInfo(entry: TourIndexEntry | null, detail: TourDetail | null): DetailHeaderInfo | null {
  if (entry) {
    return {
      id: entry.id,
      name: entry.n,
      route: entry.r,
      difficulty: entry.d,
      summitEl: entry.el,
      gain: entry.g,
      km: entry.km,
      time: entry.t,
      lo: entry.lo,
      hi: entry.hi,
    };
  }
  if (detail) {
    let lo = Infinity;
    let hi = -Infinity;
    for (const e of detail.el) {
      if (e < lo) lo = e;
      if (e > hi) hi = e;
    }
    return {
      id: detail.id,
      name: detail.name,
      route: detail.route,
      difficulty: detail.difficulty,
      summitEl: detail.summit.el,
      gain: detail.gain,
      km: detail.km,
      time: detail.time,
      lo: Number.isFinite(lo) ? lo : detail.summit.el,
      hi: Number.isFinite(hi) ? hi : detail.summit.el,
    };
  }
  return null;
}

type HeaderMetaInfo = Pick<DetailHeaderInfo, 'difficulty' | 'gain' | 'km' | 'time' | 'lo' | 'hi' | 'summitEl'>;

/** A section's highest point: the top the build oriented it to, or higher where the track rises above it. */
function sectionTop(info: HeaderMetaInfo): number {
  return Math.max(info.summitEl, Number.isFinite(info.hi) ? info.hi : -Infinity);
}

/** A section's elevation span, lowest to highest point: "2812–2940 m". */
function sectionSpan(info: HeaderMetaInfo): string {
  return `${Math.round(info.lo)}–${fmtM(sectionTop(info))}`;
}

/**
 * The detail header's one quiet line. Tours: "WS- · 1060 m up · 3.1 km · 4 h · Bagnes" (missing parts left out).
 * Sections: "2812–2940 m · 130 m up · 0.4 km · no SAC grade · Bagnes" (no "up" on a flat section).
 */
export function headerMeta(info: HeaderMetaInfo, regionName: string, section: boolean): string {
  const up = info.gain > 0 ? `${fmtM(info.gain)} up` : '';
  const parts = section
    ? [sectionSpan(info), up, fmtKm(info.km), 'no SAC grade', regionName]
    : [info.difficulty, up, fmtKm(info.km), info.time, regionName];
  return parts.filter(Boolean).join(' · ');
}

/** "4 h" → "4 hours", "3:30 h" → "3 hours 30 minutes", "0:30 h" → "30 minutes"; anything else as it is. */
function spokenTime(t: string): string {
  const m = /^(\d+)(?::(\d{2}))?\s*h$/.exec(t.trim());
  if (!m) return t;
  const h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const hs = h ? `${h} ${h === 1 ? 'hour' : 'hours'}` : '';
  const ms = min ? `${min} minutes` : '';
  return [hs, ms].filter(Boolean).join(' ') || t;
}

/** Spoken form of headerMeta: "Difficulty WS-, 1060 m elevation gain, 3.1 km ascent, 4 hours, region Bagnes". */
export function headerMetaSpoken(info: HeaderMetaInfo, regionName: string, section: boolean): string {
  const up = info.gain > 0 ? `${fmtM(info.gain)} elevation gain` : '';
  const region = regionName ? `region ${regionName}` : '';
  const parts = section
    ? [`From ${Math.round(info.lo)} to ${fmtM(sectionTop(info))}`, up, `${fmtKm(info.km)} long`, 'no SAC grade', region]
    : [info.difficulty ? `Difficulty ${info.difficulty}` : '', up, `${fmtKm(info.km)} ascent`, info.time ? spokenTime(info.time) : '', region];
  return parts.filter(Boolean).join(', ');
}

/** A section line's height span ("1470–2260 m, …" or "…, 1470–2260 m"), at its start or its end. */
const SPAN_HEAD = /^\d+–\d+ m, /;
const SPAN_TAIL = /, \d+–\d+ m$/;

/**
 * The line under the title: the SAC route text; a section's generated line (an older cached lines file may lack it)
 * without its height span, which the meta line right below gives already (from the track itself, not rounded to
 * 10 m): "1470–2260 m, 500 m SE of the X route" → "500 m SE of the X route"; a tour without SAC text says so, with
 * its start height once the route file is in. The picker and the search keep the full line.
 */
export function headerRouteText(info: Pick<DetailHeaderInfo, 'route'>, section: boolean, detail: TourDetail | null): string {
  if (info.route && section) {
    const t = info.route.replace(SPAN_HEAD, '').replace(SPAN_TAIL, '').trim();
    return t ? t[0].toUpperCase() + t.slice(1) : info.route;
  }
  if (info.route) return info.route;
  if (section) return 'Route section from swisstopo’s ski-route map';
  return detail ? `No SAC description · starts at ${fmtM(detail.start.el)}` : 'No SAC description';
}

/** The picked day when the SLF bulletin doesn't cover it yet: "today", "tomorrow", else "Fri 18 Dec". */
export function noBulletinDayLabel(day: Pick<DayOption, 'offset' | 'long'>): string {
  return day.offset === 0 ? 'today' : day.offset === 1 ? 'tomorrow' : day.long;
}

/** What to say for a day the SLF bulletin doesn't cover yet (`w`: noBulletinDayLabel). */
export function noBulletinText(w: string): string {
  return `No SLF bulletin for ${w} yet. Verdicts show once it’s out, usually at 17:00 the day before.`;
}

/**
 * The note for a day the SLF bulletin doesn't cover yet (no verdicts shown for it). The list shows it; the open tour
 * says it in its verdict card instead (SkitourApp leaves the note out there), not twice.
 */
export function dayNoteText(day: Pick<DayOption, 'offset' | 'long'>): string {
  return noBulletinText(noBulletinDayLabel(day));
}

/** The Bulletin section's state: still loading, didn't load (nothing to show), this region's, or no rating for it. */
export function bulletinSectionState(
  bulletinState: 'loading' | 'ok' | 'error',
  hasBulletin: boolean,
  hasRegion: boolean,
): 'loading' | 'ok' | 'error' | 'none' {
  if (bulletinState === 'loading') return 'loading';
  if (bulletinState === 'error' && !hasBulletin) return 'error';
  return hasRegion ? 'ok' : 'none';
}

// ─────────────────────────── verdict ───────────────────────────

/** Your own turnaround on this tour (travelled range [0, turn]), with its rating. */
export interface DetailCut {
  range: [number, number];
  /** null while pending, or when it couldn't be rated */
  rating: CutRating | null;
  /** the index or bulletin is still loading */
  pending: boolean;
}

/**
 * The one-tap "turn around before the red part" to offer, or null. Only a shorter route rated by the same engine
 * (src/lib/trim.ts suggestTurn): never for a section, never with an out-of-date bulletin or for a day the bulletin
 * doesn't cover (a later day picked before the next one is out), never while your own turnaround is set, and only
 * next to a full verdict of Not today or Be careful that the suggestion was made for.
 */
export function offeredSuggestion(opts: {
  suggestion: TurnSuggestion | null;
  detail: TourDetail | null;
  fullRisk: TourRisk | null;
  bulletin: BulletinSummary | null;
  bulletinStale: boolean;
  /** The bulletin speaks for the picked day (SkitourApp dayCovered). */
  dayCovered: boolean;
  section: boolean;
}): TurnSuggestion | null {
  const { suggestion: s, detail, fullRisk, bulletin, bulletinStale, dayCovered, section } = opts;
  if (!s || !detail || !bulletin || bulletinStale || !dayCovered || section) return null;
  if (fullRisk?.cls !== 'red' && fullRisk?.cls !== 'orange') return null;
  const cls = s.rating.risk.cls;
  if (cls !== 'green' && cls !== 'orange') return null;
  // made for this track (same samples), and a real turnaround before the top
  const n = detail.d.length;
  if (s.rating.track.samples.length !== n || !(s.turn >= 0 && s.turn < n - 1)) return null;
  return s;
}

/** The caveat that goes with every turnaround, shown before "Use" as well as after it. */
export const SUGGESTION_CAVEAT = 'Slopes above can still release onto you.';

/**
 * "Turn around at 2450 m, before the red part" with that route's own verdict, the caveat about slopes above, and a
 * button that sets it.
 */
function SuggestionRow({ suggestion, onUse }: { suggestion: TurnSuggestion; onUse: () => void }) {
  const cls = suggestion.rating.risk.cls;
  const CaveatIcon = RISK_ICON.orange;
  const at = fmtM(suggestion.rating.top);
  return (
    <div className="flex items-center gap-3 rounded-2xl bg-white/90 py-1.5 pl-3 pr-1.5">
      {/* the verdict is the text next to it: the mark is decoration (read once, not twice) */}
      <span aria-hidden className="inline-flex shrink-0">
        <RiskMark cls={cls} size={24} />
      </span>
      <div className="min-w-0 flex-1 py-1">
        <p className="text-[14px] font-medium leading-snug text-slate-900">Turn around at {at}, before the red part</p>
        <p className="text-[13px] font-semibold leading-snug" style={{ color: RISK_INK[cls] }}>
          {riskLabel(cls)}
        </p>
        <p className="mt-0.5 flex gap-1.5 text-[12px] leading-snug text-slate-600">
          <CaveatIcon size={13} strokeWidth={2.4} aria-hidden className="mt-[2px] shrink-0" style={{ color: riskColor('orange') }} />
          {SUGGESTION_CAVEAT}
        </p>
      </div>
      <button
        type="button"
        onClick={onUse}
        aria-label={`Use: turn around at ${at}`}
        className="h-11 shrink-0 rounded-full bg-slate-900 px-5 text-[15px] font-semibold text-white active:bg-slate-800"
      >
        Use
      </button>
    </div>
  );
}

export function VerdictCard({
  risk: fullRisk,
  detail,
  track,
  bands,
  detailLoading,
  bulletin,
  bulletinStale,
  cut,
  section,
  editing,
  onEditing,
  onCut,
  suggestion = null,
  upTo = null,
  dayCovered = false,
  noBulletinDay = null,
  bulletinState = 'ok',
  indexState = 'ok',
  onRetryLive,
  onRetryIndex,
}: {
  risk: TourRisk | null;
  detail: TourDetail | null;
  track: TrackRisk | null;
  bands: ProfileBand[];
  detailLoading: boolean;
  bulletin: BulletinSummary | null;
  /** The bulletin could not be refreshed, is behind or has expired: never call it "today's". */
  bulletinStale: boolean;
  cut: DetailCut | null;
  /** a network section: only the piece itself is rated, not the way to and from it */
  section: boolean;
  editing: boolean;
  onEditing: (on: boolean) => void;
  onCut: (turn: number | null) => void;
  /** One-tap "turn around before the red part" for the full route (null = none). */
  suggestion?: TurnSuggestion | null;
  /** The Not today tour is Be careful up to this height (m), only its top is red (carefulUpTo); null = not so. */
  upTo?: number | null;
  /** The bulletin speaks for the picked day (SkitourApp dayCovered); without it no suggestion is offered. */
  dayCovered?: boolean;
  /**
   * A later day the SLF bulletin doesn't cover yet ("tomorrow", "Fri 18 Dec"): no verdict for it, and no turnaround
   * editor. null = the bulletin covers the picked day.
   */
  noBulletinDay?: string | null;
  /** The bulletin's load state: without a bulletin and with `error`, say so and offer a Retry. */
  bulletinState?: 'loading' | 'ok' | 'error';
  /** The tour index's load state: with a bulletin but no index, the route can't be rated; offer a Retry. */
  indexState?: 'loading' | 'ok' | 'error';
  onRetryLive?: () => void;
  onRetryIndex?: () => void;
}) {
  const [allReasons, setAllReasons] = useState(false);
  // A day the bulletin doesn't cover: grey, never today's verdict carried over (SkitourApp rates nothing for it, and
  // this card shows no verdict, level, reasons, colours or turnaround for it whatever it is given).
  const dayAhead = !!noBulletinDay;
  const offered = dayAhead
    ? null
    : offeredSuggestion({ suggestion, detail, fullRisk, bulletin, bulletinStale, dayCovered, section });
  // With your own turnaround, the headline is your route's verdict; the full tour's stays right below.
  const risk = dayAhead ? null : cut ? cut.rating?.risk ?? null : fullRisk;
  // Only the top is red: Be careful, with the height it holds for and the Not today part right below. Not next to your
  // own turnaround (that has its own verdict), and only while the bulletin on screen speaks for the picked day.
  const partial = !dayAhead && !cut && !section && !bulletinStale && dayCovered && fullRisk?.cls === 'red' ? upTo : null;
  const cls = partial != null ? 'orange' : risk?.cls ?? 'unknown';
  const pending = !dayAhead && !!cut?.pending;
  const which = cut && detail
    ? `your ${section ? 'section' : 'route'} up to ${fmtM(detail.el[cut.range[1]])}`
    : section
      ? 'this section'
      : 'this route';
  const title = pending
    ? 'Rating your route…'
    : dayAhead
      ? 'No verdict yet'
      : cls === 'unknown' && bulletin
        ? 'No verdict'
        : riskLabel(cls);
  // Data that didn't load: say which, with a Retry right here (not only in the list).
  const bulletinFailed = !pending && !dayAhead && cls === 'unknown' && !bulletin && bulletinState === 'error';
  const indexFailed = !pending && !dayAhead && cls === 'unknown' && !!bulletin && indexState === 'error';
  const retry = bulletinFailed ? onRetryLive ?? null : indexFailed ? onRetryIndex ?? null : null;
  let subtitle: string;
  if (pending) subtitle = `Working out ${which} with today’s bulletin`;
  else if (dayAhead) subtitle = noBulletinText(noBulletinDay);
  else if (bulletinFailed) subtitle = 'The avalanche bulletin didn’t load.';
  else if (indexFailed) subtitle = 'Couldn’t rate this route: the tour data didn’t load.';
  else if (cls === 'unknown') {
    // With a bulletin on screen, "unknown" means this route could not be rated (no bulletin for its regions, or
    // part of it is not covered by today's bulletin: risk.uncovered), not "no bulletin at all".
    subtitle = bulletin
      ? risk?.partial
        ? 'Only this section is rated, not the way to and from it. Plan the whole route with the official SLF bulletin.'
        : risk?.uncovered
          ? `Today’s bulletin doesn’t cover all of ${which}.`
          : `Couldn’t rate ${which}. Check the official SLF bulletin before you go.`
      : 'Check the official SLF bulletin before you go';
  } else {
    subtitle =
      (bulletinStale && bulletin
        ? `For ${which}${section && !cut ? ' only' : ''} with the bulletin from ${fmtRelativeDayTime(bulletin.publicationTime)}`
        : `For ${which}${section && !cut ? ' only' : ''} with today’s bulletin`) +
      (section ? '. The way to and from it isn’t rated.' : '');
  }
  const fullCls = dayAhead ? 'unknown' : fullRisk?.cls ?? 'unknown';
  const tint = `${riskColor(cls)}1f`;
  // "Done" and "Use" remove the focused button: give focus to the button that opens the editor.
  // Only after those: closing because you opened another route leaves focus to the panel (its title).
  const editBtn = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  const hasCut = !!cut;
  useEffect(() => {
    if (editing || !refocus.current) return;
    refocus.current = false;
    const a = document.activeElement;
    if (!a || a === document.body) editBtn.current?.focus({ preventScroll: true });
  }, [editing, hasCut]);
  const problems = (risk?.problems ?? []).filter((p) => !IGNORED_PROBLEMS.has(p));
  return (
    <div className="mx-4 rounded-[26px] p-4" style={{ background: tint }}>
      <div className="flex items-center gap-3">
        <RiskMark cls={cls} size={40} upTo={partial} title={partial != null ? verdictText(cls, partial) : title} />
        <div className="min-w-0 flex-1">
          <div className="text-[26px] font-semibold leading-none tracking-[-0.02em]" style={{ color: RISK_INK[cls] }}>
            {title}
            {partial != null ? <span className="mt-1 block text-[19px] leading-tight"> up to {fmtM(partial)}</span> : null}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[13px] text-slate-600">
            <span>{subtitle}</span>
            {retry ? <RetryButton small onClick={retry} /> : null}
          </div>
        </div>
      </div>

      {/* No verdict: a level or problems would only be those of the covered part, not the route's own. */}
      {risk && risk.level && cls !== 'unknown' ? (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-2 rounded-full bg-white/80 py-1 pl-1 pr-3">
            <DangerBadge level={risk.level} sub={risk.sub} size="sm" />
            <span className="text-[14px] font-medium text-slate-800">{dangerLabel(risk.level)} danger</span>
          </span>
          {problems.map((p) => (
            <span key={p} className="inline-flex h-8 items-center rounded-full bg-white/80 px-3 text-[13px] font-medium text-slate-700">
              {PROBLEM_LABEL[p] ?? p}
            </span>
          ))}
        </div>
      ) : null}

      {partial != null ? (
        <div className="mt-4 flex items-center gap-2 rounded-2xl bg-white/80 px-3 py-2">
          <RiskMark cls="red" size={22} />
          <span className="text-[14px] text-slate-700">
            From there to the top:{' '}
            <span className="font-semibold" style={{ color: RISK_INK.red }}>
              {riskLabel('red')}
            </span>
          </span>
        </div>
      ) : null}

      {cut ? (
        <div className="mt-4 space-y-2">
          <div className="flex items-center gap-2 rounded-2xl bg-white/80 px-3 py-2">
            <RiskMark cls={fullCls} size={22} title={fullCls === 'unknown' && bulletin ? 'No verdict' : riskLabel(fullCls)} />
            <span className="text-[14px] text-slate-700">
              Full {section ? 'section' : 'tour'} to the top:{' '}
              <span className="font-semibold" style={{ color: RISK_INK[fullCls] }}>
                {fullCls === 'unknown' && bulletin ? 'No verdict' : riskLabel(fullCls)}
              </span>
            </span>
          </div>
          <ul>
            <FlagLine
              severity="orange"
              text="Slopes above where you turn can still release onto your route. Rated to just past your turnaround."
            />
          </ul>
        </div>
      ) : null}

      {risk && risk.reasons.length ? (
        <>
          <ul className="mt-4 space-y-2">
            {risk.reasons.slice(0, allReasons ? 6 : 3).map((r, i) => (
              <FlagLine key={i} severity={r.severity} text={r.text} />
            ))}
          </ul>
          {risk.reasons.length > 3 ? (
            <button
              type="button"
              onClick={() => setAllReasons((v) => !v)}
              aria-expanded={allReasons}
              className="mt-1 h-11 rounded-full pr-2 text-[14px] font-medium text-slate-700 underline decoration-slate-400/60 underline-offset-4"
            >
              {allReasons ? 'Show fewer' : `Show ${Math.min(6, risk.reasons.length) - 3} more`}
            </button>
          ) : null}
        </>
      ) : null}

      <div className="mt-4 rounded-2xl bg-white/90 px-3 pb-2 pt-2">
        {detail ? (
          <ElevationProfile
            detail={detail}
            samples={dayAhead ? null : cut ? cut.rating?.track.samples ?? null : track?.samples ?? null}
            bands={bands}
            range={cut?.range ?? null}
            editing={editing && !dayAhead}
            onTurn={onCut}
          />
        ) : detailLoading ? (
          <div className="flex h-[192px] flex-col justify-end gap-2 pb-6" aria-label="Loading profile">
            <SkeletonLine className="h-24 w-full rounded-2xl" />
          </div>
        ) : (
          <p className="py-6 text-center text-[14px] text-slate-500">The route profile isn’t available.</p>
        )}
        {detail && editing && !dayAhead ? (
          <RouteEditor
            detail={detail}
            turn={cut ? cut.range[1] : null}
            suggested={offered?.turn ?? null}
            onTurn={onCut}
            onDone={() => {
              refocus.current = true;
              onEditing(false);
            }}
          />
        ) : null}
        {detail && !editing ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 pb-1 pt-1 text-[12px] text-slate-500">
            <span className="inline-flex items-center gap-1">
              <span className="inline-flex h-1.5 overflow-hidden rounded-full" aria-hidden>
                {([1, 2, 3, 4] as const).map((c) => (
                  <span key={c} className="w-2" style={{ background: SLOPE_STRIP_COLORS[c] }} />
                ))}
              </span>
              Slope under the track
            </span>
            {bands.length ? (
              <span className="inline-flex items-center gap-1">
                <span className="w-4 border-t border-dashed border-slate-700" aria-hidden />
                Elevation limits of today’s problems
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {detail && !editing ? (
        <div className="mt-3 space-y-2">
          {/* Only with no turnaround of your own and nothing pending: the headline above stays the full tour's. */}
          {offered && !cut ? (
            <SuggestionRow
              suggestion={offered}
              onUse={() => {
                refocus.current = true;
                onCut(offered.turn);
              }}
            />
          ) : null}
          {/* Not on a section without a turnaround (often a short stub), and not for a day without a verdict. */}
          {(!section || cut) && !dayAhead ? (
            <button
              ref={editBtn}
              type="button"
              onClick={() => onEditing(true)}
              className="flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-white/90 px-4 text-[15px] font-semibold text-slate-900 ring-1 ring-slate-900/10 active:bg-white"
            >
              <Scissors size={17} strokeWidth={2.3} aria-hidden />
              {cut ? 'Edit your route' : 'Turn around before the top'}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

// ─────────────────────────── actions ───────────────────────────

function Action({
  icon,
  label,
  onClick,
  href,
  pressed,
  emphasis,
  disabled,
  title,
}: {
  icon: ReactNode;
  label: string;
  onClick?: () => void;
  href?: string;
  pressed?: boolean;
  emphasis?: boolean;
  disabled?: boolean;
  title?: string;
}) {
  const cls = cx(
    'flex h-[64px] min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-2xl text-[12px] font-medium transition-colors disabled:cursor-default disabled:opacity-40',
    emphasis
      ? 'bg-slate-900 text-white enabled:hover:bg-slate-800'
      : 'bg-slate-900/[0.05] text-slate-800 hover:bg-slate-900/[0.08] active:bg-slate-900/[0.12]',
  );
  if (href) {
    return (
      <a href={href} target="_blank" rel="noreferrer" title={title} className={cls}>
        {icon}
        <span className="truncate">{label}</span>
      </a>
    );
  }
  return (
    <button type="button" onClick={onClick} aria-pressed={pressed} disabled={disabled} title={title} className={cls}>
      {icon}
      <span className="truncate">{label}</span>
    </button>
  );
}

// ─────────────────────────── terrain ───────────────────────────

/**
 * Steep (≥ 30°) track length, by aspect and inside today's core zone. Steep samples without a known aspect (-1)
 * count in the total and, when they lie in a problem's elevation band, as possibly in the core zone; only the
 * aspect rose leaves them out.
 */
export function terrainStats(detail: TourDetail, region: RegionBulletin | null, track: TrackRisk | null) {
  const weights = new Array(8).fill(0) as number[];
  const problems = coreProblems(region);
  const inProblemBand = (el: number) =>
    problems.some((p) => (p.lo == null || el >= p.lo) && (p.hi == null || el < p.hi));
  let maxSc = 0;
  let steepM = 0;
  let steepCoreM = 0;
  for (let i = 0; i < detail.el.length; i++) {
    const sc = detail.sc[i] ?? 0;
    if (sc > maxSc) maxSc = sc;
    if (sc < 1) continue;
    const len = sampleLength(detail.d, i);
    steepM += len;
    const a = detail.asp[i] ?? -1;
    const known = a >= 0 && a < 8;
    if (known) weights[a] += len;
    if (track && (track.core[i] || (!known && inProblemBand(detail.el[i])))) steepCoreM += len;
  }
  let mask = 0;
  for (const p of problems) mask |= aspectMask(p.aspects);
  const critical = ASPECTS.map((_, i) => (mask & (1 << i)) !== 0);
  return { weights, critical, steepM, steepCoreM, maxSc };
}

function TerrainSection({
  detail,
  entry,
  region,
  track,
}: {
  detail: TourDetail;
  entry: TourIndexEntry | null;
  region: RegionBulletin | null;
  track: TrackRisk | null;
}) {
  const { weights, critical, steepM, steepCoreM, maxSc } = useMemo(() => terrainStats(detail, region, track), [detail, region, track]);

  const mx = (entry?.mx ?? maxSc) as keyof typeof SLOPE_CLASS_LABEL;
  return (
    <Section title="Terrain">
      <div className="flex items-center gap-5">
        <AspectRose weights={weights} critical={critical} />
        <div className="min-w-0 flex-1 space-y-3 text-[14px] text-slate-600">
          <div>
            <div className="tabular text-[20px] font-semibold tracking-[-0.01em] text-slate-900">
              {steepM > 0 ? `≈ ${Math.max(10, Math.round(steepM / 10) * 10)} m` : 'None'}
            </div>
            <div>of the track is 30° or steeper{mx > 0 ? `, steepest ${SLOPE_CLASS_LABEL[mx]}` : ''}</div>
          </div>
          {region && track && track.risk.cls !== 'unknown' && steepM > 0 ? (
            <div>
              <div className="tabular text-[20px] font-semibold tracking-[-0.01em] text-slate-900">
                {steepCoreM > 0 ? `≈ ${Math.max(10, Math.round(steepCoreM / 10) * 10)} m` : 'None'}
              </div>
              <div>of it lies in today’s core zone (critical aspect and elevation)</div>
            </div>
          ) : null}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-slate-500">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm bg-slate-700" aria-hidden /> Route’s slopes ≥ 30°, by length
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-3 w-3 rounded-sm border-2 border-rose-600" aria-hidden /> Critical aspects today
        </span>
      </div>
    </Section>
  );
}

// ─────────────────────────── panel ───────────────────────────

/**
 * A route chip's second line: "ZS- · 1790 m ↑ · lowest 1490 m". The lowest point, not the start: 451 tours start more
 * than 50 m above it (a dip on the way, or a lift or hut start above the valley).
 */
export function switcherMeta(t: Pick<TourIndexEntry, 'd' | 'g' | 'lo'>): string {
  return [t.d, `${fmtM(t.g)} ↑`, `lowest ${fmtM(t.lo)}`].filter(Boolean).join(' · ');
}

/** A route chip's accessible name: "Von X, Be careful, difficulty ZS-, 1790 m gain, lowest point 1490 m". */
export function switcherLabel(t: Pick<TourIndexEntry, 'n' | 'r' | 'd' | 'g' | 'lo'>, cls: RiskClass, upTo?: number): string {
  return [
    t.r || t.n,
    verdictText(cls, upTo),
    t.d ? `difficulty ${t.d}` : '',
    `${fmtM(t.g)} gain`,
    `lowest point ${fmtM(t.lo)}`,
  ]
    .filter(Boolean)
    .join(', ');
}

/** Pick the route to the same summit; the map shows the others as dashed lines you can tap too. */
function RouteSwitcher({
  summit,
  routes,
  selectedId,
  ratings,
  upTo,
  onSelect,
}: {
  summit: string;
  routes: TourIndexEntry[];
  selectedId: string;
  ratings: Record<string, RiskClass>;
  upTo: Record<string, number>;
  onSelect: (id: string) => void;
}) {
  return (
    <section aria-label={`Routes to ${summit}`} className="pb-4">
      <p className="px-5 pb-2 text-[13px] text-slate-500">
        {routes.length} routes to {summit} · tap one here or on the map
      </p>
      <div className="no-scrollbar flex gap-2 overflow-x-auto px-5" role="radiogroup" aria-label={`Routes to ${summit}`}>
        {routes.map((t) => {
          const active = t.id === selectedId;
          const cls = ratings[t.id] ?? 'unknown';
          return (
            <button
              key={t.id}
              type="button"
              role="radio"
              aria-checked={active}
              aria-label={switcherLabel(t, cls, upTo[t.id])}
              onClick={() => (active ? undefined : onSelect(t.id))}
              className={cx(
                'flex min-h-[44px] max-w-[240px] shrink-0 items-center gap-2 rounded-2xl border px-3 py-1.5 text-left transition-colors',
                active ? 'border-slate-900 bg-slate-900 text-white' : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50',
              )}
            >
              <RiskMark cls={cls} size={20} upTo={upTo[t.id]} />
              <span className="min-w-0">
                <span className="block truncate text-[14px] font-medium leading-tight">{t.r || t.n}</span>
                <span className={cx('block text-[12px] leading-tight', active ? 'text-white/70' : 'text-slate-500')}>
                  {upTo[t.id] != null ? `up to ${fmtM(upTo[t.id])} · ` : ''}
                  {switcherMeta(t)}
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

const NO_HEIGHTS: Record<string, number> = {};
const EMPTY_JOINS: readonly TourIndexEntry[] = [];
const EMPTY_HIGHER: readonly HigherStart[] = [];

/** "Routes this section joins": the described tours an end of the section touches, each opening to its own verdict. */
export function JoinsBlock({
  joins,
  ratings,
  upTo = NO_HEIGHTS,
  onSelect,
}: {
  joins: readonly TourIndexEntry[];
  ratings: Record<string, RiskClass>;
  /** Tours that are Be careful only up to a height (m): tour id → height. */
  upTo?: Record<string, number>;
  onSelect: (id: string) => void;
}) {
  return (
    <section aria-label="Routes this section joins" className="mx-5 mt-4">
      <p className="text-[13px] text-slate-500">Routes this section joins</p>
      <ul className="mt-0.5">
        {joins.map((t) => {
          const cls = ratings[t.id] ?? 'unknown';
          const name = `${t.n} ${fmtM(t.el)}`;
          return (
            <li key={t.id}>
              <RouteRow
                cls={cls}
                upTo={upTo[t.id]}
                name={name}
                meta={`${t.r}${t.d ? ` · ${t.d}` : ''}`}
                ariaLabel={[name, verdictText(cls, upTo[t.id]), t.r, t.d ? `difficulty ${t.d}` : ''].filter(Boolean).join(', ')}
                onClick={() => onSelect(t.id)}
              />
            </li>
          );
        })}
      </ul>
      <p className="mt-1 text-[12px] leading-snug text-slate-500">Each is rated from start to top.</p>
    </section>
  );
}

/** The tour's buttons. One without its handler isn't shown. */
export function TourActions({
  saved,
  onToggleSave,
  onShare,
  onGpx,
  onWatch,
  sacUrl,
  onAskGuide,
  guideReady,
}: {
  saved: boolean;
  onToggleSave: () => void;
  onShare: () => void;
  onGpx?: () => void;
  /** Only when logged in (garmin-session.ts). */
  onWatch?: () => void;
  sacUrl?: string | null;
  onAskGuide?: () => void;
  guideReady?: boolean;
}) {
  return (
    <div className="flex gap-2 px-4 pb-5 pt-4">
      <Action
        icon={<Heart size={20} strokeWidth={2.2} className={cx(saved && 'fill-rose-500 text-rose-500')} aria-hidden />}
        label="Favorite"
        onClick={onToggleSave}
        pressed={saved}
        title={saved ? 'Remove from favorites' : 'Add to favorites'}
      />
      <Action icon={<Share size={20} strokeWidth={2.2} aria-hidden />} label="Share" onClick={onShare} />
      {onGpx ? <Action icon={<Download size={20} strokeWidth={2.2} aria-hidden />} label="GPX" onClick={onGpx} /> : null}
      {onWatch ? <Action icon={<Watch size={20} strokeWidth={2.2} aria-hidden />} label="Watch" onClick={onWatch} title="Send to your Garmin watch" /> : null}
      {sacUrl ? (
        <Action icon={<ExternalLink size={20} strokeWidth={2.2} aria-hidden />} label="SAC" title="SAC tour portal" href={sacUrl} />
      ) : null}
      {onAskGuide ? (
        <Action
          icon={<Sparkles size={20} strokeWidth={2.2} aria-hidden />}
          label="AI guide"
          onClick={onAskGuide}
          emphasis
          disabled={!guideReady}
          title={guideReady ? undefined : 'Available once the route and weather have loaded'}
        />
      ) : null}
    </div>
  );
}

export default function TourDetailPanel({
  info,
  entry,
  detailState,
  track,
  risk,
  regionName,
  region,
  bulletin,
  bulletinState,
  bulletinStale,
  verdictLoading,
  liveNote,
  onRetryLive,
  dayOption,
  weatherState,
  weatherDay,
  weatherFlags,
  snowState,
  tourSnow,
  snowStations,
  powder,
  saved,
  onToggleSave,
  onShare,
  onGpx,
  onWatch,
  guideAvailable,
  guideReady,
  onAskGuide,
  onClose,
  notFound,
  indexState,
  onRetryIndex,
  routes,
  ratings,
  upTo,
  carefulTo,
  onSelectRoute,
  cut,
  onCutChange,
  suggestion = null,
  dayCovered = false,
  noBulletinDay = null,
  joins = EMPTY_JOINS,
  snowStart = null,
  higher = EMPTY_HIGHER,
}: {
  info: DetailHeaderInfo | null;
  entry: TourIndexEntry | null;
  detailState: AsyncState<TourDetail>;
  track: TrackRisk | null;
  risk: TourRisk | null;
  regionName: string;
  region: RegionBulletin | null;
  bulletin: BulletinSummary | null;
  bulletinState: 'loading' | 'ok' | 'error';
  /** The bulletin on screen is not the current one (refresh failed, a newer one exists, or it expired). */
  bulletinStale: boolean;
  /** The verdict is still being worked out (bulletin, route file or index loading, or bulletin catching up). */
  verdictLoading: boolean;
  /** Outdated bulletin, failed refresh or a day the bulletin doesn't cover. */
  liveNote: LiveNote | null;
  onRetryLive: () => void;
  dayOption: DayOption;
  weatherState: AsyncState<WeatherForecast>;
  weatherDay: DayWeather | null;
  weatherFlags: ConditionFlag[];
  snowState: AsyncState<SnowReport>;
  /** Snow at this tour from the nearest SLF stations (the same estimate as the list); null = none in reach. */
  tourSnow: TourSnow | null;
  /** The route file's nearby stations (nearest first) plus the estimate's: flags and station list. */
  snowStations: SnowStation[];
  /** Snow-quality estimate (today, never part of the verdict). */
  powder: PowderEstimate | null;
  saved: boolean;
  onToggleSave: () => void;
  onShare: () => void;
  onGpx: () => void;
  /** Send to the Garmin watch; undefined when not logged in. */
  onWatch?: () => void;
  guideAvailable: boolean;
  /** The route's verdict and the day's weather are in: the guide gets the full picture. */
  guideReady: boolean;
  onAskGuide: () => void;
  onClose: () => void;
  notFound: boolean;
  indexState: 'loading' | 'ok' | 'error';
  onRetryIndex: () => void;
  /** All routes to this summit (the open one included); a switcher shows when there is more than one. */
  routes: TourIndexEntry[];
  ratings: Record<string, RiskClass>;
  /** Tours that are Be careful only up to a height (m): tour id → height. */
  upTo: Record<string, number>;
  /** The same for the open tour, from its track once that is in. */
  carefulTo: number | null;
  onSelectRoute: (id: string) => void;
  /** Your own turnaround on this tour (null = the full tour). */
  cut: DetailCut | null;
  onCutChange: (turn: number | null) => void;
  /** One-tap "turn around before the red part" (src/lib/trim.ts suggestTurn), for the full route; null = none. */
  suggestion?: TurnSuggestion | null;
  /** The bulletin speaks for the picked day (SkitourApp dayCovered); without it no suggestion is offered. */
  dayCovered?: boolean;
  /** A later day the SLF bulletin doesn't cover yet ("tomorrow", "Fri 18 Dec"): no verdict. null = covered. */
  noBulletinDay?: string | null;
  /** A section's joined tours (detail.joins through the index): "Routes this section joins", each with its own mark. */
  joins?: readonly TourIndexEntry[];
  /** Little snow at the start (src/lib/snow-start.ts, from the snow map's depth grid); null = no card. */
  snowStart?: SnowStart | null;
  /** Other routes to this summit that start higher with snow (tours only). */
  higher?: readonly HigherStart[];
}) {
  const detail = detailState.data;
  const [editing, setEditing] = useState(false);
  // Another tour, or a day without a verdict: leave the editor.
  useEffect(() => setEditing(false), [info?.id, noBulletinDay]);
  const section = entry?.x === 1 || isSectionId(info?.id);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const infoId = info?.id;
  // Opening a tour removes the row/result that had focus: move focus to the title instead of <body>.
  useEffect(() => {
    if (!infoId) return;
    const a = document.activeElement;
    if (!a || a === document.body) titleRef.current?.focus({ preventScroll: true });
  }, [infoId]);

  const bands: ProfileBand[] = useMemo(() => {
    const out: ProfileBand[] = [];
    if (!detail) return out;
    let lo = Infinity;
    let hi = -Infinity;
    for (const e of detail.el) {
      if (e < lo) lo = e;
      if (e > hi) hi = e;
    }
    const inRange = (el: number) => el > lo - 50 && el < hi + 50;
    for (const p of coreProblems(region)) {
      const name = PROBLEM_LABEL[p.type] ?? p.type;
      if (p.lo != null && inRange(p.lo)) out.push({ el: p.lo, label: `${name}: above ${p.lo} m` });
      if (p.hi != null && inRange(p.hi)) out.push({ el: p.hi, label: `${name}: below ${p.hi} m` });
    }
    return out;
  }, [region, detail]);

  const buildStations: BuildStations = detail
    ? (detail.stations?.length ?? 0) > 0
      ? 'some'
      : 'none'
    : detailState.loading
      ? 'loading'
      : 'unknown';

  if (notFound) {
    return (
      <div className="px-5 pb-6 pt-2">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-[22px] font-semibold">{section ? 'Route not found' : 'Tour not found'}</h2>
          <CloseButton onClose={onClose} />
        </div>
        <p className="text-[15px] text-slate-600">
          {section
            ? 'This link points to a route section that isn’t on the current map.'
            : 'This link points to a tour that isn’t in the current list.'}
        </p>
      </div>
    );
  }

  if (!info) {
    // Nothing to show yet. Once the route file failed (and the index can't name the tour), say so instead of
    // loading forever.
    if (detailState.error && indexState !== 'loading') {
      return (
        <div className="px-5 pb-6 pt-2">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-[22px] font-semibold">Tour didn’t load</h2>
            <CloseButton onClose={onClose} />
          </div>
          <Quiet
            action={
              <RetryButton
                onClick={() => {
                  detailState.reload();
                  if (indexState === 'error') onRetryIndex();
                }}
              />
            }
          >
            Check the connection and try again.
          </Quiet>
        </div>
      );
    }
    return (
      <div className="space-y-3 px-5 pb-6 pt-2" aria-label="Loading tour">
        <div className="flex items-start justify-between">
          <SkeletonLine className="h-7 w-2/3" />
          <CloseButton onClose={onClose} />
        </div>
        <SkeletonLine className="h-4 w-1/2" />
        <SkeletonLine className="h-40 w-full rounded-3xl" />
      </div>
    );
  }

  return (
    <article aria-labelledby="tour-title" className="animate-fade-in pb-2">
      {/* Header */}
      <header className="px-5 pt-1">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2
              id="tour-title"
              ref={titleRef}
              tabIndex={-1}
              className="text-[26px] font-semibold leading-[1.1] tracking-[-0.022em] text-slate-900 outline-none focus-visible:outline-none"
            >
              {info.name}
              {/* A section's name is the nearest SAC summit, not its own top: no height after it. */}
              {section ? null : (
                <>
                  {' '}
                  <span className="tabular whitespace-nowrap text-[20px] font-normal tracking-normal text-slate-400">
                    {fmtM(info.summitEl)}
                  </span>
                </>
              )}
            </h2>
            <p className="mt-1 text-[15px] text-slate-600">{headerRouteText(info, section, detail)}</p>
            <p className="mt-1 pb-4 text-[14px] text-slate-500 tabular">
              <span aria-hidden>{headerMeta(info, regionName, section)}</span>
              <span className="sr-only">{headerMetaSpoken(info, regionName, section)}</span>
            </p>
          </div>
          <CloseButton onClose={onClose} />
        </div>
      </header>

      {routes.length > 1 ? (
        <RouteSwitcher summit={info.name} routes={routes} selectedId={info.id} ratings={ratings} upTo={upTo} onSelect={onSelectRoute} />
      ) : null}

      {liveNote ? <LiveNoteLine note={liveNote} onRetry={onRetryLive} className="mx-5 mb-3" /> : null}

      {/* Verdict + profile */}
      {verdictLoading ? (
        <div className="mx-4 space-y-3 rounded-[26px] bg-slate-900/[0.04] p-4" role="status" aria-label="Working out the verdict">
          <SkeletonLine className="h-8 w-40" />
          <SkeletonLine className="h-4 w-56" />
          <SkeletonLine className="h-36 w-full rounded-2xl" />
        </div>
      ) : (
        <VerdictCard
          risk={risk}
          detail={detail}
          track={track}
          bands={bands}
          detailLoading={detailState.loading}
          bulletin={bulletin}
          bulletinStale={bulletinStale}
          cut={cut}
          section={section}
          editing={editing && !!detail && !noBulletinDay}
          onEditing={setEditing}
          onCut={onCutChange}
          suggestion={suggestion}
          upTo={carefulTo}
          dayCovered={dayCovered}
          noBulletinDay={noBulletinDay}
          bulletinState={bulletinState}
          indexState={indexState}
          onRetryLive={onRetryLive}
          onRetryIndex={onRetryIndex}
        />
      )}
      {detailState.error && !detail ? (
        <div className="mx-5 mt-3">
          <Quiet action={<RetryButton onClick={detailState.reload} />}>The route details couldn’t load.</Quiet>
        </div>
      ) : null}

      {section && joins.length ? <JoinsBlock joins={joins} ratings={ratings} upTo={upTo} onSelect={onSelectRoute} /> : null}

      {snowStart ? (
        <SnowStartCard
          snowStart={snowStart}
          section={section}
          descent={!section && !!detail && isDescentTrack(info.route, detail)}
          higher={section ? EMPTY_HIGHER : higher}
          ratings={ratings}
          upTo={upTo}
          onSelectRoute={onSelectRoute}
          laterDay={dayOption.offset > 0 ? dayOption.long : null}
        />
      ) : null}

      <TourActions
        saved={saved}
        onToggleSave={onToggleSave}
        onShare={onShare}
        onGpx={detail ? onGpx : undefined}
        onWatch={detail ? onWatch : undefined}
        sacUrl={detail?.sacUrl}
        onAskGuide={guideAvailable ? onAskGuide : undefined}
        guideReady={guideReady}
      />

      {detail ? <TerrainSection detail={detail} entry={entry} region={region} track={track} /> : null}

      <WeatherSection
        state={weatherState}
        day={weatherDay}
        dayOption={dayOption}
        flags={weatherFlags}
        elevation={info.summitEl}
        // the forecast point is the end the section is oriented to, not always its highest point (the header's span)
        where={section ? 'At the upper end of this section' : 'At the summit'}
      />

      <TourSnowSection
        state={snowState}
        snow={tourSnow}
        stations={snowStations}
        buildStations={buildStations}
        powder={powder}
        // No verdict (no bulletin, not rateable, a section) counts as Not today here: no word about powder without one.
        // A red station or weather flag, or ≥ 40 cm of new snow, does the same (powderCaution).
        weatherFlags={weatherFlags}
        verdictRed={
          verdictLoading || cut?.pending
            ? null
            : !risk ||
              risk.cls === 'red' ||
              risk.cls === 'unknown' ||
              (!!cut && (!cut.rating || cut.rating.risk.cls === 'red' || cut.rating.risk.cls === 'unknown'))
        }
        forecastDays={weatherState.data?.days ?? null}
        dayOption={dayOption}
        section={section}
      />

      <BulletinSection
        region={region}
        regionName={regionName}
        validTo={bulletin?.validTo}
        state={bulletinSectionState(bulletinState, !!bulletin, !!region)}
        onRetry={onRetryLive}
      />

      {detail && detail.wz.length > 0 ? (
        <div className="mx-5 mb-5 flex gap-3 rounded-2xl bg-slate-900/[0.04] p-4">
          <PawPrint size={20} className="mt-0.5 shrink-0 text-slate-600" aria-hidden />
          <div className="text-[14px] leading-relaxed text-slate-700">
            <div className="font-semibold text-slate-900">Wildlife rest zone</div>
            The route crosses {detail.wz.join(', ')}. Stay on the marked route and respect closures; animals
            need their energy in winter.
          </div>
        </div>
      ) : null}

      <footer className="border-t border-slate-900/[0.06] px-5 pb-4 pt-4 text-[12px] leading-relaxed text-slate-500">
        Decision aid based on the SLF bulletin and terrain data — not a guarantee. Always check the official
        bulletin and judge conditions on site.
        {bulletin?.publicationTime ? (
          <span className="block pt-1">Bulletin published {fmtRelativeDayTime(bulletin.publicationTime)}. Emergency: REGA 1414.</span>
        ) : (
          <span className="block pt-1">Emergency: REGA 1414.</span>
        )}
      </footer>
    </article>
  );
}

function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      onClick={onClose}
      aria-label="Close tour"
      className="-mr-2 -mt-1 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-500"
    >
      <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-slate-900/[0.06]">
        <X size={18} strokeWidth={2.4} />
      </span>
    </button>
  );
}
