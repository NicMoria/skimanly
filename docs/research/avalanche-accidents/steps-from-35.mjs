/**
 * Avoidable steps of every tour counted from 35 degrees (class 2) on, for the level 3 part of backtest.py. The app itself
 * only stores steps from 40 degrees (scripts/steep-steps.mjs). Needs the slope tiles: run scripts/build-steps.mjs first.
 *   node steps-from-35.mjs <out.json> [shard/of]
 */
import fs from 'node:fs';
import { trackSteps } from '../../../scripts/build-tours.mjs';

const dir = new URL('../../../public/data/tours/', import.meta.url);
const [, , out, shard = '0/1'] = process.argv;
const [si, sn] = shard.split('/').map(Number);
const files = fs.readdirSync(dir).filter((f) => f.startsWith('st-')).sort();
const res = {};
for (let i = Math.floor((files.length * si) / sn); i < Math.floor((files.length * (si + 1)) / sn); i++) {
  const d = JSON.parse(fs.readFileSync(new URL(files[i], dir), 'utf8'));
  const st = trackSteps(d, 2);
  if (st) res[d.id] = st;
}
fs.writeFileSync(out, JSON.stringify(res));
