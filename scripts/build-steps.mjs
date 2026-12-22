#!/usr/bin/env node
/**
 * Finds the avoidable steep steps (scripts/steep-steps.mjs) of the committed tours and network sections without a full
 * rebuild: writes `st` into public/data/tours/<id>.json (omitted when a track has none) and the matching `fs` groups into
 * src/data/tours-index.full.json. Nothing else changes, and only files whose steps change are rewritten.
 *
 * Needs the swisstopo slope tiles around the steep samples; missing ones are downloaded into scripts/.cache (like the
 * full build, about 7,000 tiles / 90 MB on a cold cache). build-tours.mjs writes the same fields itself.
 *
 *   node scripts/build-steps.mjs [--check]     --check: compare only, exit code 1 if a committed file differs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { slopeOpened, slopeTileKeys, trackSteps } from './build-tours.mjs';
import { stepGroups, stepProblems } from './steep-steps.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOURS = path.join(ROOT, 'public', 'data', 'tours');
const FULL = path.join(ROOT, 'src', 'data', 'tours-index.full.json');
const CHECK = process.argv.includes('--check');

function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

const details = fs
  .readdirSync(TOURS)
  .filter((f) => /^s[tn]-\d+\.json$/.test(f))
  .map((f) => JSON.parse(fs.readFileSync(path.join(TOURS, f), 'utf8')));
// neighbours on the map next to each other: the opened tiles stay in memory
const key = (d) => Math.floor(d.lat[d.lat.length >> 1] * 20) * 1e4 + d.lon[d.lon.length >> 1] * 20;
details.sort((a, b) => key(a) - key(b));

const keys = new Set();
for (const d of details) if (d.sc.some((c) => c >= 3)) for (let i = 0; i < d.lat.length; i++) slopeTileKeys(d.lat[i], d.lon[i], keys);
await slopeOpened.download(keys, 'slope tiles z14 (steps)');

const byId = new Map();
const changed = [];
const problems = [];
for (const d of details) {
  const { st: old, wz, stations, joins, ...rest } = d;
  const st = trackSteps(d);
  const out = { ...rest, ...(st ? { st } : {}), wz, stations, ...(joins ? { joins } : {}) };
  byId.set(d.id, out);
  problems.push(...stepProblems(out));
  if (JSON.stringify(old) !== JSON.stringify(st ?? undefined)) changed.push(out);
}
if (problems.length) {
  console.error(`steps: ${problems.length} problems, nothing written:\n  ${problems.slice(0, 20).join('\n  ')}`);
  process.exit(1);
}

const index = JSON.parse(fs.readFileSync(FULL, 'utf8'));
const before = JSON.stringify(index);
for (const t of index.tours) {
  const fsGroups = stepGroups(byId.get(t.id));
  delete t.fs;
  if (fsGroups.length) t.fs = fsGroups;
}
const after = JSON.stringify(index);
const count = (p) => details.filter((d) => d.id.startsWith(p) && byId.get(d.id).st).length;
console.log(`steps: ${count('st-')} tours and ${count('sn-')} sections with an avoidable step; ${changed.length} detail files ${CHECK ? 'differ' : 'rewritten'}, index ${before === after ? 'unchanged' : CHECK ? 'differs' : 'rewritten'}`);
if (CHECK) process.exit(changed.length || before !== after ? 1 : 0);
for (const d of changed) writeAtomic(path.join(TOURS, `${d.id}.json`), JSON.stringify(d));
if (before !== after) writeAtomic(FULL, after);
