import { distanceKm } from './format';
import type { SectionSearchFile, TourIndexEntry } from './types';

/**
 * Diacritic-insensitive tour search.
 * "Schärhorn", "Scharhorn" and "Schaerhorn" all match; "piz bernina" matches "Piz Bernina".
 */

/** Lower-case, strip accents, keep [a-z0-9] words separated by single spaces. */
export function normalize(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** German transliteration first (ä → ae), then normalise. */
function normalizeGerman(s: string): string {
  return normalize(
    s
      .replace(/[äÄ]/g, 'ae')
      .replace(/[öÖ]/g, 'oe')
      .replace(/[üÜ]/g, 'ue'),
  );
}

interface Doc {
  entry: TourIndexEntry;
  name: string; // normalised name (both spellings joined)
  nameWords: string[];
  all: string; // name + route + region, both spellings
}

export interface TourSearchIndex {
  docs: Doc[];
}

export function buildTourSearch(
  tours: TourIndexEntry[],
  regionNames: Record<string, string> = {},
): TourSearchIndex {
  const docs = tours.map((t) => {
    const name = bothSpellings(t.n);
    const region = regionNames[t.rg] ?? '';
    return {
      entry: t,
      name,
      nameWords: name.split(' '),
      all: ` ${name} ${bothSpellings(`${t.r} ${region}`)} `,
    };
  });
  return { docs };
}

/** Both spellings of a text (plain and German ä → ae), joined when they differ. */
function bothSpellings(s: string): string {
  const a = normalize(s);
  const b = normalizeGerman(s);
  return a === b ? a : `${a} ${b}`;
}

/** Score of a document for the normalised query `q` (words `tokens`), or -1 if a word matches nowhere in `all`. */
function score(name: string, nameWords: string[], all: string, q: string, tokens: string[]): number {
  let sc = 0;
  for (const tok of tokens) {
    if (!all.includes(tok)) return -1;
    if (nameWords.some((w) => w === tok)) sc += 40;
    else if (nameWords.some((w) => w.startsWith(tok))) sc += 25;
    else if (name.includes(tok)) sc += 10;
    else if (all.includes(` ${tok}`)) sc += 4;
    else sc += 1;
  }
  if (name.startsWith(q)) sc += 60;
  else if (name.includes(q)) sc += 20;
  return sc;
}

/** Returns up to `limit` tours ranked by how well they match `query`. Every query word must match somewhere. */
export function searchTours(index: TourSearchIndex, query: string, limit = 8): TourIndexEntry[] {
  const q = normalize(query);
  if (!q) return [];
  const tokens = q.split(' ');
  const scored: { doc: Doc; score: number }[] = [];
  for (const doc of index.docs) {
    const sc = score(doc.name, doc.nameWords, doc.all, q, tokens);
    if (sc >= 0) scored.push({ doc, score: sc });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.doc.entry.n.length - b.doc.entry.n.length ||
      b.doc.entry.el - a.doc.entry.el,
  );
  return scored.slice(0, limit).map((s) => s.doc.entry);
}

// ─────────────────────────── route sections ───────────────────────────

/**
 * One network section of a group: top (lat/lon/el), lowest point, gain; where its top lies from the summit it is
 * named after (its own nearest tour of the group's name, see nearestSummit; unknown when none is within reach).
 */
export interface SectionMember {
  id: string; // sn-<n>
  lat: number;
  lon: number;
  el: number;
  lo: number;
  g: number;
  distKm?: number; // summit → top
  dir?: string; // 8-point compass from the summit to the top ('N', 'NE', …)
}

/** The sections named "Route near <name>", nearest to their summit first. */
export interface SectionGroup {
  name: string; // summit name (the X of "Route near X")
  /** The index tour of that exact name most members lie near (see pickSummit); members are measured one by one. */
  summit?: { lat: number; lon: number };
  members: SectionMember[];
  elMin: number; // lowest / highest top of the members
  elMax: number;
}

interface SectionDoc {
  group: SectionGroup;
  name: string;
  nameWords: string[];
  all: string;
}

export interface SectionSearchIndex {
  docs: SectionDoc[];
}

/** Sections are only searched from this many characters (normalised): shorter queries would list hundreds. */
export const SECTION_QUERY_MIN = 3;

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
/** A section is named after the nearest SAC summit within 8 km of its top (+ margin: tour summit ≠ SAC target). */
const SUMMIT_REACH_KM = 8.5;

/**
 * An SAC route of the index: only those carry an SAC grade or time. The build named every section after the nearest
 * SAC route's summit; an unnamed tour of the same name (named after a place near its top, maybe with a "Von …" route
 * text from its start) can end somewhere else, so it is not the summit the section was named after.
 */
const isSacTour = (t: TourIndexEntry): boolean => !!t.d || !!t.t;

/**
 * The summit a section's top is measured from: the nearest SAC tour of the group's name within reach (the one the build
 * named it after), else the nearest tour of that name within reach, else none (a different peak of the same name, or
 * none in the index: no distance rather than a wrong one).
 */
function nearestSummit(cands: TourIndexEntry[], m: SectionMember): { t: TourIndexEntry; d: number } | undefined {
  let sac: { t: TourIndexEntry; d: number } | undefined;
  let any: { t: TourIndexEntry; d: number } | undefined;
  for (const t of cands) {
    const d = distanceKm(t.lat, t.lon, m.lat, m.lon);
    if (!(d <= SUMMIT_REACH_KM)) continue;
    if (!any || d < any.d) any = { t, d };
    if (isSacTour(t) && (!sac || d < sac.d)) sac = { t, d };
  }
  return sac ?? any;
}

/**
 * The tour of the group's name that its sections lie near: most members within reach, then an SAC tour, then the
 * highest, then the nearest. Only the group's `summit`; each member's distance comes from nearestSummit.
 */
function pickSummit(cands: TourIndexEntry[], members: SectionMember[]): TourIndexEntry | undefined {
  let best: TourIndexEntry | undefined;
  let bestNear = -1;
  let bestSac = 0;
  let bestSum = Infinity;
  for (const t of cands) {
    let near = 0;
    let sum = 0;
    for (const m of members) {
      const d = distanceKm(t.lat, t.lon, m.lat, m.lon);
      sum += d;
      if (d <= SUMMIT_REACH_KM) near++;
    }
    const sac = isSacTour(t) ? 1 : 0;
    // bestNear starts at -1, so `best` is set before it is compared
    if ((near - bestNear || sac - bestSac || t.el - best!.el || bestSum - sum) > 0) {
      best = t;
      bestNear = near;
      bestSac = sac;
      bestSum = sum;
    }
  }
  return best;
}

/** 8-point compass direction from a to b (local flat approximation, fine for a few km). */
export function compass8(aLat: number, aLon: number, bLat: number, bLon: number): string {
  const dy = bLat - aLat;
  const dx = (bLon - aLon) * Math.cos((((aLat + bLat) / 2) * Math.PI) / 180);
  const deg = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
  return COMPASS[Math.round(deg / 45) % 8];
}

export function buildSectionSearch(file: SectionSearchFile, tours: TourIndexEntry[]): SectionSearchIndex {
  const byName = new Map<string, TourIndexEntry[]>();
  for (const t of tours) {
    const list = byName.get(t.n);
    if (list) list.push(t);
    else byName.set(t.n, [t]);
  }
  const names = Array.isArray(file?.names) ? file.names : [];
  const groups: SectionMember[][] = names.map(() => []);
  for (const row of Array.isArray(file?.s) ? file.s : []) {
    const [n, k, lat, lon, el, lo, g] = row;
    if (!groups[k] || ![lat, lon, el, lo, g].every(Number.isFinite)) continue;
    groups[k].push({ id: `sn-${n}`, lat, lon, el, lo, g });
  }
  const docs: SectionDoc[] = [];
  names.forEach((name, k) => {
    const members = groups[k];
    if (!name || !members.length) return;
    const cands = byName.get(name) ?? [];
    for (const m of members) {
      const ref = nearestSummit(cands, m);
      if (!ref) continue;
      m.distKm = ref.d;
      m.dir = compass8(ref.t.lat, ref.t.lon, m.lat, m.lon);
    }
    const t = pickSummit(cands, members);
    const summit = t ? { lat: t.lat, lon: t.lon } : undefined;
    // Nearest to its summit first (unknown distance last), then the highest top.
    members.sort((a, b) => (a.distKm ?? Infinity) - (b.distKm ?? Infinity) || b.el - a.el || a.id.localeCompare(b.id));
    let elMin = Infinity;
    let elMax = -Infinity;
    for (const m of members) {
      elMin = Math.min(elMin, m.el);
      elMax = Math.max(elMax, m.el);
    }
    const norm = bothSpellings(name);
    docs.push({
      group: { name, summit, members, elMin, elMax },
      name: norm,
      nameWords: norm.split(' '),
      all: ` ${norm} `,
    });
  });
  return { docs };
}

/**
 * Up to `limit` section groups whose summit name matches every word of `query` (same scoring as tours; ties: the
 * bigger group first). Nothing below SECTION_QUERY_MIN characters.
 */
export function searchSections(index: SectionSearchIndex, query: string, limit = 3): SectionGroup[] {
  const q = normalize(query);
  if (q.length < SECTION_QUERY_MIN) return [];
  const tokens = q.split(' ');
  const scored: { doc: SectionDoc; score: number }[] = [];
  for (const doc of index.docs) {
    const sc = score(doc.name, doc.nameWords, doc.all, q, tokens);
    if (sc >= 0) scored.push({ doc, score: sc });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      b.doc.group.members.length - a.doc.group.members.length ||
      a.doc.group.name.length - b.doc.group.name.length ||
      a.doc.group.name.localeCompare(b.doc.group.name),
  );
  return scored.slice(0, limit).map((s) => s.doc.group);
}

/**
 * Camera that shows all the given section tops: centre and zoom for a map area of `width` × `height` px (Web
 * Mercator, 512 px tiles), with a margin for the lines below the tops. Zoom between 10 (lines drawn) and 13.
 */
export function sectionsView(
  members: { lat: number; lon: number }[],
  width: number,
  height: number,
): { lat: number; lon: number; zoom: number } | null {
  const pts = members.filter((m) => Number.isFinite(m.lat) && Number.isFinite(m.lon));
  if (!pts.length) return null;
  const mx = (lon: number) => (lon + 180) / 360;
  const my = (lat: number) => {
    const s = Math.sin((lat * Math.PI) / 180);
    return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
  };
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const p of pts) {
    x0 = Math.min(x0, mx(p.lon));
    x1 = Math.max(x1, mx(p.lon));
    y0 = Math.min(y0, my(p.lat));
    y1 = Math.max(y1, my(p.lat));
  }
  // Lines run up to a few km below their tops: frame at least ~3 km and add a third around the tops.
  const minSpan = 3 / 40075 / Math.cos((pts[0].lat * Math.PI) / 180);
  const sx = Math.max(x1 - x0, minSpan) * 1.35;
  const sy = Math.max(y1 - y0, minSpan) * 1.35;
  const z = Math.min(
    Math.log2(Math.max(120, width) / 512 / sx),
    Math.log2(Math.max(120, height) / 512 / sy),
  );
  const yc = (y0 + y1) / 2;
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - 2 * yc))) * 180) / Math.PI;
  const lon = ((x0 + x1) / 2) * 360 - 180;
  return { lat, lon, zoom: Math.max(10, Math.min(13, Number.isFinite(z) ? z : 12)) };
}
