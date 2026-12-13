#!/usr/bin/env node
/**
 * Rebuilds public/data/tour-lines.json (contract: TourLinesFile) from the committed tour data: the tours of
 * public/data/tours-index.json and the network sections already listed in tour-lines.json, each simplified from
 * its track in public/data/tours/<id>.json. Also rewrites src/data/section-summits.json (the section tops that
 * /api/weather serves) and public/data/sections-search.json (the named sections for the search) from the sections it
 * keeps, with the same generatedAt.
 *
 * Each section's one-line description (scripts/section-text.mjs) is generated here too: it becomes the section's `r`
 * in tour-lines.json and the `route` of its public/data/tours/sn-*.json, which also gets `joins` (the described tours
 * it meets, omitted when none). Only sn-*.json files whose route or joins change are rewritten, and only those two
 * keys; tour files (st-*.json) and the indexes are never touched. An empty line, one over 120 characters or one with a
 * denied word stops the script before it writes anything (exit code 1).
 *
 * Offline and quick (no downloads). The full pipeline (build-tours.mjs) writes all of this itself; this is the way to
 * refresh it without a rebuild.
 *
 *   node scripts/build-lines.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLines, sectionSearchFile, sectionSummitsFile } from './lines.mjs';
import { describeSections, sectionTextProblems } from './section-text.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'public', 'data');
const OUT = path.join(DATA, 'tour-lines.json');
const SUMMITS = path.join(ROOT, 'src', 'data', 'section-summits.json');
const SEARCH = path.join(DATA, 'sections-search.json');

function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

const index = JSON.parse(fs.readFileSync(path.join(DATA, 'tours-index.json'), 'utf8'));
let sections = [];
if (fs.existsSync(OUT)) {
  try {
    sections = JSON.parse(fs.readFileSync(OUT, 'utf8')).sections ?? [];
  } catch {
    sections = [];
  }
}

// every tour and section detail, read once: for the lines and for the section texts
const missing = [];
const detailFile = (id) => path.join(DATA, 'tours', `${id}.json`);
function load(entries) {
  const items = [];
  for (const e of entries) {
    const file = detailFile(e.id);
    if (!fs.existsSync(file)) {
      missing.push(e.id);
      continue;
    }
    items.push({ e, d: JSON.parse(fs.readFileSync(file, 'utf8')) });
  }
  return items;
}
const tourItems = load(index.tours);
const sectionItems = load(sections);

const lines = buildLines([...tourItems, ...sectionItems].map(({ e, d }) => ({ id: e.id, lat: d.lat, lon: d.lon })));
const keep = new Set(lines.map(([id]) => id));
const kept = sectionItems.filter(({ e }) => keep.has(e.id));

// section texts: check them all before writing anything
const described = describeSections(tourItems, kept);
const bad = described.flatMap((r) => sectionTextProblems(r.text).map((p) => `${r.id}: ${p} — ${JSON.stringify(r.text)}`));
if (bad.length) {
  console.error(`section texts: ${bad.length} problems, nothing written:\n  ${bad.slice(0, 20).join('\n  ')}`);
  process.exit(1);
}

const out = {
  v: 1,
  generatedAt: new Date().toISOString(),
  lines,
  sections: kept.map(({ e }, i) => ({ ...e, r: described[i].text })),
};

// the section detail files first (route = r, joins), only where they change
let rewritten = 0;
kept.forEach(({ e, d }, i) => {
  const { text, joins } = described[i];
  if (d.route === text && JSON.stringify(d.joins ?? []) === JSON.stringify(joins)) return;
  d.route = text;
  if (joins.length) d.joins = joins;
  else delete d.joins;
  writeAtomic(detailFile(e.id), JSON.stringify(d));
  rewritten++;
});

const json = JSON.stringify(out);
// the section tops next: a section in tour-lines.json without its top here would get no weather forecast
writeAtomic(SUMMITS, JSON.stringify(sectionSummitsFile(out.sections, out.generatedAt)));
const search = sectionSearchFile(out.sections, out.generatedAt);
writeAtomic(SEARCH, JSON.stringify(search));
writeAtomic(OUT, json);
const withJoins = described.filter((r) => r.joins.length).length;
console.log(
  `tour-lines.json: ${lines.length} lines (${out.sections.length} sections), ${(json.length / 1024).toFixed(0)} KB; section-summits.json: ${out.sections.length} points; sections-search.json: ${search.s.length} sections (${search.names.length} names); ` +
    `section texts: ${described.length} (${new Set(described.map((r) => r.text)).size} distinct, ${withJoins} with joins), ${rewritten} sn-*.json rewritten` +
    (missing.length ? ` — ${missing.length} without a track file: ${missing.slice(0, 5).join(', ')}` : ''),
);
if (missing.length) process.exitCode = 1;
