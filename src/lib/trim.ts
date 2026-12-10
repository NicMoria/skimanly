import { rateTrack } from './risk';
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
    range,
    risk,
    track: { risk, samples, core },
    km: Math.round((detail.d[i1] - detail.d[i0]) / 100) / 10,
    gain: Math.round(gain / 10) * 10,
    top: Math.round(detail.el[i1]),
  };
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
