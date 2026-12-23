#!/usr/bin/env node
/**
 * Measures the slope right above every committed tour and network section (scripts/above.mjs) without a full rebuild:
 * writes `up` and `up100` into public/data/tours/<id>.json and the matching `fu` groups into
 * src/data/tours-index.full.json. Nothing else changes, and only files whose values change are rewritten.
 *
 * Needs swisstopo's slope tiles and height tiles around the tracks; missing ones are downloaded into scripts/.cache.
 * build-tours.mjs writes the same fields itself.
 *
 *   node scripts/build-above.mjs [--check]     --check: compare only, exit code 1 if a committed file differs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { ABOVE_REACH_M, aboveGroups, aboveProblems } from './above.mjs';
import { heights, slopeOpened, slopeTileKeys, trackAbove } from './build-tours.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOURS = path.join(ROOT, 'public', 'data', 'tours');
const FULL = path.join(ROOT, 'src', 'data', 'tours-index.full.json');
const THREADS = 3;

const read = (id) => JSON.parse(fs.readFileSync(path.join(TOURS, `${id}.json`), 'utf8'));
function writeAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

if (!isMainThread) {
  const tracks = workerData.map(read);
  await heights.load(tracks, { reach: ABOVE_REACH_M }); // from the cache: the main thread has downloaded everything
  for (const d of tracks) parentPort.postMessage([d.id, trackAbove(d)]);
} else {
  const CHECK = process.argv.includes('--check');
  const ids = fs.readdirSync(TOURS).filter((f) => /^s[tn]-\d+\.json$/.test(f)).map((f) => f.slice(0, -5)); // prettier-ignore
  const details = ids.map(read);
  const keys = new Set();
  for (const d of details) d.lat.forEach((lat, i) => slopeTileKeys(lat, d.lon[i], keys));
  await slopeOpened.download(keys, 'slope tiles z14 (above)');
  await heights.load(details, { reach: ABOVE_REACH_M, onProgress: (n, of) => n % 500 === 0 && console.log(`  height tiles ${n}/${of}`) });
  heights.tiles.clear();

  // neighbours on the map go to the same thread: their tiles stay in memory
  const key = (d) => Math.floor(d.lat[d.lat.length >> 1] * 20) * 1e4 + d.lon[d.lon.length >> 1] * 20;
  const order = [...details].sort((a, b) => key(a) - key(b)).map((d) => d.id);
  const found = new Map();
  const share = Math.ceil(order.length / THREADS);
  await Promise.all(
    Array.from({ length: THREADS }, (_, k) => {
      const part = order.slice(k * share, (k + 1) * share);
      return new Promise((resolve, reject) => {
        const w = new Worker(fileURLToPath(import.meta.url), { workerData: part });
        w.on('message', ([id, v]) => found.set(id, v));
        w.on('error', reject);
        w.on('exit', (code) => (code || part.some((id) => !found.has(id)) ? reject(new Error(`thread ${k} ended early (${code})`)) : resolve()));
      });
    }),
  );

  const byId = new Map();
  const changed = [];
  const problems = [];
  for (const d of details) {
    const { up, up100, ...rest } = d;
    // the fields in the order build-tours.mjs writes them: right after `ri`
    const out = Object.fromEntries(Object.entries(rest).flatMap(([k, v]) => (k === 'ri' ? [[k, v], ...Object.entries(found.get(d.id))] : [[k, v]])));
    byId.set(d.id, out);
    problems.push(...aboveProblems(out));
    if (JSON.stringify(d) !== JSON.stringify(out)) changed.push(out);
  }
  if (problems.length) {
    console.error(`above: ${problems.length} problems, nothing written:\n  ${problems.slice(0, 20).join('\n  ')}`);
    process.exit(1);
  }
  const index = JSON.parse(fs.readFileSync(FULL, 'utf8'));
  const before = JSON.stringify(index);
  for (const t of index.tours) {
    delete t.fu;
    const fu = aboveGroups(byId.get(t.id));
    if (fu.length) t.fu = fu;
  }
  const after = JSON.stringify(index);
  console.log(`above: ${index.tours.filter((t) => t.fu).length} of ${index.tours.length} tours pass right below ≥ 35°; ${changed.length} detail files ${CHECK ? 'differ' : 'rewritten'}, index ${before === after ? 'unchanged' : CHECK ? 'differs' : 'rewritten'}`);
  if (CHECK) process.exit(changed.length || before !== after ? 1 : 0);
  for (const d of changed) writeAtomic(path.join(TOURS, `${d.id}.json`), JSON.stringify(d));
  if (before !== after) writeAtomic(FULL, after);
}
