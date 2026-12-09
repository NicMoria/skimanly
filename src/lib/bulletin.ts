/**
 * SLF avalanche bulletin (CAAML v6 JSON) → compact BulletinSummary.
 *
 * Upstream: https://aws.slf.ch/api/bulletin/caaml/{lang}/json  (≈2.3 MB, ~130 bulletins)
 *   bulletins[]: { bulletinID, validTime{startTime,endTime}, nextUpdate, unscheduled, publicationTime,
 *                  regions[{regionID,name}],
 *                  dangerRatings[{mainValue, validTimePeriod, elevation?{lowerBound,upperBound}, aspects?,
 *                                 customData.CH.subdivision}],
 *                  avalancheProblems[{problemType, dangerRatingValue, validTimePeriod, elevation?, aspects?,
 *                                     comment (HTML), customData.CH.{subdivision, coreZoneText}}],
 *                  highlights?, snowpackStructure.comment, weatherForecast.comment, tendency[].comment, … }
 *
 * The bulk of the upstream payload is customData.CH.weather (hourly station series) which we drop.
 * Identical compacted bulletins (SLF currently publishes one bulletin per micro-region, many of them
 * identical) are merged into one entry so several regions point to the same key.
 *
 * Pure and isomorphic: usable on the server (API route) and in the browser / tests.
 */
import {
  ASPECTS,
  type Aspect,
  type AvalancheProblem,
  type BulletinSummary,
  type DangerLevel,
  type DangerRating,
  type DangerSubdivision,
  type ElevationBounds,
  type ProblemType,
  type RegionBulletin,
  type ValidPeriod,
} from './types';

export const SLF_BULLETIN_URL = (lang: string) => `https://aws.slf.ch/api/bulletin/caaml/${lang}/json`;
export const BULLETIN_LANGS = ['en', 'de', 'fr', 'it'] as const;
export type BulletinLang = (typeof BULLETIN_LANGS)[number];

/** Elevation used for the "treeline" bound (SLF/EAWS convention for Switzerland). */
export const TREELINE_M = 2000;

const LEVEL_WORDS: Record<string, DangerLevel> = {
  low: 1,
  moderate: 2,
  considerable: 3,
  high: 4,
  very_high: 5,
  'very high': 5,
  veryhigh: 5,
};

/** "considerable" → 3, "3" → 3; unknown / "no_rating" / "no_snow" → null. */
export function parseLevel(v: unknown): DangerLevel | null {
  if (typeof v === 'number' && v >= 1 && v <= 5) return Math.round(v) as DangerLevel;
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  if (s in LEVEL_WORDS) return LEVEL_WORDS[s];
  const n = Number(s);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? (n as DangerLevel) : null;
}

export function parseSubdivision(v: unknown): DangerSubdivision | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  if (s === 'minus' || s === '-' || s === '−') return 'minus';
  if (s === 'plus' || s === '+') return 'plus';
  if (s === 'neutral' || s === '=' || s === '0') return 'neutral';
  return undefined;
}

export function parsePeriod(v: unknown): ValidPeriod {
  return v === 'earlier' || v === 'later' ? v : 'all_day';
}

const ASPECT_SET = new Set<string>(ASPECTS);

/** Keeps valid aspects in canonical N→NW order, de-duplicated. */
export function parseAspects(v: unknown): Aspect[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  for (const a of v) {
    const s = typeof a === 'string' ? a.trim().toUpperCase() : '';
    if (ASPECT_SET.has(s)) seen.add(s);
  }
  return ASPECTS.filter((a) => seen.has(a));
}

/** "2200" → {m:2200}; "treeline" → {m:2000, treeline:true}; garbage → null. */
export function parseBound(v: unknown): { m: number; treeline?: boolean } | null {
  if (typeof v === 'number' && Number.isFinite(v)) return { m: Math.round(v) };
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  if (!s) return null;
  if (s.includes('treeline')) return { m: TREELINE_M, treeline: true };
  const n = parseFloat(s.replace(/[^\d.]/g, ''));
  return Number.isFinite(n) ? { m: Math.round(n) } : null;
}

export function parseElevation(v: unknown): ElevationBounds {
  const out: ElevationBounds = {};
  if (!v || typeof v !== 'object') return out;
  const o = v as Record<string, unknown>;
  const lo = parseBound(o.lowerBound);
  const hi = parseBound(o.upperBound);
  if (lo) out.lo = lo.m;
  if (hi) out.hi = hi.m;
  if (lo?.treeline || hi?.treeline) out.treeline = true;
  return out;
}

const ENTITIES: Record<string, string> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  ndash: '–',
  mdash: '—',
  deg: '°',
  hellip: '…',
  laquo: '«',
  raquo: '»',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  auml: 'ä',
  ouml: 'ö',
  uuml: 'ü',
  Auml: 'Ä',
  Ouml: 'Ö',
  Uuml: 'Ü',
  eacute: 'é',
  egrave: 'è',
  agrave: 'à',
  szlig: 'ß',
};

/** HTML → plain text. Block tags and <br> become newlines, <li> becomes "• ", entities decoded. */
export function stripHtml(html: unknown): string {
  if (typeof html !== 'string') return '';
  let s = html
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*li(\s[^>]*)?>/gi, '\n• ')
    .replace(/<\s*\/\s*li\s*>/gi, '')
    .replace(/<\s*\/\s*(p|div|h[1-6]|ul|ol|tr|table)\s*>/gi, '\n')
    .replace(/<\s*(p|div|h[1-6]|tr|table)(\s[^>]*)?>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  s = s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e] ?? ENTITIES[e.toLowerCase()] ?? m;
  });
  return s
    .replace(/ /g, ' ')
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\n+• /g, '\n• ')
    .trim();
}

/** Comment text from `{comment}` | `[{comment}]` | string; multiple parts joined by a blank line. */
function commentText(v: unknown): string {
  if (v == null) return '';
  if (typeof v === 'string') return stripHtml(v);
  if (Array.isArray(v)) return v.map(commentText).filter(Boolean).join('\n\n');
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.comment === 'string') return stripHtml(o.comment);
    if (typeof o.highlights === 'string') return stripHtml(o.highlights);
  }
  return '';
}

function chData(o: any): Record<string, any> {
  const cd = o?.customData;
  const ch = cd?.CH ?? cd?.ch;
  return ch && typeof ch === 'object' ? ch : {};
}

function withBounds<T extends object>(target: T, b: ElevationBounds): T & ElevationBounds {
  const t = target as T & ElevationBounds;
  if (b.lo != null) t.lo = b.lo;
  if (b.hi != null) t.hi = b.hi;
  if (b.treeline) t.treeline = true;
  return t;
}

export function compactDangerRating(r: any): DangerRating | null {
  if (!r || typeof r !== 'object') return null;
  const level = parseLevel(r.mainValue);
  if (!level) return null;
  const out: DangerRating = { level, period: parsePeriod(r.validTimePeriod) } as DangerRating;
  const sub = parseSubdivision(chData(r).subdivision);
  if (sub) out.sub = sub;
  withBounds(out, parseElevation(r.elevation));
  const aspects = parseAspects(r.aspects);
  if (aspects.length > 0 && aspects.length < 8) out.aspects = aspects;
  return out;
}

export function compactProblem(p: any): AvalancheProblem | null {
  if (!p || typeof p !== 'object') return null;
  const type = typeof p.problemType === 'string' && p.problemType ? p.problemType : null;
  if (!type) return null;
  const ch = chData(p);
  const aspects = parseAspects(p.aspects);
  const out: AvalancheProblem = {
    type: type as ProblemType, // unknown types pass through unchanged
    aspects: aspects.length === 8 ? [] : aspects,
    period: parsePeriod(p.validTimePeriod),
  };
  const level = parseLevel(p.dangerRatingValue);
  if (level) out.level = level;
  const sub = parseSubdivision(ch.subdivision);
  if (sub) out.sub = sub;
  withBounds(out, parseElevation(p.elevation));
  const coreText = typeof ch.coreZoneText === 'string' ? stripHtml(ch.coreZoneText) : '';
  if (coreText) out.coreText = coreText;
  const comment = commentText(p.comment);
  if (comment) out.comment = comment;
  return out;
}

/** One CAAML bulletin → RegionBulletin (without regions). Never throws. */
export function compactRegionBulletin(b: any, key: string): RegionBulletin {
  const danger = (Array.isArray(b?.dangerRatings) ? b.dangerRatings : [])
    .map(compactDangerRating)
    .filter((x: DangerRating | null): x is DangerRating => !!x);
  const problems = (Array.isArray(b?.avalancheProblems) ? b.avalancheProblems : [])
    .map(compactProblem)
    .filter((x: AvalancheProblem | null): x is AvalancheProblem => !!x);
  // SLF writes one text per group of problems (e.g. "dry": new snow + persistent weak layers) and repeats it
  // on every problem of the group. Keep it on the first problem only; later ones carry no comment.
  const seenComments = new Set<string>();
  for (const p of problems) {
    if (!p.comment) continue;
    if (seenComments.has(p.comment)) delete p.comment;
    else seenComments.add(p.comment);
  }
  const out: RegionBulletin = { key, danger, problems };
  const highlights = commentText(b?.highlights);
  if (highlights) out.highlights = highlights;
  const snowpack = commentText(b?.snowpackStructure);
  if (snowpack) out.snowpack = snowpack;
  const weather = commentText(b?.weatherForecast);
  if (weather) out.weather = weather;
  const tendency = commentText(b?.tendency);
  if (tendency) out.tendency = tendency;
  if (b?.unscheduled === true) out.unscheduled = true;
  return out;
}

/** Highest level (+ subdivision) of a list of ratings; null if empty. Subdivision order minus < neutral < plus. */
export function maxRating(ratings: readonly DangerRating[]): { level: DangerLevel; sub?: DangerSubdivision } | null {
  let best: DangerRating | null = null;
  for (const r of ratings) {
    if (!best || r.level > best.level || (r.level === best.level && subRank(r.sub) > subRank(best.sub))) best = r;
  }
  if (!best) return null;
  return best.sub ? { level: best.level, sub: best.sub } : { level: best.level };
}

export function subRank(s: DangerSubdivision | undefined): number {
  return s === 'plus' ? 2 : s === 'minus' ? 0 : 1;
}

function isoOrEmpty(v: unknown): string {
  if (typeof v !== 'string' || !v) return '';
  const t = Date.parse(v);
  return Number.isFinite(t) ? v : '';
}

function pickTime(values: string[], pick: 'min' | 'max'): string {
  let best = '';
  let bestT = pick === 'min' ? Infinity : -Infinity;
  for (const v of values) {
    const t = Date.parse(v);
    if (!Number.isFinite(t)) continue;
    if (pick === 'min' ? t < bestT : t > bestT) {
      bestT = t;
      best = v;
    }
  }
  return best;
}

/** Stable content signature of a compacted bulletin (everything but its key). */
function signature(b: RegionBulletin): string {
  return JSON.stringify({ ...b, key: '' });
}

/**
 * Compact the raw SLF CAAML v6 JSON. Defensive: missing/odd fields never throw;
 * a payload without bulletins yields an empty (but valid) summary.
 */
export function compactBulletin(raw: any, lang: string, fetchedAt: string): BulletinSummary {
  const list: any[] = Array.isArray(raw?.bulletins) ? raw.bulletins : Array.isArray(raw) ? raw : [];

  const bulletins: Record<string, RegionBulletin> = {};
  const regionToBulletin: Record<string, string> = {};
  const regionNames: Record<string, string> = {};
  const bySignature = new Map<string, string>();
  const pubs: string[] = [];
  const starts: string[] = [];
  const ends: string[] = [];
  const nexts: string[] = [];

  list.forEach((b, i) => {
    if (!b || typeof b !== 'object') return;
    const regions: any[] = Array.isArray(b.regions) ? b.regions : [];
    const ids = regions
      .map((r) => (typeof r?.regionID === 'string' ? r.regionID.trim() : ''))
      .filter((id) => id.length > 0);
    if (ids.length === 0) return;

    const id0 = b.bulletinID;
    const rawKey = (typeof id0 === 'string' || typeof id0 === 'number') && String(id0) ? String(id0) : `b${i}`;
    const compact = compactRegionBulletin(b, rawKey);
    // Merge identical bulletins (same danger, problems and texts) into one entry.
    const sig = signature(compact);
    const existing = bySignature.get(sig);
    let key: string;
    if (existing) {
      key = existing;
    } else {
      key = bulletins[rawKey] ? `${rawKey}-${i}` : rawKey;
      compact.key = key;
      bulletins[key] = compact;
      bySignature.set(sig, key);
    }

    for (const r of regions) {
      const id = typeof r?.regionID === 'string' ? r.regionID.trim() : '';
      if (!id) continue;
      if (typeof r.name === 'string' && r.name && !regionNames[id]) regionNames[id] = r.name;
      const prev = regionToBulletin[id];
      if (!prev) {
        regionToBulletin[id] = key;
      } else if (prev !== key) {
        // A region listed twice: keep the more severe bulletin (conservative).
        const a = maxRating(bulletins[prev].danger);
        const c = maxRating(compact.danger);
        if ((c?.level ?? 0) > (a?.level ?? 0)) regionToBulletin[id] = key;
      }
    }

    const pub = isoOrEmpty(b.publicationTime);
    if (pub) pubs.push(pub);
    const st = isoOrEmpty(b.validTime?.startTime);
    if (st) starts.push(st);
    const en = isoOrEmpty(b.validTime?.endTime);
    if (en) ends.push(en);
    const nx = isoOrEmpty(b.nextUpdate);
    if (nx) nexts.push(nx);
  });

  // Drop bulletins no region points to (possible after conflict resolution).
  const used = new Set(Object.values(regionToBulletin));
  for (const k of Object.keys(bulletins)) if (!used.has(k)) delete bulletins[k];

  const summary: BulletinSummary = {
    source: 'SLF',
    lang,
    fetchedAt,
    publicationTime: pickTime(pubs, 'max'),
    validFrom: pickTime(starts, 'min'),
    validTo: pickTime(ends, 'max'),
    regionToBulletin,
    regionNames,
    bulletins,
  };
  const next = pickTime(nexts, 'min');
  if (next) summary.nextUpdate = next;
  return summary;
}

/** The bulletin that applies to a region, or null. */
export function bulletinForRegion(summary: BulletinSummary | null | undefined, regionId: string): RegionBulletin | null {
  if (!summary || !regionId) return null;
  const key = summary.regionToBulletin[regionId];
  return key ? summary.bulletins[key] ?? null : null;
}

/** Counts used for logging / health checks. */
export function bulletinStats(summary: BulletinSummary): { regions: number; bulletins: number } {
  return { regions: Object.keys(summary.regionToBulletin).length, bulletins: Object.keys(summary.bulletins).length };
}
