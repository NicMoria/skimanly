/**
 * Risk engine — SLF Graphical Reduction Method (GRM) style rules, see ARCHITECTURE.md "Risk engine".
 *
 * Pure, synchronous and isomorphic (browser + server). Rating ~3,000 tours takes a few milliseconds:
 * bulletins are compiled once per BulletinSummary object (WeakMap cache) into flat numeric structures.
 *
 * Terrain cell = (region, 100 m elevation band, aspect, slope class on track sc, slope class near track nc).
 * The SAC grade bounds how steep the route itself gets (gradeSlopeCap): where the mapped line touches steeper
 * terrain than the grade allows, the real track passes beside it — rated as steep terrain next to the route.
 *   - rateTour  works on the pre-aggregated fingerprint `f` of a TourIndexEntry.
 *   - rateTrack works on the densified track of a TourDetail; its `risk` is computed from
 *     fingerprintFromDetail(detail) through the very same code path, so the list (rateTour) and the
 *     detail view (rateTrack) always agree, and its per-sample colours use the same cell classifier.
 * Elevations are always evaluated at the 100 m band midpoint (band*100+50) in both paths.
 *
 * This is a decision aid, never a guarantee — the UI must show the disclaimer and link to the SLF bulletin.
 */
import {
  ASPECTS,
  type AvalancheProblem,
  type BulletinSummary,
  type DangerLevel,
  type DangerSubdivision,
  type ProblemType,
  type RegionBulletin,
  type RiskClass,
  type RiskReason,
  type TourDetail,
  type TourIndexEntry,
  type TourRisk,
  type TrackRisk,
} from './types';

// ─────────────────────────── labels & colours ───────────────────────────

export const RISK_COLORS: Record<RiskClass, string> = {
  green: '#16a34a',
  orange: '#f59e0b',
  red: '#e11d48',
  unknown: '#94a3b8',
};

export const RISK_LABEL: Record<RiskClass, string> = {
  green: 'Favourable',
  orange: 'Be careful',
  red: 'Not today',
  unknown: 'No verdict', // no bulletin for the area, or the route could not be rated
};

/** EAWS danger level colours. */
export const DANGER_COLORS: Record<DangerLevel, string> = {
  1: '#ccff66',
  2: '#ffff00',
  3: '#ff9900',
  4: '#ff0000',
  5: '#9102ff',
};

export const DANGER_LABEL: Record<DangerLevel, string> = {
  1: 'Low',
  2: 'Moderate',
  3: 'Considerable',
  4: 'High',
  5: 'Very high',
};

export const PROBLEM_LABEL: Record<ProblemType, string> = {
  new_snow: 'New snow',
  wind_slab: 'Wind slab',
  persistent_weak_layers: 'Persistent weak layers',
  wet_snow: 'Wet snow',
  gliding_snow: 'Gliding snow',
  cornices: 'Cornices',
  no_distinct_avalanche_problem: 'No distinct avalanche problem',
  favourable_situation: 'Favourable situation',
};

/** Human label for any problem type, including unknown ones passed through from the bulletin. */
export function problemLabel(type: string): string {
  const known = (PROBLEM_LABEL as Record<string, string>)[type];
  if (known) return known;
  const s = String(type || '').replace(/[_-]+/g, ' ').trim();
  return s ? s[0].toUpperCase() + s.slice(1) : 'Avalanche problem';
}

/** "3−" / "3" / "3+" (neutral and undefined subdivision → plain number). 0 → "–". */
export function formatLevel(level: DangerLevel | 0 | number, sub?: DangerSubdivision): string {
  if (!level) return '–';
  return `${level}${sub === 'minus' ? '−' : sub === 'plus' ? '+' : ''}`;
}

/** Severity order used for sorting: red > orange > unknown > green. */
export const RISK_RANK: Record<RiskClass, number> = { red: 3, orange: 2, unknown: 1, green: 0 };

// ─────────────────────────── thresholds (ARCHITECTURE.md rule 6) ───────────────────────────

/** Tour is red when at least this many metres of track are rated red. */
export const RED_METERS = 45;
/** Tour is orange when at least this many metres are rated orange (any red metres also make it orange). */
export const ORANGE_METERS = 30;
/**
 * Rule 5c: steep ground beside the route (kind 'beside') at effective level 1 doesn't make a tour "Be careful" up to
 * this many metres in total. The warning and the map colour stay.
 */
const BESIDE_METERS = 100;
/**
 * Rule 5d: a track under 35° right below ground from this slope class (35°) up, judged by the way that slope faces, is
 * exposed from effective level 2. From ABOVE_METERS of it the tour is "Be careful"; less is only said and drawn.
 */
const ABOVE_FROM_CLASS = 2;
const ABOVE_FROM_LE = 2;
const ABOVE_METERS = 100;
/**
 * Rule 6b: a tour whose only red metres are avoidable steps (TourDetail.st, at most two per tour), at most this many in
 * total, is orange instead of red. More than that is exposure one after another: red.
 */
export const STEP_METERS = 130;
/** Rounding slack (m) when comparing the step metres of `fs` with the red metres of `f` (each cell is rounded). */
const STEP_SLACK = 5;

const NEVER = 99;
const PROBLEM_ORDER: string[] = [
  'new_snow',
  'wind_slab',
  'persistent_weak_layers',
  'wet_snow',
  'gliding_snow',
  'cornices',
];
const ALL_ASPECTS = 0xff;
/**
 * No relief (from a "minus" level or for an avoidable step) where one of these applies: SLF's leaflet says to apply the
 * reduction method "defensively" for old snow, and that it does not really apply to wet and gliding snow.
 */
const NO_RELIEF = new Set(['persistent_weak_layers', 'wet_snow', 'gliding_snow']);

// ─────────────────────────── compiled bulletins ───────────────────────────

interface CRating {
  level: DangerLevel;
  subRank: number; // minus 0, neutral/undefined 1, plus 2
  sub?: DangerSubdivision;
  lo: number;
  hi: number;
  asp: number; // bitmask, ALL_ASPECTS if unrestricted
  period: string;
}

interface CProblem {
  type: string;
  lo: number;
  hi: number;
  asp: number;
  period: string;
  zone: boolean; // describes a danger zone (definesZone)
  level?: DangerLevel; // the problem's own danger level; undefined = the region's
}

interface CBulletin {
  key: string;
  ratings: CRating[];
  problems: CProblem[];
  maxLevel: DangerLevel;
  maxSub?: DangerSubdivision;
  /** Memoised cell results, keyed by packed (band, aspect, sc, nc). */
  cells: Map<number, CellResult>;
  /** Memoised zone mask → sorted problem types. */
  masks: Map<number, string[]>;
}

interface Compiled {
  byKey: Map<string, CBulletin | null>; // bulletin key → compiled
  byRegion: Map<string, CBulletin | null>; // region id → compiled
  tables: WeakMap<readonly string[], (CBulletin | null)[]>; // regions array → compiled per region index
}
const cache = new WeakMap<BulletinSummary, Compiled>();

function aspectMask(aspects: readonly string[] | undefined): number {
  if (!aspects || aspects.length === 0) return ALL_ASPECTS;
  let m = 0;
  for (const a of aspects) {
    const i = (ASPECTS as string[]).indexOf(a);
    if (i >= 0) m |= 1 << i;
  }
  return m === 0 ? ALL_ASPECTS : m;
}

function subRankOf(s: DangerSubdivision | undefined): number {
  return s === 'plus' ? 2 : s === 'minus' ? 0 : 1;
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function compile(b: RegionBulletin): CBulletin | null {
  const ratings: CRating[] = [];
  for (const r of b.danger ?? []) {
    const level = Math.round(num(r.level, 0));
    if (level < 1 || level > 5) continue;
    ratings.push({
      level: level as DangerLevel,
      sub: r.sub,
      subRank: subRankOf(r.sub),
      lo: num(r.lo, -Infinity),
      hi: num(r.hi, Infinity),
      asp: aspectMask(r.aspects),
      period: r.period ?? 'all_day',
    });
  }
  if (ratings.length === 0) return null; // no usable rating → treat as "no bulletin"
  const problems: CProblem[] = (b.problems ?? []).map((p) => ({
    type: String(p.type),
    lo: num(p.lo, -Infinity),
    hi: num(p.hi, Infinity),
    asp: aspectMask(p.aspects),
    period: p.period ?? 'all_day',
    zone: definesZone(p),
    level: p.level,
  }));
  let best = ratings[0];
  for (const r of ratings) if (r.level > best.level || (r.level === best.level && r.subRank > best.subRank)) best = r;
  return { key: b.key, ratings, problems, maxLevel: best.level, maxSub: best.sub, cells: new Map(), masks: new Map() };
}

/**
 * Does this bulletin entry describe a danger zone? Every avalanche problem does (no aspects or heights = everywhere).
 * "No distinct avalanche problem" does only when SLF gives it aspects or heights: it then states the zone of the danger
 * level like any other ("moderate (2−) in … aspects above 2000 m. Other slopes about one danger level less").
 */
export function definesZone(p: AvalancheProblem): boolean {
  if (p.type === 'favourable_situation') return false;
  return p.type !== 'no_distinct_avalanche_problem' || p.aspects.length > 0 || p.lo != null || p.hi != null;
}

/** Problems whose zone is the core zone of the region's danger level (rule 3): not those SLF rates lower. */
export function coreProblems(region: RegionBulletin | null): AvalancheProblem[] {
  const top = Math.max(0, ...(region?.danger ?? []).map((r) => r.level));
  return (region?.problems ?? []).filter((p) => definesZone(p) && (p.level ?? top) >= top);
}

/** Types of the problems in a zone mask (sorted). */
function zoneTypes(cb: CBulletin, mask: number): string[] {
  let types = cb.masks.get(mask);
  if (!types) {
    types = sortProblems(cb.problems.filter((_, k) => k < 30 && mask & (1 << k)).map((p) => p.type));
    cb.masks.set(mask, types);
  }
  return types;
}

function compiledFor(bulletin: BulletinSummary): Compiled {
  let c = cache.get(bulletin);
  if (!c) {
    c = { byKey: new Map(), byRegion: new Map(), tables: new WeakMap() };
    cache.set(bulletin, c);
  }
  return c;
}

/** Compiled bulletin per region index of a TourIndexFile.regions array (cached per array object). */
function regionTable(bulletin: BulletinSummary, regions: readonly string[]): (CBulletin | null)[] {
  const c = compiledFor(bulletin);
  let t = c.tables.get(regions);
  if (!t || t.length !== regions.length) {
    t = regions.map((id) => bulletinFor(bulletin, id));
    c.tables.set(regions, t);
  }
  return t;
}

function bulletinFor(bulletin: BulletinSummary, regionId: string): CBulletin | null {
  if (!regionId) return null;
  const c = compiledFor(bulletin);
  const hit = c.byRegion.get(regionId);
  if (hit !== undefined) return hit;
  const key = bulletin.regionToBulletin?.[regionId];
  let out: CBulletin | null = null;
  if (key) {
    if (c.byKey.has(key)) out = c.byKey.get(key) ?? null;
    else {
      const rb = bulletin.bulletins?.[key];
      out = rb ? compile(rb) : null;
      c.byKey.set(key, out);
    }
  }
  c.byRegion.set(regionId, out);
  return out;
}

// ─────────────────────────── public bulletin helpers ───────────────────────────

/** Highest danger level of a region over all ratings (elevations, aspects, periods). */
export function regionDangerLevel(
  bulletin: BulletinSummary | null | undefined,
  regionId: string,
): { level: DangerLevel; sub?: DangerSubdivision } | null {
  if (!bulletin) return null;
  const cb = bulletinFor(bulletin, regionId);
  if (!cb) return null;
  return cb.maxSub ? { level: cb.maxLevel, sub: cb.maxSub } : { level: cb.maxLevel };
}

/** Region id → max danger level, for the map's danger overlay. */
export function regionLevels(bulletin: BulletinSummary | null | undefined): Record<string, DangerLevel> {
  const out: Record<string, DangerLevel> = {};
  if (!bulletin?.regionToBulletin) return out;
  for (const id of Object.keys(bulletin.regionToBulletin)) {
    const cb = bulletinFor(bulletin, id);
    if (cb) out[id] = cb.maxLevel;
  }
  return out;
}

// ─────────────────────────── cell evaluation ───────────────────────────

interface LevelHit {
  level: DangerLevel;
  sub?: DangerSubdivision;
  subRank: number;
}

/**
 * Rule 2: max level over ratings containing elevation e and aspect a; none → max−1 (min 1).
 * Unknown aspect (a = −1: the coarse DEM could not resolve it) matches every aspect restriction.
 */
function levelAt(cb: CBulletin, e: number, a: number): LevelHit {
  let best: CRating | null = null;
  const bit = a >= 0 && a < 8 ? 1 << a : ALL_ASPECTS;
  for (const r of cb.ratings) {
    if (e < r.lo || e >= r.hi) continue;
    if (r.asp !== ALL_ASPECTS && !(r.asp & bit)) continue;
    if (!best || r.level > best.level || (r.level === best.level && r.subRank > best.subRank)) best = r;
  }
  if (best) return { level: best.level, sub: best.sub, subRank: best.subRank };
  return { level: Math.max(1, cb.maxLevel - 1) as DangerLevel, subRank: 1 };
}

/** Highest level of any rating whose elevation range touches [lo, hi] (aspects ignored). */
function levelInRange(cb: CBulletin, lo: number, hi: number): LevelHit {
  let best: CRating | null = null;
  for (const r of cb.ratings) {
    if (r.lo > hi || r.hi <= lo) continue;
    if (!best || r.level > best.level || (r.level === best.level && r.subRank > best.subRank)) best = r;
  }
  if (best) return { level: best.level, sub: best.sub, subRank: best.subRank };
  return { level: Math.max(1, cb.maxLevel - 1) as DangerLevel, subRank: 1 };
}

/**
 * Rule 3: bitmask (by problem index) of the problems whose zone contains (e, a), whatever their level. An unknown aspect
 * (a = −1, where the coarse DEM could not resolve the slope direction — it can still be steep) counts as any aspect.
 */
function zoneMaskAt(cb: CBulletin, e: number, a: number): number {
  const bit = a >= 0 && a < 8 ? 1 << a : ALL_ASPECTS;
  let m = 0;
  for (let i = 0; i < cb.problems.length && i < 30; i++) {
    const p = cb.problems[i];
    if (!p.zone) continue;
    if (e < p.lo || e >= p.hi) continue;
    if (p.asp !== ALL_ASPECTS && !(p.asp & bit)) continue;
    m |= 1 << i;
  }
  return m;
}

/**
 * Rule 3: is a cell with danger level `level` in its core zone? Only if one of the problems there has that level. A problem
 * SLF rates lower (say gliding snow at 2 on a level 3 day) says nothing about level 3: like all other slopes, its zone
 * counts one level lower. A problem without a level of its own counts at the region's.
 */
function isCore(cb: CBulletin, zoneMask: number, level: DangerLevel): boolean {
  for (let k = 0; k < cb.problems.length && k < 30; k++)
    if (zoneMask & (1 << k) && (cb.problems[k].level ?? level) >= level) return true;
  return false;
}

/** 'above': the slope right above the track (rule 5d). 'beside': the mapped line touches terrain steeper than the route's grade allows (see gradeSlopeCap). */
type CellKind = 'slope' | 'above' | 'near' | 'beside' | 'extreme' | 'none';

interface CellResult {
  cls: 'green' | 'orange' | 'red';
  kind: CellKind;
  level: DangerLevel;
  sub?: DangerSubdivision;
  subRank: number;
  le: DangerLevel;
  /** In the core zone of `level` (isCore). */
  core: boolean;
  /** Problems whose zone contains the cell, whatever their level (bitmask). */
  zoneMask: number;
  /** Their types (sorted). */
  types: string[];
  /** Orange only because of the level's "minus"; red at the plain level. */
  eased: boolean;
  /** Slope class from which the cell is red (thresholds). */
  redFrom: number;
  /** Interned reason-group id: same cls, kind, core, level+sub, eased and (in the core zone) problem types → same id. */
  gid: number;
}

const groupIds = new Map<string, number>();
function groupId(cls: string, kind: CellKind, c: Pick<CellResult, 'core' | 'level' | 'sub' | 'types'>, eased = false): number {
  return internGroup(`${cls}|${kind}|${c.core ? 1 : 0}|${c.level}${c.sub ?? ''}|${c.core ? c.types.join(',') : ''}|${eased ? 1 : 0}`);
}

// ─────────────────────────── SAC grade ───────────────────────────

const GRADE_CAP: Record<string, number> = { L: 1, WS: 2, ZS: 3, S: 4, SS: 5, AS: 5, EX: 5 };
/** Highest slope class (index of CLASS_LO: 1 = 30–35° … 5 = ≥ 50°). */
export const MAX_SLOPE_CLASS = 5;

/**
 * Steepest slope class the route itself takes, from its SAC ski grade: the grade's own steepness plus one class
 * for short steeper passages — L 30–35°, WS 35–40°, ZS 40–45°, S 45–50°, SS and harder uncapped. Unknown grade
 * → uncapped. The mapped lines are only accurate to ~10–20 m, so where an easy route's line touches a much
 * steeper slope (a cliff band, a gorge side, a road cut) the skin track runs beside it, not on it.
 */
export function gradeSlopeCap(grade: string | undefined): number {
  const m = /^\s*(SS|AS|EX|ZS|WS|L|S)(?![A-Z])/i.exec(grade ?? '');
  return m ? GRADE_CAP[m[1].toUpperCase()] : MAX_SLOPE_CLASS;
}
function internGroup(key: string): number {
  let id = groupIds.get(key);
  if (id === undefined) {
    id = groupIds.size;
    groupIds.set(key, id);
  }
  return id;
}

/**
 * Rule 5 table. Returns [orangeFrom, redFrom, nearFrom] slope classes for effective level Le.
 * Subdivision "plus" lowers the orange threshold by one class:
 *   Le1: orange 4 → 3 · Le2: orange 2 → 1 · Le3: sc already orange from 1, so the near-track exposure
 *   threshold drops instead (nc ≥ 2 → nc ≥ 1) · Le4: unchanged (every ≥30° cell is already red) · Le5: red.
 * Subdivision "minus" raises the red threshold by one class at Le2 (3 → 4), and nothing else: it can turn red into
 * orange, never anything into green. SLF: enter the method's chart on the left (−) or right (+) side of the level's
 * column; there orange turns red at ~43° for 2− (41° for 2). Not at Le3: SLF's chart would allow it for 3− (38° instead
 * of 36°), the accident data does not (docs/research/avalanche-accidents/BACKTEST.md).
 * Callers decide where "minus" may count (see gridSub).
 */
export function thresholds(le: number, sub?: DangerSubdivision): [number, number, number] {
  const plus = sub === 'plus';
  const minus = sub === 'minus';
  switch (le) {
    case 1:
      return [plus ? 3 : 4, NEVER, NEVER];
    case 2:
      return [plus ? 1 : 2, minus ? 4 : 3, NEVER];
    case 3:
      return [1, 2, plus ? 1 : 2];
    case 4:
      return [NEVER, 1, 1];
    default:
      return le >= 5 ? [0, 0, 0] : [NEVER, NEVER, NEVER];
  }
}

/**
 * The subdivision that counts for a cell's thresholds. "Minus" only counts up to level 2 (a 3− has far more accidents
 * than any level 2, inside and outside the core zone) and not inside the zone of an old-snow, wet-snow or gliding problem (NO_RELIEF).
 */
function gridSub(level: number, sub: DangerSubdivision | undefined, types: readonly string[]): DangerSubdivision | undefined {
  if (sub !== 'minus') return sub;
  return level <= 2 && !types.some((t) => NO_RELIEF.has(t)) ? sub : undefined;
}

/** Classify one terrain cell. Exported for tests / debugging. */
export function classifyCell(
  le: number,
  sub: DangerSubdivision | undefined,
  sc: number,
  nc: number,
): { cls: 'green' | 'orange' | 'red'; kind: CellKind } {
  if (le >= 5) return { cls: 'red', kind: 'extreme' };
  const [orangeFrom, redFrom, nearFrom] = thresholds(le, sub);
  const n = Math.max(nc, sc);
  if (sc >= redFrom) return { cls: 'red', kind: 'slope' };
  if (sc >= orangeFrom) return { cls: 'orange', kind: 'slope' };
  if (n >= nearFrom) return { cls: 'orange', kind: 'near' };
  return { cls: 'green', kind: 'none' };
}

function evalCell(cb: CBulletin, band: number, asp: number, sc: number, nc: number): CellResult {
  const cacheable =
    Number.isInteger(band) && band > -100 && band < 1000 && asp >= -1 && asp < 15 && sc >= 0 && sc < 8 && nc >= 0 && nc < 8;
  const packed = cacheable ? (((band + 100) * 16 + (asp + 1)) * 8 + sc) * 8 + nc : -1;
  const hit = cacheable ? cb.cells.get(packed) : undefined;
  if (hit) return hit;
  const e = band * 100 + 50;
  const lv = levelAt(cb, e, asp);
  const zoneMask = zoneMaskAt(cb, e, asp);
  const core = isCore(cb, zoneMask, lv.level);
  const le = (core ? lv.level : Math.max(1, lv.level - 1)) as DangerLevel;
  // Level 5 (very high): red everywhere, inside or outside the core zone.
  const types = zoneTypes(cb, zoneMask);
  const sub = gridSub(lv.level, lv.sub, types);
  const c = lv.level >= 5 ? { cls: 'red' as const, kind: 'extreme' as CellKind } : classifyCell(le, sub, sc, nc);
  const eased = sub === 'minus' && c.cls === 'orange' && classifyCell(le, undefined, sc, nc).cls === 'red';
  const out: CellResult = {
    cls: c.cls,
    kind: c.kind,
    level: lv.level,
    sub: lv.sub,
    subRank: lv.subRank,
    le,
    core,
    zoneMask,
    types,
    eased,
    redFrom: thresholds(le, sub)[1],
    gid: groupId(c.cls, c.kind, { core, level: lv.level, sub: lv.sub, types }, eased),
  };
  if (cacheable && cb.cells.size < 100_000) cb.cells.set(packed, out);
  return out;
}

interface RouteCell {
  r: CellResult; // bulletin context of the cell (level, core zone, problems)
  cls: 'green' | 'orange' | 'red';
  kind: CellKind;
  gid: number;
  slopeClass: number; // class shown in the reason text
  redFrom: number; // slope class from which this cell is red
  /**
   * Orange here, but red without the relief from the SAC grade or a "minus" level: keeps the tour at least orange,
   * however short the section (like redM > 0).
   */
  wasRed: boolean;
}

/**
 * Evaluate a cell of a route whose grade caps its own steepness at `cap` (gradeSlopeCap). Where the mapped
 * line touches steeper terrain (scMap > cap), the route is rated at the capped class; the steeper terrain beside
 * it can lower 'red' only to 'orange', and is reported as kind 'beside'. Danger level ≤ 3 only.
 * The two reliefs do not add up: a capped class that is orange only because of a "minus" level counts as red here.
 * rated: today's bulletin has a level for the cell. Without one it is rated with the base bulletin, whose "minus" says
 * nothing about this place: no relief from it.
 */
function routeCell(cb: CBulletin, band: number, asp: number, scMap: number, nc: number, cap: number, rated: boolean): RouteCell {
  const r = evalCell(cb, band, asp, scMap, nc);
  // From level 4 large avalanches from the slopes beside a route reach it: no relief there.
  if (scMap > cap && r.cls !== 'green' && r.level <= 3) {
    const rc = evalCell(cb, band, asp, cap, nc);
    if (rc.cls === 'red' || rc.eased) {
      const gid = rc.eased ? groupId('red', rc.kind, rc) : rc.gid;
      return { r: rc, cls: 'red', kind: rc.kind, gid, slopeClass: cap, redFrom: rc.eased ? thresholds(rc.le)[1] : rc.redFrom, wasRed: false };
    }
    const gid = groupId('orange', 'beside', r);
    return { r, cls: 'orange', kind: 'beside', gid, slopeClass: scMap, redFrom: r.redFrom, wasRed: r.cls === 'red' || r.eased };
  }
  if (r.eased && !rated) {
    return { r, cls: 'red', kind: r.kind, gid: groupId('red', r.kind, r), slopeClass: scMap, redFrom: thresholds(r.le)[1], wasRed: false };
  }
  return { r, cls: r.cls, kind: r.kind, gid: r.gid, slopeClass: r.kind === 'near' ? nc : scMap, redFrom: r.redFrom, wasRed: r.eased };
}

/**
 * Rule 6b: does an avoidable step from class `st` on count as one here? Only where the cell is red on a level 1–2 day
 * — there SLF's method looks at the ground next to the track, from level 3 at the whole slope — outside old-snow, wet-snow
 * and gliding zones, and only if the way around avoids every class that is red today. The way around runs up to 75 m
 * aside, so the same must hold for the next 100 m band up and down and the next aspect on both sides.
 */
function isStep(cb: CBulletin, band: number, asp: number, scMap: number, cap: number, st: number): boolean {
  const rc = routeCell(cb, band, asp, scMap, scMap, cap, true);
  if (rc.cls !== 'red' || !(st > 0) || st > rc.redFrom) return false;
  for (let b = band - 1; b <= band + 1; b++)
    for (const a of asp < 0 ? [-1] : [(asp + 7) % 8, asp, (asp + 1) % 8]) {
      const r = evalCell(cb, b, a, scMap, scMap);
      if (r.level > 2 || st > r.redFrom || r.types.some((t) => NO_RELIEF.has(t))) return false;
    }
  return true;
}

// ─────────────────────────── the slope above the track ───────────────────────────

/** The aspects of each direction mask (TourDetail.up >> 3); none = unknown, which counts as any. */
const ASPECTS_IN = Array.from({ length: 256 }, (_, dirs) => (dirs ? [0, 1, 2, 3, 4, 5, 6, 7].filter((a) => dirs & (1 << a)) : [-1]));

/**
 * Rule 5d: the slope of class `cls` right above the track, if it is in play today: the bulletin context at the direction
 * it faces with the highest effective level (≥ ABOVE_FROM_LE), and the directions in play. The track's own aspect says
 * nothing here: a path at the foot of a north face often tilts another way.
 */
function slopeAbove(cb: CBulletin, band: number, cls: number, dirs: number): { r: CellResult; mask: number } | null {
  if (cls < ABOVE_FROM_CLASS) return null;
  let r: CellResult | null = null;
  let mask = 0;
  for (const a of ASPECTS_IN[dirs & 255]) {
    const c = evalCell(cb, band, a, cls, cls);
    if (c.le < ABOVE_FROM_LE) continue;
    if (a >= 0) mask |= 1 << a;
    if (!r || c.le > r.le || (c.le === r.le && (c.level > r.level || (c.level === r.level && c.subRank > r.subRank)))) r = c;
  }
  return r && { r, mask };
}

/** TourDetail.up / up100 of a sample. A file without them: everything steep close by (nc) counts as above, any direction. */
function aboveAt(detail: TourDetail, key: 'up' | 'up100', i: number): number {
  const v = detail[key];
  if (v && v.length === detail.el.length) return v[i];
  const nc = Math.max(detail.nc?.[i] ?? 0, detail.sc?.[i] ?? 0);
  return nc >= ABOVE_FROM_CLASS ? nc + 8 * ALL_ASPECTS : 0;
}

/**
 * TourIndexEntry.fu of a track: where it is gentler than 35° itself with steeper ground right above, summed like the
 * fingerprint into groups [regionIdx, elevBand, aspectIdx, sc, class above, directions above, metres]. Same aggregation
 * as scripts/above.mjs.
 */
export function aboveFromDetail(detail: TourDetail): number[] {
  const groups = new Map<number, number[]>();
  for (let i = 0; i < detail.el.length; i++) {
    const up = aboveAt(detail, 'up', i);
    const sc = detail.sc[i] ?? 0;
    if (!up || sc >= ABOVE_FROM_CLASS) continue;
    const ri = detail.ri[i] ?? -1;
    const band = Math.floor(detail.el[i] / 100);
    const asp = detail.asp[i] ?? -1;
    const key = ((((ri + 1) * 128 + band) * 9 + asp + 1) * 2 + sc) * 2048 + up;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = [ri, band, asp, sc, up & 7, up >> 3, 0]));
    g[6] += sampleLength(detail.d, i);
  }
  const list = Array.from(groups.values()).filter((g) => Math.round(g[6]) >= 1);
  list.sort((a, b) => a.map((v, k) => v - b[k]).find((v) => v) ?? 0);
  return list.flatMap((g) => [...g.slice(0, 6), Math.round(g[6])]);
}

// ─────────────────────────── fingerprint ───────────────────────────

/**
 * Length (m) represented by sample i: half the spacing to the previous plus half the spacing to the next sample
 * (first/last samples get half a spacing), so the weights of a track sum to its length. Same weighting as
 * scripts/build-tours.mjs uses for the fingerprint.
 */
export function sampleLength(d: readonly number[], i: number): number {
  const n = d.length;
  if (n < 2 || i < 0 || i >= n) return 0;
  const prev = i > 0 ? d[i] - d[i - 1] : 0;
  const next = i < n - 1 ? d[i + 1] - d[i] : 0;
  const w = ((Number.isFinite(prev) && prev > 0 ? prev : 0) + (Number.isFinite(next) && next > 0 ? next : 0)) / 2;
  return w;
}

/**
 * Terrain fingerprint of a densified track — the same aggregation as scripts/build-tours.mjs `fingerprint()`:
 * samples with nc ≥ 1 (nc taken as max(nc, sc) for robustness) are summed by sampleLength() into cells
 * [regionIdx, elevBand = floor(el/100), aspectIdx, sc, nc]; cells whose rounded metres are < 1 are dropped;
 * cells are sorted by key (numerically, field by field) and emitted as groups of 6 with Math.round(metres).
 */
export function fingerprintFromDetail(detail: TourDetail): number[] {
  const n = Math.min(detail.el?.length ?? 0, detail.d?.length ?? 0);
  const groups = new Map<string, number[]>();
  for (let i = 0; i < n; i++) {
    const sc = detail.sc?.[i] ?? 0;
    const nc = Math.max(detail.nc?.[i] ?? 0, sc);
    if (nc < 1) continue;
    const len = sampleLength(detail.d, i);
    const ri = detail.ri?.[i] ?? -1;
    const band = Math.floor(detail.el[i] / 100);
    const asp = detail.asp?.[i] ?? -1;
    const key = `${ri}|${band}|${asp}|${sc}|${nc}`;
    const g = groups.get(key);
    if (g) g[5] += len;
    else groups.set(key, [ri, band, asp, sc, nc, len]);
  }
  const list = Array.from(groups.values()).filter((g) => Math.round(g[5]) >= 1);
  list.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3] || a[4] - b[4]);
  const out: number[] = [];
  for (const g of list) out.push(g[0], g[1], g[2], g[3], g[4], Math.round(g[5]));
  return out;
}

/**
 * TourIndexEntry.fs of a track: its avoidable steps (st > 0), summed like the fingerprint into groups
 * [regionIdx, elevBand, aspectIdx, sc, st, metres]. Same aggregation as scripts/steep-steps.mjs.
 */
export function stepsFromDetail(detail: TourDetail): number[] {
  const { st } = detail;
  if (!st || st.length !== detail.el.length) return [];
  const groups = new Map<string, number[]>();
  for (let i = 0; i < st.length; i++) {
    if (!(st[i] > 0)) continue;
    const g = [detail.ri[i] ?? -1, Math.floor(detail.el[i] / 100), detail.asp[i] ?? -1, detail.sc[i] ?? 0, st[i], 0];
    const key = g.join('|');
    if (!groups.has(key)) groups.set(key, g);
    groups.get(key)![5] += sampleLength(detail.d, i);
  }
  const list = Array.from(groups.values()).filter((g) => Math.round(g[5]) >= 1);
  list.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3] || a[4] - b[4]);
  return list.flatMap((g) => [g[0], g[1], g[2], g[3], g[4], Math.round(g[5])]);
}

// ─────────────────────────── aggregation & reasons ───────────────────────────

interface RateContext {
  rg: string; // summit region id ('' if none)
  lo: number; // min track elevation
  hi: number; // max track elevation
  grade: string; // SAC ski grade ('' if unknown)
  rr?: readonly number[]; // regions crossed: [regionIdx, minBand, maxBand]… (TourIndexEntry.rr)
  fs?: readonly number[]; // avoidable steps (TourIndexEntry.fs)
  fu?: readonly number[]; // slopes right above the track (TourIndexEntry.fu)
}

interface Group {
  gid: number;
  cls: 'green' | 'orange' | 'red';
  kind: CellKind;
  core: boolean;
  eased: boolean; // orange only because of a "minus" level (CellResult.eased)
  level: DangerLevel;
  sub?: DangerSubdivision;
  problems: string[];
  meters: number;
  aspMask: number;
  minBand: number;
  maxBand: number;
  minClass: number;
  maxClass: number;
  grade: string;
}

const round10 = (m: number) => Math.max(10, Math.round(m / 10) * 10);

const aspectTextCache: string[] = [];
/** Aspect bitmask → "N–NE", "W–N–E", "all aspects". */
export function formatAspects(mask: number): string {
  mask &= ALL_ASPECTS;
  const hit = aspectTextCache[mask];
  if (hit !== undefined) return hit;
  return (aspectTextCache[mask] = aspectText(mask));
}

function aspectText(mask: number): string {
  if (!mask) return '';
  if (mask === ALL_ASPECTS) return 'all aspects';
  // Find circular runs, starting just after an unset aspect.
  let start = 0;
  while (mask & (1 << start)) start++;
  const runs: number[][] = [];
  let cur: number[] = [];
  for (let k = 1; k <= 8; k++) {
    const i = (start + k) % 8;
    if (mask & (1 << i)) cur.push(i);
    else if (cur.length) {
      runs.push(cur);
      cur = [];
    }
  }
  if (cur.length) runs.push(cur);
  // Run containing N first, then clockwise.
  runs.sort((x, y) => (x.includes(0) ? -1 : x[0]) - (y.includes(0) ? -1 : y[0]));
  return runs
    .map((r) => {
      if (r.length === 1) return ASPECTS[r[0]];
      if (r.length >= 5) return `${ASPECTS[r[0]]}–${ASPECTS[r[Math.floor((r.length - 1) / 2)]]}–${ASPECTS[r[r.length - 1]]}`;
      return `${ASPECTS[r[0]]}–${ASPECTS[r[r.length - 1]]}`;
    })
    .join(', ');
}

const CLASS_LO = [0, 30, 35, 40, 45, 50];
/** Slope class range → "35–40°", "≥ 40°", "30–45°". */
export function formatSlopeRange(minClass: number, maxClass: number): string {
  const lo = CLASS_LO[Math.max(1, Math.min(5, minClass))];
  if (maxClass >= 5) return `≥ ${lo}°`;
  const hi = CLASS_LO[Math.max(1, Math.min(4, maxClass))] + 5;
  return `${lo}–${hi}°`;
}

function formatBands(minBand: number, maxBand: number): string {
  return `${minBand * 100}–${(maxBand + 1) * 100} m`;
}

const problemsTextCache = new WeakMap<string[], string>();
function problemsText(types: string[]): string {
  if (!types.length) return '';
  let t = problemsTextCache.get(types);
  if (t === undefined) {
    const labels = types.slice(0, 2).map((x) => problemLabel(x).toLowerCase());
    t = labels.join(' + ') + (types.length > 2 ? ' …' : '');
    problemsTextCache.set(types, t);
  }
  return t;
}

function sortProblems(types: Iterable<string>): string[] {
  const arr = Array.from(new Set(types));
  const rank = (t: string) => {
    const i = PROBLEM_ORDER.indexOf(t);
    return i < 0 ? PROBLEM_ORDER.length : i;
  };
  return arr.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

function capSeverity(cls: RiskClass, cap: RiskClass): RiskClass {
  return RISK_RANK[cls] > RISK_RANK[cap] ? cap : cls;
}

function groupText(g: Group, tourCls: RiskClass, steps = false): string {
  const m = `≈${round10(g.meters)} m`;
  const asp = formatAspects(g.aspMask);
  const where = `${asp ? `${asp} ` : ''}`;
  const elev = formatBands(g.minBand, g.maxBand);
  const lvl = `level ${formatLevel(g.level, g.sub)}`;
  const short = RISK_RANK[g.cls] > RISK_RANK[tourCls] ? 'Short section: ' : '';
  if (g.kind === 'beside') {
    const slope = formatSlopeRange(g.minClass, g.maxClass);
    const zone = g.core
      ? ` in today's core zone (${[problemsText(g.problems), lvl].filter(Boolean).join(', ')})`
      : ` outside the core zone (${lvl})`;
    const grade = g.grade ? `a ${g.grade} route` : 'this route';
    return `${short}${m} right beside ${slope} ${where}slopes at ${elev}${zone} — steeper than ${grade} goes: stay on the gentle line, off and away from them`;
  }
  if (g.kind === 'near') {
    // Aspect omitted on purpose: it is the track's aspect, not necessarily the one of the steep slope nearby.
    const slope = formatSlopeRange(g.minClass, g.maxClass);
    return `${short}${m} of the route run close to ${slope} slopes at ${elev} (${lvl}) — mind runout zones, keep distance`;
  }
  const slope = formatSlopeRange(g.minClass, g.maxClass);
  const zone = g.core
    ? ` in today's core zone (${[problemsText(g.problems), lvl].filter(Boolean).join(', ')})`
    : ` outside the core zone (${lvl})`;
  if (g.kind === 'above') return `${short}${m} of the route run right below ${slope} ${where}slopes at ${elev}${zone} — they can slide onto you: go one at a time, don't stop there`;
  if (steps && g.cls === 'red')
    return `Short steep step: ${m} of ${slope} ${where}slopes at ${elev}${zone} — the map shows gentler ground beside it: go around, or turn back if you can't`;
  const limit = g.eased ? ' — at the upper limit for a “−” level: judge each slope on site' : '';
  return `${short}${m} of ${slope} ${where}slopes at ${elev}${zone}${limit}`;
}

const UNKNOWN_RISK = (): TourRisk => ({
  cls: 'unknown',
  score: 0,
  level: 0,
  redM: 0,
  orangeM: 0,
  problems: [],
  reasons: [{ severity: 'unknown', text: 'No SLF bulletin covers this area right now — check the local avalanche bulletin.' }],
});

function scoreOf(cls: RiskClass, level: number, redM: number, orangeM: number): number {
  if (cls === 'unknown') return 0;
  const base = cls === 'red' ? 67 : cls === 'orange' ? 34 : 0;
  const inner = Math.min(1, (redM + 0.3 * orangeM) / 400) * 0.75 + (Math.min(5, level) / 5) * 0.25;
  return Math.min(100, base + Math.round(inner * 33));
}

/** Base bulletin for a route: summit region, else the region with the most fingerprint metres that has a bulletin. */
function baseBulletin(
  bulletin: BulletinSummary,
  table: (CBulletin | null)[],
  f: readonly number[],
  rg: string,
): CBulletin | null {
  const base = bulletinFor(bulletin, rg);
  if (base) return base;
  let best: CBulletin | null = null;
  let bestM = -1;
  const meters = new Map<CBulletin, number>();
  for (let i = 0; i + 5 < f.length; i += 6) {
    const idx = f[i];
    const cb = idx >= 0 && idx < table.length ? table[idx] : null;
    if (!cb) continue;
    const m = (meters.get(cb) ?? 0) + f[i + 5];
    meters.set(cb, m);
    if (m > bestM) {
      bestM = m;
      best = cb;
    }
  }
  return best;
}

// Scratch slots for grouping reasons, indexed by interned group id (reset after every call; engine is synchronous).
const groupSlots: (Group | undefined)[] = [];

/** Core of the engine: rate a fingerprint. Shared by rateTour and rateTrack. */
function rateCells(
  f: readonly number[],
  regions: readonly string[],
  ctx: RateContext,
  bulletin: BulletinSummary | null | undefined,
): TourRisk {
  if (!bulletin || !bulletin.regionToBulletin) return UNKNOWN_RISK();
  const table = regionTable(bulletin, regions);
  const base = baseBulletin(bulletin, table, f, ctx.rg);
  if (!base) return UNKNOWN_RISK();

  // Highest level touching the route's elevation range in the base region.
  const lo0 = Number.isFinite(ctx.lo) ? ctx.lo : -Infinity;
  const hi0 = Number.isFinite(ctx.hi) ? ctx.hi : Infinity;
  const lo = Math.min(lo0, hi0);
  const hi = Math.max(lo0, hi0);
  const range = levelInRange(base, lo, hi);
  let level: DangerLevel = range.level;
  let sub = range.sub;
  let subRank = range.subRank;

  let redM = 0;
  let orangeM = 0;
  let besideM = 0; // part of orangeM that rule 5c may forgive
  let aboveM = 0; // part of orangeM that only rule 5d adds
  let maxClassAll = 0;
  let anyCell = false;
  let wasRed = false;
  // Rule 1: terrain today's SLF bulletin does not cover — an SLF region it leaves out, or ground outside every SLF
  // region (across the border) — is never called favourable. Such cells are still rated with the base bulletin
  // below (which can only add caution), but a green result becomes "No verdict"; its warnings are kept.
  let unratedM = 0;
  let outsideM = 0;
  const rgUnrated = !!ctx.rg && !bulletinFor(bulletin, ctx.rg);
  // Level at the steepest cells, for the green reason text (the tour-wide level can come from other regions).
  let steepLevel = 0;
  let steepSub: DangerSubdivision | undefined;
  let steepRank = -1;
  const used: CBulletin[] = [base]; // bulletins touched by the route (usually 1–2)
  const usedZones: number[] = [0]; // OR of zone masks per used bulletin
  const created: Group[] = [];
  const cap = gradeSlopeCap(ctx.grade);

  const addToGroup = (
    gid: number,
    r: CellResult,
    c: Pick<Group, 'cls' | 'kind' | 'eased'>,
    meters: number,
    aspMask: number,
    band: number,
    cls: number,
  ) => {
    let g = groupSlots[gid];
    if (!g) {
      g = {
        gid,
        ...c,
        core: r.core,
        level: r.level,
        sub: r.sub,
        problems: r.types,
        meters: 0,
        aspMask: 0,
        minBand: band,
        maxBand: band,
        minClass: cls,
        maxClass: cls,
        grade: ctx.grade,
      };
      groupSlots[gid] = g;
      created.push(g);
    }
    g.meters += meters;
    g.aspMask |= aspMask;
    if (band < g.minBand) g.minBand = band;
    if (band > g.maxBand) g.maxBand = band;
    if (cls < g.minClass) g.minClass = cls;
    if (cls > g.maxClass) g.maxClass = cls;
  };

  // Regions the route crosses only on gentle terrain have no fingerprint cells, but their danger level still
  // counts for rule 6 (level ≥ 4 → orange, 5 → red) and their wet-snow problems for the "start early" advice.
  const rr = ctx.rr ?? [];
  // A region index past the end of our regions list (a client still holding an older index after a deploy) is a
  // region we know nothing about, not one to skip: its level could be 4 or 5, so the route gets no verdict.
  let unknownRegion = false;
  for (let i = 0; i + 2 < rr.length; i += 3) {
    const idx = rr[i];
    const cb = idx >= 0 && idx < table.length ? table[idx] : null;
    if (!cb) {
      if (idx >= table.length) unknownRegion = true;
      continue;
    }
    const hit = levelInRange(cb, rr[i + 1] * 100, (rr[i + 2] + 1) * 100);
    if (hit.level > level || (hit.level === level && hit.subRank > subRank)) {
      level = hit.level;
      sub = hit.sub;
      subRank = hit.subRank;
    }
    if (used.indexOf(cb) < 0) {
      used.push(cb);
      usedZones.push(0);
    }
  }

  try {
    for (let i = 0; i + 5 < f.length; i += 6) {
      const meters = f[i + 5];
      if (!(meters > 0)) continue;
      const idx = f[i];
      const own = idx >= 0 && idx < table.length ? table[idx] : null;
      if (!own) {
        if (idx >= 0) unratedM += meters;
        else outsideM += meters;
      }
      const cb = own ?? base;
      const band = f[i + 1];
      const asp = f[i + 2];
      const scMap = f[i + 3];
      const sc = scMap > cap ? cap : scMap;
      const nc = f[i + 4] > scMap ? f[i + 4] : scMap;
      const rcell = routeCell(cb, band, asp, scMap, nc, cap, !!own);
      const r = rcell.r;
      anyCell = true;

      if (r.level > level || (r.level === level && r.subRank > subRank)) {
        level = r.level;
        sub = r.sub;
        subRank = r.subRank;
      }
      if (sc > maxClassAll || (sc === maxClassAll && (r.level > steepLevel || (r.level === steepLevel && r.subRank > steepRank)))) {
        maxClassAll = sc;
        steepLevel = r.level;
        steepSub = r.sub;
        steepRank = r.subRank;
      }
      let u = used.indexOf(cb);
      if (u < 0) {
        u = used.length;
        used.push(cb);
        usedZones.push(0);
      }
      usedZones[u] |= r.zoneMask;

      if (rcell.wasRed) wasRed = true;
      if (rcell.cls === 'red') redM += meters;
      else if (rcell.cls === 'orange') {
        orangeM += meters;
        // Not near old, wet or gliding snow: those avalanches also reach a route that keeps off the steep ground.
        if (rcell.kind === 'beside' && r.le === 1 && !r.types.some((t) => NO_RELIEF.has(t))) besideM += meters;
      }
      else continue;

      addToGroup(rcell.gid, r, { cls: rcell.cls, kind: rcell.kind, eased: r.eased && rcell.cls === 'orange' && rcell.kind === 'slope' }, meters, asp >= 0 && asp < 8 ? 1 << asp : 0, band, rcell.slopeClass);
    }

    // Rule 5d: gentle track right below a steep slope. Metres that are orange anyway because steep ground is close by are
    // not counted twice: they move from that reason to this one. On steep ground the track's own slope says it already.
    const fu = ctx.fu ?? [];
    for (let i = 0; i + 6 < fu.length; i += 7) {
      const [idx, band, asp, sc, cls, dirs, meters] = fu.slice(i, i + 7);
      const own = idx >= 0 && idx < table.length ? table[idx] : null;
      const cb = own ?? base;
      const above = slopeAbove(cb, band, cls, dirs);
      if (!above) continue;
      const track = routeCell(cb, band, asp, sc, cls, cap, !!own);
      if (track.cls === 'green') {
        orangeM += meters;
        aboveM += meters;
      } else if (track.kind === 'near') {
        const near = groupSlots[track.gid];
        if (near) near.meters -= meters;
      } else continue;
      usedZones[used.indexOf(cb)] |= above.r.zoneMask;
      addToGroup(groupId('orange', 'above', above.r), above.r, { cls: 'orange', kind: 'above', eased: false }, meters, above.mask, band, cls);
    }
  } finally {
    for (const g of created) groupSlots[g.gid] = undefined;
  }

  // Rule 6b: the red metres that are avoidable steps today. Only a tour with nothing else in red gets the relief.
  let stepM = 0;
  const fs = ctx.fs ?? [];
  for (let i = 0; i + 5 < fs.length && redM > 0; i += 6) {
    const idx = fs[i];
    const cb = idx >= 0 && idx < table.length ? table[idx] : null;
    if (cb && isStep(cb, fs[i + 1], fs[i + 2], fs[i + 3], cap, fs[i + 4])) stepM += fs[i + 5]; // no level today: no relief
  }
  const onlySteps = stepM > 0 && redM - stepM < STEP_SLACK && redM <= STEP_METERS;

  // Rule 6, with rules 5c and 5d.
  const cautionM = orangeM - (besideM <= BESIDE_METERS ? besideM : 0) - (aboveM < ABOVE_METERS ? aboveM : 0);
  let cls: RiskClass;
  if (level >= 5 || (redM >= RED_METERS && !onlySteps)) cls = 'red';
  else if (redM > 0 || wasRed || cautionM >= ORANGE_METERS || level >= 4) cls = 'orange';
  else cls = 'green';
  // Rule 1: would be green, but part of the route is not covered by today's bulletin → no verdict. The reasons
  // below are still built as for a green tour (short steep sections, start early), minus the "fits today's level" line.
  const noVerdict = cls === 'green' && (unratedM > 0 || outsideM > 0 || rgUnrated || unknownRegion);

  // ── reasons ──
  const MAX = 5;
  const reasons: RiskReason[] = [];
  const lvlText = formatLevel(level, sub);
  if (level >= 5) {
    reasons.push({ severity: 'red', text: `Very high avalanche danger (level ${lvlText}): stay off all avalanche terrain today` });
  } else if (level >= 4) {
    reasons.push({
      severity: capSeverity('orange', cls),
      text: `High avalanche danger (level ${lvlText}): large avalanches can reach gentle terrain and valley floors`,
    });
  }

  // Rule 7: wet-snow / gliding problems later in the day → start early.
  const extras: RiskReason[] = [];
  const early = startEarlyReason(used, lo, hi);
  if (early) extras.push({ severity: cls === 'green' ? 'orange' : capSeverity('orange', cls), text: early });
  if (cls === 'green' && !noVerdict) {
    const l = `level ${lvlText}`;
    let text: string;
    if (orangeM > 0) text = `The rest of the route fits today's ${l} — still judge each slope on site`;
    else if (!anyCell) text = `No slopes over 30° on or close to the route — fits today's ${l}`;
    else if (maxClassAll === 0) text = `Track stays below 30° — fits today's ${l}; keep away from the steeper slopes nearby`;
    else
      text = `Steepest sections (${formatSlopeRange(maxClassAll, maxClassAll)}) are within today's limits for level ${formatLevel(steepLevel || level, steepLevel ? steepSub : sub)} where they lie — still judge each slope on site`;
    extras.push({ severity: 'green', text });
  }

  if (created.length) {
    created.sort(
      (a, b) =>
        RISK_RANK[b.cls] - RISK_RANK[a.cls] ||
        (a.kind === 'near' ? 1 : 0) - (b.kind === 'near' ? 1 : 0) ||
        b.meters - a.meters,
    );
    // A no-verdict tour puts its "why" reason first: keep a slot for it so no warning gets cut below.
    const room = MAX - (noVerdict ? 1 : 0) - extras.length - reasons.length;
    for (let i = 0, n = 0; i < created.length && n < room; i++) {
      const g = created[i];
      if (g.kind === 'extreme') continue; // covered by the level-5 reason
      if (g.kind === 'near' && g.meters < STEP_SLACK) continue; // all of it is right below the slope: said by 'above'
      // A favourable tour may still have short sections (< ORANGE_METERS, or rules 5c and 5d) over the caution limit: show them as such.
      reasons.push({ severity: cls === 'green' ? g.cls : capSeverity(g.cls, cls), text: groupText(g, cls, onlySteps) });
      n++;
    }
  }

  const ordered = reasons.slice(0, Math.max(0, MAX - (noVerdict ? 1 : 0) - extras.length)).concat(extras);
  // Stable insertion sort (≤ 5 items): most severe first, insertion order kept within a severity.
  for (let i = 1; i < ordered.length; i++) {
    const x = ordered[i];
    let j = i - 1;
    while (j >= 0 && RISK_RANK[ordered[j].severity] < RISK_RANK[x.severity]) {
      ordered[j + 1] = ordered[j];
      j--;
    }
    ordered[j + 1] = x;
  }

  if (noVerdict) {
    const why =
      unratedM > 0 || rgUnrated || unknownRegion
        ? "Part of this route is in a region today's SLF bulletin doesn't rate — check the local avalanche bulletin."
        : 'Part of this route is outside the SLF bulletin area — check the local avalanche bulletin there.';
    ordered.unshift({ severity: 'unknown', text: why });
    cls = 'unknown';
  }

  const out: TourRisk = {
    cls,
    score: scoreOf(cls, level, redM, orangeM),
    level,
    redM: Math.round(redM),
    orangeM: Math.round(orangeM),
    problems: problemsEntered(used, usedZones) as ProblemType[],
    reasons: ordered,
  };
  if (sub) out.sub = sub;
  if (noVerdict) out.uncovered = true;
  return out;
}

function problemsEntered(used: CBulletin[], masks: number[]): string[] {
  let first: string[] | null = null;
  let all: string[] | null = null;
  for (let i = 0; i < used.length; i++) {
    if (!masks[i]) continue;
    const types = zoneTypes(used[i], masks[i]);
    if (!first) first = types;
    else if (types !== first) {
      if (!all) all = first.slice();
      for (const t of types) if (all.indexOf(t) < 0) all.push(t);
    }
  }
  if (all) return sortProblems(all);
  return first ? first.slice() : [];
}

/** Rule 7 text, or null when no wet-snow / gliding problem (or afternoon rating increase) applies. */
function startEarlyReason(bulletins: readonly CBulletin[], lo: number, hi: number): string | null {
  let wet = false;
  let gliding = false;
  let dayLevel = 0;
  let laterLevel = 0;
  for (const cb of bulletins) {
    for (const p of cb.problems) {
      if (p.period !== 'later') continue;
      if (p.lo > hi || p.hi <= lo) continue;
      if (p.type === 'wet_snow') wet = true;
      else if (p.type === 'gliding_snow') gliding = true;
    }
    for (const r of cb.ratings) {
      if (r.lo > hi || r.hi <= lo) continue;
      if (r.period === 'later') laterLevel = Math.max(laterLevel, r.level);
      else dayLevel = Math.max(dayLevel, r.level);
    }
  }
  const rises = laterLevel > dayLevel && dayLevel > 0;
  if (!wet && !gliding && !rises) return null;
  const what = wet ? 'Wet-snow avalanches' : gliding ? 'Glide-snow avalanches' : 'Avalanche danger';
  const rise = rises ? ` (level ${laterLevel} in the afternoon)` : '';
  return `${what} increase during the day${rise}: start early, be off steep slopes before midday`;
}

// ─────────────────────────── public API ───────────────────────────

/** The fields of a TourIndexEntry the engine needs (the server-side full index carries `f`). */
export type RatableTour = Pick<TourIndexEntry, 'id' | 'f' | 'rg' | 'lo' | 'hi'> & Partial<Pick<TourIndexEntry, 'd' | 'rr' | 'fs' | 'fu'>>;

/**
 * Rate one tour of the index from its terrain fingerprint.
 * Without `f` (the public index omits it) the terrain is unknown: rated 'unknown', never silently green.
 */
export function rateTour(entry: RatableTour, regions: string[], bulletin: BulletinSummary | null): TourRisk {
  if (!Array.isArray(entry.f)) {
    return {
      ...UNKNOWN_RISK(),
      reasons: [{ severity: 'unknown', text: 'No terrain data for this tour — open it to rate the route.' }],
    };
  }
  return rateCells(
    entry.f,
    regions,
    { rg: entry.rg ?? '', lo: entry.lo, hi: entry.hi, grade: entry.d ?? '', rr: entry.rr, fs: entry.fs, fu: entry.fu },
    bulletin,
  );
}

/**
 * Summit region index of a track, mirroring scripts/build-tours.mjs (TourIndexEntry.rg):
 * region of the summit sample (the sample at detail.summit, usually the last one); if that sample lies outside
 * all regions, the nearest sample along the track (within 1 km) that has a region; else −1.
 */
export function summitRegionIdx(detail: TourDetail): number {
  const ri = detail.ri ?? [];
  const lat = detail.lat ?? [];
  const lon = detail.lon ?? [];
  const d = detail.d ?? [];
  const n = ri.length;
  if (n === 0) return -1;
  let si = n - 1;
  const s = detail.summit;
  if (s && Number.isFinite(s.lat) && Number.isFinite(s.lon) && lat.length === n && lon.length === n) {
    let best = Infinity;
    for (let i = n - 1; i >= 0; i--) {
      const dd = (lat[i] - s.lat) ** 2 + (lon[i] - s.lon) ** 2;
      if (dd < best) {
        best = dd;
        si = i;
        if (dd === 0) break;
      }
    }
  }
  if (ri[si] >= 0) return ri[si];
  const ds = d[si] ?? 0;
  for (let k = 1; k < n; k++) {
    for (const j of [si - k, si + k]) {
      if (j >= 0 && j < n && ri[j] >= 0 && Math.abs((d[j] ?? Infinity) - ds) <= 1000) return ri[j];
    }
    const a = d[Math.max(0, si - k)] ?? 0;
    const b = d[Math.min(n - 1, si + k)] ?? 0;
    if (Math.abs(a - ds) > 1000 && Math.abs(b - ds) > 1000) break;
  }
  return -1;
}

/**
 * Regions a track crosses, as TourIndexEntry.rr: flat [regionIdx, minBand, maxBand] groups sorted by regionIdx,
 * bands = floor(el / 100) of the samples inside each region. Same rule as scripts/build-tours.mjs.
 */
export function regionRangesFromDetail(detail: TourDetail): number[] {
  const ri = detail.ri ?? [];
  const el = detail.el ?? [];
  const ranges = new Map<number, [number, number]>();
  for (let i = 0; i < ri.length && i < el.length; i++) {
    const idx = ri[i];
    if (!(idx >= 0) || !Number.isFinite(el[i])) continue;
    const band = Math.floor(el[i] / 100);
    const r = ranges.get(idx);
    if (!r) ranges.set(idx, [band, band]);
    else {
      if (band < r[0]) r[0] = band;
      if (band > r[1]) r[1] = band;
    }
  }
  const out: number[] = [];
  for (const idx of Array.from(ranges.keys()).sort((a, b) => a - b)) out.push(idx, ...ranges.get(idx)!);
  return out;
}

/** Stands in for a summit region index our regions list doesn't have: no bulletin rates it. */
const UNKNOWN_REGION_ID = '?';

/** What rateTrack and redAbove read a sample with: the fingerprint, summit region and base bulletin of rateCells. */
function trackContext(detail: TourDetail, regions: string[], bulletin: BulletinSummary | null) {
  const sIdx = summitRegionIdx(detail);
  // Past the end of the list (an older index than the track): a region no bulletin is found for → rule 1.
  const rg = sIdx < 0 ? '' : sIdx < regions.length ? regions[sIdx] : UNKNOWN_REGION_ID;
  const f = fingerprintFromDetail(detail);
  const table = bulletin && bulletin.regionToBulletin ? regionTable(bulletin, regions) : null;
  const base = bulletin && table ? baseBulletin(bulletin, table, f, rg) : null;
  return { rg, f, table, base };
}

/**
 * i → does sample i lie within 100 m below a slope that is red today (TourDetail.up100)? Red as on the track itself, but
 * without the relief of a "minus" level: nobody should wait there. For turnarounds (trim.ts suggestTurn).
 */
export function redAbove(detail: TourDetail, regions: string[], bulletin: BulletinSummary | null): (i: number) => boolean {
  const { table, base } = trackContext(detail, regions, bulletin);
  return (i) => {
    const up = aboveAt(detail, 'up100', i);
    const ri = detail.ri?.[i] ?? -1;
    const cb = (ri >= 0 && ri < (table?.length ?? 0) ? table![ri] : null) ?? base;
    if (!up || !cb) return false;
    return ASPECTS_IN[(up >> 3) & 255].some((a) => {
      const r = evalCell(cb, Math.floor(detail.el[i] / 100), a, up & 7, up & 7);
      return r.cls === 'red' || r.eased;
    });
  };
}

/** i → does today's bulletin have a danger level for the region sample i lies in? */
export function hasLevel(detail: TourDetail, regions: string[], bulletin: BulletinSummary): (i: number) => boolean {
  const table = regionTable(bulletin, regions);
  return (i) => {
    const ri = detail.ri?.[i] ?? -1;
    return ri >= 0 && !!table[ri];
  };
}

/** Rate a full track: tour verdict (same as rateTour on its fingerprint) + per-sample colours and core flags. */
export function rateTrack(detail: TourDetail, regions: string[], bulletin: BulletinSummary | null): TrackRisk {
  const n = detail.lat?.length ?? 0;
  const els = detail.el ?? [];
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < els.length; i++) {
    const e = els[i];
    if (!Number.isFinite(e)) continue;
    if (e < lo) lo = e;
    if (e > hi) hi = e;
  }
  // Same early exits and base-bulletin fallback as rateCells (summit region, else region with most fingerprint
  // metres). A "No verdict" from rule 1 still has a base bulletin: its track keeps the colours of the rated parts.
  const { rg, f, table, base } = trackContext(detail, regions, bulletin);
  const grade = detail.difficulty ?? '';
  const risk = rateCells(f, regions, { rg, lo, hi, grade, rr: regionRangesFromDetail(detail), fs: stepsFromDetail(detail), fu: aboveFromDetail(detail) }, bulletin);
  const cap = gradeSlopeCap(grade);

  const samples: RiskClass[] = new Array(n);
  const core: boolean[] = new Array(n);
  if (!table || !base) {
    samples.fill('unknown');
    core.fill(false);
    return { risk, samples, core };
  }

  for (let i = 0; i < n; i++) {
    const ri = detail.ri?.[i] ?? -1;
    const own = ri >= 0 && ri < table.length ? table[ri] : null;
    const cb = own ?? base;
    const e = els[i];
    if (!cb || !Number.isFinite(e)) {
      samples[i] = 'unknown';
      core[i] = false;
      continue;
    }
    const scMap = detail.sc?.[i] ?? 0;
    const nc = Math.max(detail.nc?.[i] ?? 0, scMap);
    const rc = routeCell(cb, Math.floor(e / 100), detail.asp?.[i] ?? -1, scMap, nc, cap, !!own);
    const up = scMap < ABOVE_FROM_CLASS ? aboveAt(detail, 'up', i) : 0;
    if (rc.cls === 'green' && up && slopeAbove(cb, Math.floor(e / 100), up & 7, up >> 3)) samples[i] = 'orange'; // rule 5d
    // Same rule as rateCells: terrain today's bulletin does not cover is never drawn as favourable.
    else samples[i] = !own && rc.cls === 'green' ? 'unknown' : rc.cls;
    core[i] = rc.r.core;
  }
  return { risk, samples, core };
}

/** Rate many tours at once → id → TourRisk. */
export function rateAll(
  tours: readonly RatableTour[],
  regions: string[],
  bulletin: BulletinSummary | null,
): Record<string, TourRisk> {
  const out: Record<string, TourRisk> = {};
  for (const t of tours) out[t.id] = rateTour(t, regions, bulletin);
  return out;
}
