import type { TourIndexEntry } from './types';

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
    const n1 = normalize(t.n);
    const n2 = normalizeGerman(t.n);
    const name = n1 === n2 ? n1 : `${n1} ${n2}`;
    const region = regionNames[t.rg] ?? '';
    const rest = `${t.r} ${region}`;
    const r1 = normalize(rest);
    const r2 = normalizeGerman(rest);
    return {
      entry: t,
      name,
      nameWords: name.split(' '),
      all: ` ${name} ${r1 === r2 ? r1 : `${r1} ${r2}`} `,
    };
  });
  return { docs };
}

/** Returns up to `limit` tours ranked by how well they match `query`. Every query word must match somewhere. */
export function searchTours(index: TourSearchIndex, query: string, limit = 8): TourIndexEntry[] {
  const q = normalize(query);
  if (!q) return [];
  const tokens = q.split(' ');
  const scored: { doc: Doc; score: number }[] = [];
  for (const doc of index.docs) {
    let score = 0;
    let ok = true;
    for (const tok of tokens) {
      if (!doc.all.includes(tok)) {
        ok = false;
        break;
      }
      if (doc.nameWords.some((w) => w === tok)) score += 40;
      else if (doc.nameWords.some((w) => w.startsWith(tok))) score += 25;
      else if (doc.name.includes(tok)) score += 10;
      else if (doc.all.includes(` ${tok}`)) score += 4;
      else score += 1;
    }
    if (!ok) continue;
    if (doc.name.startsWith(q)) score += 60;
    else if (doc.name.includes(q)) score += 20;
    scored.push({ doc, score });
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      a.doc.entry.n.length - b.doc.entry.n.length ||
      b.doc.entry.el - a.doc.entry.el,
  );
  return scored.slice(0, limit).map((s) => s.doc.entry);
}
