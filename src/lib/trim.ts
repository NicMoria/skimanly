import { gradeSlopeCap, hasLevel, rateTrack, redAbove } from './risk';
import { isSectionId } from './section';
import type { BulletinSummary, RiskClass, TourDetail, TourRisk, TrackRisk } from './types';

/**
 * Your own version of a tour: turn around before the top ("leave out the final peak").
 * `b` = where you turn around, in metres along the track (TourDetail.d), so it survives a rebuild that resamples
 * the track. There is deliberately no "start later": you walk (or ski back down) the part below any later start,
 * so leaving it out of the rating would hide terrain you still travel.
 */
export interface RouteCut {
  b?: number;
}

/** The travelled part is never shorter than this (a one-point "route" could hide the terrain it stands on). */
export const MIN_CUT_M = 300;
/** The rating looks this far past the turnaround: the slope right above where you turn still counts. */
export const TURN_PAD_M = 60;

/** Nearest sample index to a distance along the track. */
export function indexAt(d: readonly number[], m: number): number {
  const n = d.length;
  if (!n) return 0;
  let lo = 0;
  let hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (d[mid] < m) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(d[lo - 1] - m) <= Math.abs(d[lo] - m)) lo -= 1;
  return Math.max(0, Math.min(n - 1, lo));
}

/**
 * Travelled sample range [0, i1] of a cut on this track (always from the tour's start), at least MIN_CUT_M long,
 * or null when the cut is the whole tour (or the track is too short to cut).
 */
export function cutRange(detail: Pick<TourDetail, 'd'>, cut: RouteCut | null | undefined): [number, number] | null {
  if (!cut || !Number.isFinite(cut.b)) return null;
  const d = detail.d;
  const n = d.length;
  if (n < 3) return null;
  if (!(d[n - 1] > MIN_CUT_M)) return null;
  const i1 = clampTurn(d, indexAt(d, cut.b as number));
  return i1 >= n - 1 ? null : [0, i1];
}

/** A turnaround sample as a cut, for storing (null = the full tour). */
export function cutFromTurn(detail: Pick<TourDetail, 'd'>, i1: number): RouteCut | null {
  const n = detail.d.length;
  if (!(i1 >= 0) || i1 >= n - 1) return null;
  return { b: Math.round(detail.d[i1]) };
}

/**
 * The part that is rated: the travelled range plus one sample before the start and TURN_PAD_M past the turnaround
 * (at least one sample), so both ends weigh as much as any other point and the slope just above the turnaround
 * counts. Returns the slice bounds.
 */
export function ratedRange(detail: Pick<TourDetail, 'd'>, range: [number, number]): [number, number] {
  const d = detail.d;
  const n = d.length;
  const [i0, i1] = range;
  const p0 = Math.max(0, i0 - 1);
  let p1 = Math.min(n - 1, i1 + 1);
  while (p1 < n - 1 && d[p1 + 1] - d[i1] <= TURN_PAD_M) p1++;
  return [p0, p1];
}

/** A TourDetail holding only samples [p0, p1]; the top of the slice (where you turn) is its summit. */
export function sliceDetail(detail: TourDetail, p0: number, p1: number, top: number): TourDetail {
  const s = <T>(arr: readonly T[] | undefined): T[] => (arr ? arr.slice(p0, p1 + 1) : []);
  const d0 = detail.d[p0] ?? 0;
  const el = s(detail.el);
  return {
    ...detail,
    lat: s(detail.lat),
    lon: s(detail.lon),
    el,
    d: s(detail.d).map((v) => v - d0),
    asp: s(detail.asp),
    sc: s(detail.sc),
    nc: s(detail.nc),
    ...(detail.up ? { up: s(detail.up) } : {}),
    ...(detail.up100 ? { up100: s(detail.up100) } : {}),
    ri: s(detail.ri),
    start: { ...detail.start, lat: detail.lat[p0], lon: detail.lon[p0], el: detail.el[p0] },
    summit: { ...detail.summit, lat: detail.lat[top], lon: detail.lon[top], el: detail.el[top] },
  };
}

export interface CutRating {
  /** Travelled sample range [i0, i1] on the full track. */
  range: [number, number];
  /** Verdict for the travelled part (never better than its own data: see rateCut). */
  risk: TourRisk;
  /** Full-track-length arrays: the travelled part rated, everything else 'unknown' (drawn grey). */
  track: TrackRisk;
  km: number; // travelled distance
  gain: number; // climb on the travelled part (sum of rises, m)
  top: number; // elevation where you turn around (m)
}

/**
 * Rates your version of the tour with the same engine and the same bulletin as the full tour.
 *
 * Safety rules on top of rateTrack (each can only make the verdict more cautious):
 *  - never shorter than MIN_CUT_M; both ends padded (see ratedRange) so the end points can't weigh less;
 *  - the region where you turn is the route's "summit" region (its bulletin and coverage apply);
 *  - any travelled point the bulletin doesn't cover (outside the SLF area / region without a bulletin) means no
 *    verdict instead of Favourable, exactly as for a full route.
 */
export function rateCut(
  detail: TourDetail,
  cut: RouteCut | null | undefined,
  regions: string[],
  bulletin: BulletinSummary | null,
): CutRating | null {
  return rateCutParts(detail, cut, regions, bulletin)?.rating ?? null;
}

/** rateCut, plus the classes of every rated sample (padding included) and the rated slice bounds. */
function rateCutParts(
  detail: TourDetail,
  cut: RouteCut | null | undefined,
  regions: string[],
  bulletin: BulletinSummary | null,
): { rating: CutRating; rated: RiskClass[]; p0: number; p1: number } | null {
  const range = cutRange(detail, cut);
  if (!range) return null;
  const [i0, i1] = range;
  const [p0, p1] = ratedRange(detail, range);
  const part = sliceDetail(detail, p0, p1, i1);
  const rated = rateTrack(part, regions, bulletin);

  const n = detail.lat.length;
  const samples = new Array<RiskClass>(n).fill('unknown');
  const core = new Array<boolean>(n).fill(false);
  let gap = false;
  for (let i = p0; i <= p1; i++) {
    const cls = rated.samples[i - p0] ?? 'unknown';
    if (cls === 'unknown') gap = true;
    if (i >= i0 && i <= i1) {
      samples[i] = cls;
      core[i] = rated.core[i - p0] ?? false;
    }
  }

  let risk = rated.risk;
  // Rule 1 for your part: green with a gap (terrain today's bulletin doesn't cover) is no verdict. As in the engine,
  // say why and drop the "fits today's level" line.
  if (gap && risk.cls === 'green')
    risk = {
      ...risk,
      cls: 'unknown',
      uncovered: true,
      reasons: [
        { severity: 'unknown', text: "Part of your route isn't covered by today's SLF bulletin — check the local avalanche bulletin." },
        ...risk.reasons.filter((r) => r.severity !== 'green'),
      ],
    };

  let gain = 0;
  for (let i = i0 + 1; i <= i1; i++) {
    const dz = detail.el[i] - detail.el[i - 1];
    if (dz > 0) gain += dz;
  }
  return {
    rating: {
      range,
      risk,
      track: { risk, samples, core },
      km: Math.round((detail.d[i1] - detail.d[i0]) / 100) / 10,
      gain: Math.round(gain / 10) * 10,
      top: Math.round(detail.el[i1]),
    },
    rated: rated.samples,
    p0,
    p1,
  };
}

// ─────────────── one-tap suggestion: turn around before the red part ───────────────

/**
 * The first try turns around this far (along the track) before the full route's first red sample. More than
 * TURN_PAD_M, so the slope just past the turnaround that the rating includes is still short of the red part.
 */
export const SUGGEST_BACK_M = 100;
/** Each further try turns around this much earlier. */
export const SUGGEST_STEP_M = 50;
/**
 * A suggestion must climb at least this much from the lowest point before the turnaround up to it; below that it
 * isn't worth suggesting, and the search gives up (further back is lower on almost every tour).
 */
export const SUGGEST_MIN_CLIMB_M = 200;
/** At most this many tries (2 km before the red part with the values above); after that it gives up. */
export const SUGGEST_MAX_TRIES = 39;
/**
 * Never at the foot of the red part: the turnaround and the slope just past it that the rating includes (its
 * padding) lie at least this much lower than where the red part starts. On a zig-zag skin track 100 m along the
 * track can be only a few metres lower, right in the red slope's runout.
 */
export const SUGGEST_MIN_DROP_M = 50;

export interface TurnSuggestion {
  /** Turnaround sample (travelled range [0, turn]): what the editor's onTurn takes. */
  turn: number;
  /** The shorter route's own rating: exactly what rateCut gives once the suggestion is used. */
  rating: CutRating;
  /** The full route's first red sample, counted from the start. */
  firstRed: number;
}

/**
 * One-tap "stop before the red part": the highest turnaround below the full route's first red sample whose own
 * rating (rateCut: same engine, regions and bulletin, same padding, gap and coverage rules as any cut) is
 * Favourable or Be careful. It is only a shorter route; the full tour's verdict never changes.
 *
 * - Only when the full route rates Not today or Be careful and has red samples (counted from the start).
 * - Search: turn around SUGGEST_BACK_M before the first red sample (the last sample at or before that distance),
 *   then SUGGEST_STEP_M further back each try, until a turnaround qualifies; give up (null) when it would climb
 *   less than SUGGEST_MIN_CLIMB_M, be shorter than MIN_CUT_M, or after SUGGEST_MAX_TRIES.
 * - A turnaround qualifies when its rating is green or orange (never red, never 'unknown' / no verdict), and no
 *   sample of its padded rated range is red: neither on the full route nor in the cut's own rating.
 * - And it is never at the foot of the red part (rules on top of the engine, which at level 2 ignores steep ground
 *   beside the track; each can only push the turnaround further back): the turnaround and its padding lie at least
 *   SUGGEST_MIN_DROP_M lower than the first red sample, and have no ground on or near the track (sc / nc, ≈75 m) as
 *   steep as the gentlest red sample of the full route.
 * - And never right below a slope that is red today (rule 5d): none within 100 m above it (up100, redAbove).
 * - Where part of the way has no danger level today, a cut that is "No verdict" but for the warning of rule 5d doesn't
 *   qualify either: a warning can't stand in for the missing level.
 * - Never for network sections (sn-*): only part of the way there is rated (src/lib/section.ts).
 * - The turnaround is stored as a cut (cutFromTurn) and rated from it, so using it gives exactly this rating.
 */
export function suggestTurn(
  detail: TourDetail,
  regions: string[],
  bulletin: BulletinSummary | null,
): TurnSuggestion | null {
  if (!bulletin || isSectionId(detail.id)) return null;
  const d = detail.d;
  const el = detail.el;
  const n = d?.length ?? 0;
  if (n < 3 || detail.lat?.length !== n || el?.length !== n) return null;
  const full = rateTrack(detail, regions, bulletin);
  if (full.risk.cls !== 'red' && full.risk.cls !== 'orange') return null;
  const firstRed = full.samples.indexOf('red');
  if (firstRed < 1) return null;
  // Slope class of the gentlest red sample, as the engine rated it (a graded route's mapped slope steeper than its
  // grade allows is rated at the grade's class, and that is the class its red reason names): ground this steep next
  // to the turnaround is the red slope (or as steep).
  const cap = gradeSlopeCap(detail.difficulty);
  let redSc = Infinity;
  for (let j = firstRed; j < n; j++)
    if (full.samples[j] === 'red') redSc = Math.min(redSc, Math.min(detail.sc?.[j] ?? 0, cap));
  const underRed = redAbove(detail, regions, bulletin);
  const leveled = hasLevel(detail, regions, bulletin);
  const steepAt = (j: number) => Math.max(detail.sc?.[j] ?? 0, detail.nc?.[j] ?? 0);

  let last = -1;
  for (let k = 0; k < SUGGEST_MAX_TRIES; k++) {
    const target = d[firstRed] - SUGGEST_BACK_M - k * SUGGEST_STEP_M;
    // the last sample at or before `target`: at least that far before the red part
    let i = indexAt(d, target);
    while (i > 0 && d[i] > target) i--;
    if (i === last) continue; // samples further apart than a step: already tried
    last = i;
    if (!(d[i] - d[0] >= MIN_CUT_M)) return null;
    let low = el[0];
    for (let j = 1; j <= i; j++) if (el[j] < low) low = el[j];
    if (!(el[i] - low >= SUGGEST_MIN_CLIMB_M)) return null;

    const parts = rateCutParts(detail, cutFromTurn(detail, i), regions, bulletin);
    if (!parts) return null;
    const { rating, rated, p1 } = parts;
    const cls = rating.risk.cls;
    const turn = rating.range[1];
    if (
      !(
        (cls === 'green' || cls === 'orange') &&
        turn < firstRed &&
        // firstRed is the full route's first red sample: nothing red on [0, p1] of the full route
        p1 < firstRed &&
        !rated.includes('red') &&
        !rating.track.samples.includes('red')
      )
    )
      continue;
    // Not at the foot of the red part: well below where it starts, and no ground as steep as it nearby.
    let top = -Infinity;
    let steep = 0;
    let under = false;
    for (let j = turn; j <= p1; j++) {
      if (underRed(j)) under = true;
      if (el[j] > top) top = el[j];
      steep = Math.max(steep, steepAt(j));
    }
    if (!(el[firstRed] - top >= SUGGEST_MIN_DROP_M) || steep >= redSc || under) continue;
    let gap = false;
    for (let j = 0; j <= p1 && !gap; j++) gap = !leveled(j);
    if (gap && cls === 'orange') {
      const without5d = rateCutParts({ ...detail, up: el.map(() => 0) }, cutFromTurn(detail, i), regions, bulletin);
      if (without5d?.rating.risk.cls === 'unknown') continue;
    }
    return { turn, rating, firstRed };
  }
  return null;
}

/** "Only the top is red": the suggested turnaround keeps at least this share of the climb from the start to the top. */
export const SUMMIT_ONLY_MIN_SHARE = 2 / 3;

/**
 * The height (m) up to which a Not today tour is Be careful, because only its top is red; null for every other tour.
 * It is the turnaround of suggestTurn, so the part below it is rated by the same engine, padding and foot-of-the-slope
 * rules included. Not from level 4 up (4 accidents: untested, so it stays Not today). It holds up to that height only: show it wherever the milder verdict shows. (Accidents, BACKTEST.md
 * section 8: up to the turnaround these tours do as well as Be careful tours, with the top included clearly worse.)
 */
export function carefulUpTo(
  detail: Pick<TourDetail, 'el'>,
  full: Pick<TourRisk, 'cls' | 'level'>,
  suggestion: TurnSuggestion | null,
): number | null {
  if (full.cls !== 'red' || full.level >= 4 || !suggestion) return null;
  const start = detail.el[0];
  let top = -Infinity;
  for (const e of detail.el) if (e > top) top = e;
  if (!(top > start)) return null;
  return (detail.el[suggestion.turn] - start) / (top - start) >= SUMMIT_ONLY_MIN_SHARE ? suggestion.rating.top : null;
}

/**
 * A copy of the track holding only the travelled part (for the GPX download): its end is labelled as your
 * turnaround (not the summit), and ascent / time are those of your part, not the full tour's.
 */
export function travelledDetail(detail: TourDetail, range: [number, number] | null): TourDetail {
  if (!range) return detail;
  const [i0, i1] = range;
  const part = sliceDetail(detail, i0, i1, i1);
  let gain = 0;
  for (let i = i0 + 1; i <= i1; i++) {
    const dz = detail.el[i] - detail.el[i - 1];
    if (dz > 0) gain += dz;
  }
  const top = Math.round(detail.el[i1]);
  return {
    ...part,
    route: [detail.route, turnaroundText(top)].filter(Boolean).join(', '),
    km: Math.round((detail.d[i1] - detail.d[i0]) / 100) / 10,
    gain: Math.round(gain / 10) * 10,
    time: '',
    summit: { ...part.summit, label: `Turn around (${top} m)` },
  };
}

/** "turn around at 2400 m": in the GPX title and file name of your part. */
export function turnaroundText(top: number): string {
  return `turn around at ${Math.round(top)} m`;
}

/** Earliest turnaround sample: the route is never shorter than MIN_CUT_M. */
export function minTurnIndex(d: readonly number[]): number {
  const n = d.length;
  let i = 0;
  while (i < n - 1 && d[i] - d[0] < MIN_CUT_M) i++;
  return i;
}

/** A turnaround moved by the editor, kept valid (at least MIN_CUT_M from the start, on the track). */
export function clampTurn(d: readonly number[], i1: number): number {
  const n = d.length;
  if (!n) return 0;
  // a track shorter than MIN_CUT_M can't be cut at all
  if (!(d[n - 1] - d[0] > MIN_CUT_M)) return n - 1;
  const b = Math.max(0, Math.min(n - 1, Math.round(Number.isFinite(i1) ? i1 : n - 1)));
  return Math.max(b, minTurnIndex(d));
}
