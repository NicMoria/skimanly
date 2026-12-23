#!/usr/bin/env node
/**
 * Refreshes the heights and aspects of the committed tours and network sections from swissALTIRegio (heights.mjs)
 * without a full rebuild, with everything that follows from them: `el`, `asp`, start and summit height and climb in
 * public/data/tours/<id>.json; `el`, `g`, `lo`, `hi` and the terrain fingerprints (`f`, `rr`, `fs`, `fu`) in both indexes; the
 * section entries of tour-lines.json, their texts, summits and search list (build-lines.mjs, run at the end).
 *
 * The tours themselves stay as they are: lines, direction, summit sample, slope classes, names and stations. Uses the
 * same functions as build-tours.mjs, which writes the same values itself. Downloads about 3,300 height tiles (once, into
 * scripts/.cache) and swisstopo's route file, for the tours whose climb or summit height SAC does not give.
 *
 *   node scripts/build-heights.mjs [--check]     --check: compare only, exit code 1 if a committed file differs
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fingerprint, heights, publicEntry, regionRanges, routeRows, summitAndGain } from './build-tours.mjs';
import { aboveGroups } from './above.mjs';
import { HEIGHTS_SOURCE } from './heights.mjs';
import { stepGroups } from './steep-steps.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = path.join(ROOT, 'public', 'data');
const TOURS = path.join(DATA, 'tours');
const FULL = path.join(ROOT, 'src', 'data', 'tours-index.full.json');
const PUBLIC = path.join(DATA, 'tours-index.json');
const LINES = path.join(DATA, 'tour-lines.json');
const CHECK = process.argv.includes('--check');

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

const [index, pub, lines] = [FULL, PUBLIC, LINES].map(read);
const { rows, dataDate } = await routeRows();
if (!index.source.includes(`skitouren (${dataDate})`)) {
  console.error(`heights: swisstopo has newer routes (${dataDate}) than the committed tours (${index.source.slice(0, 60)}…): run build-tours.mjs`);
  process.exit(1);
}
const rowOf = new Map(rows.map((r) => [`st-${r.fid}`, r]));

const entries = [...index.tours, ...lines.sections];
const details = entries.map((e) => read(path.join(TOURS, `${e.id}.json`)));
await heights.load(details, { onProgress: (n, of) => n % 500 === 0 && console.log(`  height tiles ${n}/${of}`) });

const changed = [];
entries.forEach((e, k) => {
  const d = details[k];
  const before = JSON.stringify([d, e]);
  Object.assign(d, heights.track(d));
  const si = d.lat.findIndex((la, i) => la === d.summit.lat && d.lon[i] === d.summit.lon);
  const { el, gain } = summitAndGain(rowOf.get(e.id) ?? {}, d.el, si);
  d.start.el = d.el[0];
  d.summit.el = el;
  d.gain = gain;
  Object.assign(e, { el, g: gain, lo: Math.min(...d.el), hi: Math.max(...d.el) });
  if ('f' in e) {
    e.f = fingerprint(d);
    e.rr = regionRanges(d.ri, d.el);
    if (d.st) e.fs = stepGroups(d);
    if (e.fu) e.fu = aboveGroups(d); // the slopes above are read off the same model: only the track's height and aspect can move
  }
  if (JSON.stringify([d, e]) !== before) changed.push(d);
});

const source = index.source.replace(/; [^;]*(?=; slope classes:)/, `; heights and aspects: ${HEIGHTS_SOURCE}`);
const same = !changed.length && source === index.source;
console.log(`heights: ${changed.length} of ${entries.length} tours and sections ${CHECK ? 'differ' : 'rewritten'}`);
if (same) process.exit(0);
if (CHECK) process.exit(1);

for (const d of changed) writeAtomic(path.join(TOURS, `${d.id}.json`), JSON.stringify(d));
const stamp = { generatedAt: new Date().toISOString(), source };
writeAtomic(FULL, JSON.stringify(Object.assign(index, stamp)));
writeAtomic(PUBLIC, JSON.stringify(Object.assign(pub, stamp, { tours: index.tours.map(publicEntry) })));
writeAtomic(LINES, JSON.stringify(lines));
execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-lines.mjs')], { stdio: 'inherit' });
