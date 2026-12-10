#!/usr/bin/env node
/**
 * Rebuilds public/data/tour-lines.json (contract: TourLinesFile) from the committed tour data: the tours of
 * public/data/tours-index.json and the network sections already listed in tour-lines.json, each simplified from
 * its track in public/data/tours/<id>.json. Also rewrites src/data/section-summits.json (the section tops that
 * /api/weather serves) and public/data/sections-search.json (the named sections for the search) from the sections it
 * keeps, with the same generatedAt. The full pipeline (build-tours.mjs) writes all three itself; this is the quick way
 * to refresh them without a rebuild.
 *
 *   node scripts/build-lines.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLines, sectionSearchFile, sectionSummitsFile } from './lines.mjs';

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

const ids = [...index.tours.map((t) => t.id), ...sections.map((s) => s.id)];
const missing = [];
function* tracks() {
  for (const id of ids) {
    const file = path.join(DATA, 'tours', `${id}.json`);
    if (!fs.existsSync(file)) {
      missing.push(id);
      continue;
    }
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    yield { id, lat: d.lat, lon: d.lon };
  }
}
const lines = buildLines(tracks());
const keep = new Set(lines.map(([id]) => id));
const out = {
  v: 1,
  generatedAt: new Date().toISOString(),
  lines,
  sections: sections.filter((s) => keep.has(s.id)),
};
const json = JSON.stringify(out);
// the section tops first: a section in tour-lines.json without its top here would get no weather forecast
writeAtomic(SUMMITS, JSON.stringify(sectionSummitsFile(out.sections, out.generatedAt)));
const search = sectionSearchFile(out.sections, out.generatedAt);
writeAtomic(SEARCH, JSON.stringify(search));
writeAtomic(OUT, json);
console.log(
  `tour-lines.json: ${lines.length} lines (${out.sections.length} sections), ${(json.length / 1024).toFixed(0)} KB; section-summits.json: ${out.sections.length} points; sections-search.json: ${search.s.length} sections (${search.names.length} names)` +
    (missing.length ? ` — ${missing.length} without a track file: ${missing.slice(0, 5).join(', ')}` : ''),
);
if (missing.length) process.exitCode = 1;
