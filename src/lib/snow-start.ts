/**
 * Snow at the start of a route, and routes to the same summit that start higher with snow.
 *
 * Pure and isomorphic. Display only: nothing here is ever an input to rateTour, rateTrack, rateCut, /api/ratings, the
 * list, the filters, the per-tour snow estimate or the guide. There is deliberately no "start later" on the same route
 * (see trim.ts): a higher start is always another route, rated in full on its own. Alternatives keep the same-summit
 * group's order (easiest first) and are never sorted or labelled by verdict.
 *
 * The snow comes from the snow map's depth grid through a sampler `cmAt` the caller builds (this module imports no
 * map code). Only a depth grid corrected by stations and at most 12 h old is used (`usableDepthGrid`). Depths are
 * compared and shown rounded to the cm, as the snow map rounds them for its colours. A point with no value is never
 * read as snow; where no value covers SKIS_ON_WINDOW_M or more of the way up (on a short track: half of it or more),
 * the card makes no claim about the rest.
 */
import { THIN_SNOW_CM } from './conditions';
import { fmtM } from './format';
import type { SnowMapGrid, TourDetail, TourIndexEntry } from './types';

/** Snow depth (cm) at a point, or null where there is no value (outside the grid, no data, no model value). */
export type CmAt = (lon: number, lat: number) => number | null;

/** Skis on from this depth (cm): the station flags' thin-snow line. */
export const SKI_MIN_CM = THIN_SNOW_CM;
/** Under this depth (cm) at the start: "Hardly any snow". */
export const BARE_CM = 10;
/** Snow counts as "from here" only when the next 300 m of the track (up to the top) all have it. */
export const SKIS_ON_WINDOW_M = 300;
/** An alternative must start, and reach its lowest point, at least this much higher (m). */
export const HIGHER_START_M = 200;
/** At most this many alternatives. */
export const MAX_HIGHER = 3;
/**
 * An SAC route whose stated gain is this much (m) more than its track climbs from its first sample to the top: the
 * track starts above where the route starts (partial geometry in the source), so its first sample is not a start.
 */
export const MISSING_CLIMB_M = 150;
/** A descent's first sample is the bottom of its run only within this much (m) of the track's lowest point. */
export const DESCENT_LOW_END_M = 100;
/** A depth grid older than this (from its analysis time) is not used. */
export const GRID_MAX_AGE_MS = 12 * 3600e3;
/** A grid time up to this far in the future (clock skew) is still used. */
const GRID_MAX_AHEAD_MS = 3600e3;

/**
 * True only for a depth grid that is corrected by stations (`stations` > 0; a model-only grid is hidden) and whose
 * analysis time is at most 12 h old (and at most 1 h in the future).
 */
export function usableDepthGrid(
  grid: Pick<SnowMapGrid, 'layer' | 'stations' | 'from' | 'to'> | null | undefined,
  now: number,
): boolean {
  if (!grid || grid.layer !== 'depth') return false;
  if (!((grid.stations ?? 0) > 0)) return false;
  const t = Date.parse(grid.to || grid.from);
  if (!Number.isFinite(t)) return false;
  const age = now - t;
  return age >= -GRID_MAX_AHEAD_MS && age <= GRID_MAX_AGE_MS;
}

export interface SnowStart {
  startCm: number; // depth at the start (cm), under SKI_MIN_CM once rounded
  startEl: number; // start elevation (m)
  on: number | null; // sample index where the snow starts (SKIS_ON_WINDOW_M of snow from there), null = not before the top
  onEl: number | null; // elevation there (m)
  onM: number | null; // distance from the start (m)
  climbM: number | null; // climb from the start (m, ≥ 0)
  /** Track length from the start to the top (m): on a short track the snow line is given in metres, not "the first km". */
  topM?: number;
  /**
   * What the snow line alone would overstate:
   *  'nodata' — no value for SKIS_ON_WINDOW_M or more before any snow line: no claim about the way up (on is null);
   *  'top'    — snow only in the last stretch (under SKIS_ON_WINDOW_M) before the top (on is null);
   *  'again'  — SKIS_ON_WINDOW_M or more of little snow between the snow line and the top;
   *  'gap'    — SKIS_ON_WINDOW_M or more with no value between the snow line and the top (outside Switzerland).
   */
  rest?: 'nodata' | 'top' | 'again' | 'gap' | null;
}

type Track = Pick<TourDetail, 'lat' | 'lon' | 'el' | 'd' | 'summit'>;

/** Index of the summit sample (the goal), else the last sample. */
function topIndex(t: Pick<TourDetail, 'lat' | 'lon' | 'summit'>): number {
  const n = t.lat.length;
  const s = t.summit;
  if (s) {
    for (let i = 0; i < n; i++) if (t.lat[i] === s.lat && t.lon[i] === s.lon) return i;
  }
  return n - 1;
}

/** Metres the track climbs from its first sample to its top (sum of the rises). */
function climbToTop(t: Pick<TourDetail, 'lat' | 'lon' | 'el' | 'summit'>): number {
  const top = topIndex(t);
  let up = 0;
  for (let i = 1; i <= top; i++) if (t.el[i] > t.el[i - 1]) up += t.el[i] - t.el[i - 1];
  return up;
}

/** cmAt with anything but a finite number read as "no value". */
function sample(cmAt: CmAt, lon: number, lat: number): number | null {
  const v = cmAt(lon, lat);
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** Skis on: ≥ 30 cm as the snow map shows it (rounded to the cm). No value is never snow. */
const snowy = (cm: number | null): boolean => cm != null && Math.round(cm) >= SKI_MIN_CM;

/**
 * Where the snow starts on a route whose start has little snow. null when the start has a usable depth (≥ 30 cm) or
 * no value at all, and when the summit is the first sample (a track stored top first: there is no way up from it to
 * speak of). Samples after the summit are ignored. The snow starts at the first sample from which a full
 * SKIS_ON_WINDOW_M of track (within the climb to the top) all has snow; a sample with no value never has snow, and
 * SKIS_ON_WINDOW_M or more of them before that point (on a track under twice that to the top: half of the way up or
 * more) leave the snow line unknown ('nodata'), so "all the way up" is never said from the start alone.
 */
export function snowAtStart(detail: Track, cmAt: CmAt): SnowStart | null {
  const n = detail.lat.length;
  if (!n) return null;
  const startCm = sample(cmAt, detail.lon[0], detail.lat[0]);
  if (startCm == null || snowy(startCm)) return null;
  const top = topIndex(detail);
  if (top === 0) return null;
  const { d } = detail;
  const cm: (number | null)[] = [startCm];
  for (let i = 1; i <= top; i++) cm.push(sample(cmAt, detail.lon[i], detail.lat[i]));
  const startEl = detail.el[0];
  const topM = d[top] - d[0];
  const none = { startCm, startEl, on: null, onEl: null, onM: null, climbM: null, topM };
  let on: number | null = null;
  for (let i = 1; i <= top && on == null; i++) {
    // a full window: a snowy patch in the last < 300 m before the top is not "snow from here"
    if (d[top] - d[i] < SKIS_ON_WINDOW_M) break;
    let ok = true;
    for (let j = i; j <= top && d[j] - d[i] <= SKIS_ON_WINDOW_M; j++) {
      if (!snowy(cm[j])) {
        ok = false;
        break;
      }
    }
    if (ok) on = i;
  }
  // no value (outside the grid's Swiss mask, no model value) and thin snow, before and after the snow line
  let unknownBefore = 0;
  let unknownAfter = 0;
  let thinAfter = 0;
  for (let i = 0; i < top; i++) {
    const ds = d[i + 1] - d[i];
    if (cm[i] == null) {
      if (on == null || i < on) unknownBefore += ds;
      else unknownAfter += ds;
    } else if (on != null && i >= on && !snowy(cm[i])) thinAfter += ds;
  }
  // too much unknown before it: the snow could start anywhere in there, so no line and no "little snow" claim. On a
  // short track no gap reaches 300 m: there half of the way up without a value is already too much.
  if (unknownBefore >= Math.min(SKIS_ON_WINDOW_M, topM / 2)) return { ...none, rest: 'nodata' };
  if (on == null) {
    // snow only near the top: the last samples before it, over some distance
    let k = top;
    while (k > 0 && snowy(cm[k])) k--;
    const tail = k < top && d[top] - d[k + 1] > 0;
    return { ...none, rest: tail ? 'top' : null };
  }
  return {
    startCm,
    startEl,
    on,
    onEl: detail.el[on],
    onM: d[on] - d[0],
    climbM: Math.max(0, detail.el[on] - startEl),
    topM,
    rest: thinAfter >= SKIS_ON_WINDOW_M ? 'again' : unknownAfter >= SKIS_ON_WINDOW_M ? 'gap' : null,
  };
}

const HUT_RE =
  /(h[üu]tte|huette|cabane|capanna|chamanna|chamonna|chamona|camona|camanna|rifugio|refuge|bivacco|biwak|bivouac|\bhut\b|berghaus|skihaus)/i;
/** The head of a route text: before the first path word or comma ("Von der Lidernenhütte über …" → "Von der Lidernenhütte "). */
const ROUTE_HEAD_CUT = /(?<!\p{L})(?:über|via|par|per|durch|nach|mit)(?!\p{L})|,/iu;
const GENERIC_LABELS = new Set(['', 'Start', 'Low end']);
/** "Abfahrt …", "Direktabfahrt …", "Direkte N-Abfahrt …", "Säntisabfahrt …", "Descente …", "Discesa …". */
const DESCENT_RE = /^\s*(?:\S+\s+)?\S*abfahrt|^\s*(?:descente|discesa)(?!\p{L})/iu;

/**
 * An SAC descent by its route text ("Abfahrt nach Vilters"). Nearly all of their tracks run up from where the run
 * ends; a few start at the top or climb first, so the card's wording goes by `isDescentTrack`. By the text alone (the
 * cautious side) it never offers or is offered as a higher start.
 */
export function isDescentRoute(route: string | null | undefined): boolean {
  return DESCENT_RE.test(route ?? '');
}

/**
 * An SAC descent (`isDescentRoute`) whose track does run up from the bottom of the run: it climbs from its first sample
 * to its top, and that first sample is within DESCENT_LOW_END_M of the track's lowest point. Only then does the card
 * speak of "the low end" and "snow down to"; a descent track that starts at its high end (st-2168 "Abfahrt vom
 * Gemsstock") or climbs to a summit before its run (st-1046, st-1121) keeps "at the start".
 */
export function isDescentTrack(
  route: string | null | undefined,
  track: Pick<TourDetail, 'lat' | 'lon' | 'el' | 'summit'>,
): boolean {
  if (!isDescentRoute(route) || !track.el.length) return false;
  const top = topIndex(track);
  const { el } = track;
  if (!(top > 0 && el[0] < el[top])) return false;
  let lo = el[0];
  for (const e of el) if (e < lo) lo = e;
  return el[0] - lo <= DESCENT_LOW_END_M;
}

/**
 * The route starts at a hut (or a bivouac, Berghaus, Skihaus): from the start label, or, when the label says nothing
 * ('', 'Start', 'Low end'), from the head of the route text, or all of it for a descent (its track starts where the
 * run ends: "Abfahrt … zur Lämmerenhütte"). A label naming a hut among alternatives counts.
 */
export function isHutStart(startLabel: string, route: string): boolean {
  const label = (startLabel ?? '').trim();
  if (!GENERIC_LABELS.has(label)) return HUT_RE.test(label);
  const r = route ?? '';
  if (isDescentRoute(r)) return HUT_RE.test(r);
  const head = r.split(ROUTE_HEAD_CUT)[0] ?? '';
  return HUT_RE.test(head);
}

export interface HigherStart {
  id: string;
  name: string; // route text, else the summit name
  grade: string; // SAC grade ("" if none)
  startEl: number; // its start elevation (m)
  higherM: number; // how much higher it starts than the open route (m)
}

/**
 * A route whose first sample is not where it starts, so "starts N m, M m higher" would leave out the way there and its
 * own verdict would cover only the rest: a track with its summit as the first sample; an SAC route whose stated gain is
 * MISSING_CLIMB_M or more above what its track climbs to the top (st-855 begins on the Hummel summit, st-866 on the
 * Wistätthore); a swisstopo line (no SAC grade, time or link) whose start has no name (st-8042: its first sample is
 * partway up another route).
 */
function startUnknown(u: TourIndexEntry, ud: TourDetail): boolean {
  if (topIndex(ud) === 0) return true;
  const sac = !!(u.d || u.t || ud.sacUrl);
  if (sac) return u.g - climbToTop(ud) >= MISSING_CLIMB_M;
  return GENERIC_LABELS.has((ud.start?.label ?? '').trim());
}

/**
 * Routes of the same-summit group (sameSummitRoutes, easiest first) that start at least 200 m higher, whose lowest
 * point is at least 200 m higher, that don't start at a hut, aren't descents and whose track begins where they start
 * (`startUnknown`), have ≥ 30 cm at their start and less than 300 m of thin or unknown snow on the way up. Group
 * order, at most 3. Never sorted by verdict: each is a separate route with its own full rating. None for a descent.
 */
export function higherStarts(
  entry: TourIndexEntry,
  detail: TourDetail,
  group: readonly TourIndexEntry[],
  groupDetails: readonly TourDetail[],
  cmAt: CmAt,
): HigherStart[] {
  const out: HigherStart[] = [];
  if (!detail.el.length || isDescentRoute(entry.r)) return out;
  const byId = new Map(groupDetails.map((g) => [g.id, g]));
  const start0 = detail.el[0];
  for (const u of group) {
    if (out.length >= MAX_HIGHER) break;
    if (u.id === entry.id || u.x === 1) continue;
    const ud = byId.get(u.id);
    if (!ud || !ud.el.length) continue;
    if (isDescentRoute(u.r) || isHutStart(ud.start?.label ?? '', u.r) || startUnknown(u, ud)) continue;
    const higherM = ud.el[0] - start0;
    if (!(higherM >= HIGHER_START_M && u.lo - entry.lo >= HIGHER_START_M)) continue;
    const startCm = sample(cmAt, ud.lon[0], ud.lat[0]);
    if (!snowy(startCm)) continue;
    const top = topIndex(ud);
    let thin = 0;
    for (let i = 0; i < top; i++) {
      if (!snowy(i === 0 ? startCm : sample(cmAt, ud.lon[i], ud.lat[i]))) thin += ud.d[i + 1] - ud.d[i];
    }
    if (thin >= SKIS_ON_WINDOW_M) continue;
    out.push({ id: u.id, name: u.r || u.n, grade: u.d, startEl: ud.el[0], higherM });
  }
  return out;
}

const round100 = (m: number) => Math.round(m / 100) * 100;
const halfKm = (m: number) => String(Math.round(m / 500) / 2);
/** A track under this (m, start to top) gives its snow line in metres: "within the first km" says nothing there. */
const SHORT_TRACK_M = 2000;

/**
 * The card's copy: a title and two or three lines. Sections and descents (`isDescentTrack`: a descent whose track runs
 * up from the bottom of the run) say "at the low end" instead of "at the start"; a descent's snow reaches "down to" a
 * height, and you may have to carry your skis below it. Depths are rounded to the cm before they are compared, as
 * shown ("≈ 10 cm" is never "Hardly any snow").
 */
export function snowStartText(s: SnowStart, section: boolean, descent = false): { title: string; lines: string[] } {
  const lowEnd = section || descent;
  const cm = Math.round(s.startCm);
  const title = `${cm < BARE_CM ? 'Hardly any snow' : 'Little snow'} ${lowEnd ? 'at the low end' : 'at the start'}`;
  const line1 = cm < 1 ? `Under 1 cm at ${fmtM(s.startEl)}.` : `≈ ${cm} cm at ${fmtM(s.startEl)}.`;
  if (s.rest === 'nodata') return { title, lines: [line1, 'No snow data for part of the way up.'] };
  if (s.on == null || s.onM == null || s.onEl == null || s.climbM == null) {
    return { title, lines: [line1, s.rest === 'top' ? 'Little snow almost to the top.' : 'Little snow all the way up.'] };
  }
  const firstKm = s.onM < 1000;
  const short = firstKm && s.topM != null && s.topM < SHORT_TRACK_M;
  const metres = `${Math.max(100, round100(s.onM))} m`;
  let line2: string;
  if (descent) {
    const at = firstKm ? (short ? '' : 'within 1 km of the low end') : `≈ ${halfKm(s.onM)} km from the low end`;
    line2 =
      s.climbM >= 100
        ? `Snow down to about ${fmtM(round100(s.onEl))}${at ? `, ${at}` : ''}.`
        : short
          ? `Snow down to ≈ ${metres} from the low end.`
          : `Snow down to ${at}.`;
    line2 += ' Below that you may have to carry your skis.';
  } else {
    const at = firstKm ? (short ? '' : 'within the first km') : `≈ ${halfKm(s.onM)} km in`;
    line2 =
      s.climbM >= 100
        ? `Snow from about ${fmtM(round100(s.onEl))}${at ? `, ${at}` : ''}.`
        : short
          ? `Snow from ≈ ${metres} in.`
          : firstKm
            ? 'Snow within the first km.'
            : `Snow from ${at}.`;
    line2 += ' You may have to carry your skis until then.';
  }
  const lines = [line1, line2];
  if (s.rest === 'again') lines.push(descent ? 'Little snow again higher up.' : 'Little snow again further on.');
  else if (s.rest === 'gap') lines.push('No snow data for part of the way.');
  return { title, lines };
}
