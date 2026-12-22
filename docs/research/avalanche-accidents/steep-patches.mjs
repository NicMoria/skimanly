/**
 * Steep patch around each point of a CSV (id,lat,lon): max slope class within seedM, and for >=30, >=35, >=40 and >=45
 * degrees the size of the connected patch there (area m2, extent m, 1 = larger than the search limit).
 *   node steep-patches.mjs <points.csv> <out.csv> <seedM> [shard/of]
 * Slope raster: swisstopo hangneigung-ueber_30 z14, opened like in scripts/build-tours.mjs; the tiles must be in
 * scripts/.cache (gitignored). Gaps of up to 2 px (about 13 m) do not separate two patches.
 */
import fs from 'node:fs';
import { slopeClassAt, slopePixel } from '../../../scripts/build-tours.mjs';

const GAP_PX = 2;
const MAX_PX = 3000;
const [, , inp, out, seedM, shard = '0/1'] = process.argv;
const [si, sn] = shard.split('/').map(Number);

function patch(px, py, T, R) {
  const seen = new Set();
  const q = [];
  const push = (x, y) => {
    const k = x * 4194304 + y;
    if (seen.has(k)) return;
    seen.add(k);
    if (slopeClassAt(x, y) >= T) q.push(x, y);
  };
  for (let y = Math.floor(py - R); y <= py + R; y++)
    for (let x = Math.floor(px - R); x <= px + R; x++) if ((x + 0.5 - px) ** 2 + (y + 0.5 - py) ** 2 <= R * R) push(x, y);
  if (!q.length) return null;
  let [x0, x1, y0, y1, n] = [Infinity, -Infinity, Infinity, -Infinity, 0];
  for (let i = 0; i < q.length; i += 2) {
    const [x, y] = [q[i], q[i + 1]];
    n++;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
    if (n > MAX_PX) return { n, e: Math.max(x1 - x0, y1 - y0) + 1, capped: 1 };
    for (let dy = -GAP_PX - 1; dy <= GAP_PX + 1; dy++) for (let dx = -GAP_PX - 1; dx <= GAP_PX + 1; dx++) if (dx || dy) push(x + dx, y + dy);
  }
  return { n, e: Math.max(x1 - x0, y1 - y0) + 1, capped: 0 };
}

const rows = fs.readFileSync(inp, 'utf8').trim().split('\n').slice(1);
const o = ['id,class,area30,extent30,more30,area35,extent35,more35,area40,extent40,more40,area45,extent45,more45'];
rows.forEach((row, i) => {
  if (i % sn !== si) return;
  const [id, lat, lon] = row.split(',');
  const { px, py, res } = slopePixel(+lat, +lon);
  const R = +seedM / res;
  let mx = 0;
  for (let y = Math.floor(py - R); y <= py + R; y++)
    for (let x = Math.floor(px - R); x <= px + R; x++) if ((x + 0.5 - px) ** 2 + (y + 0.5 - py) ** 2 <= R * R) mx = Math.max(mx, slopeClassAt(x, y));
  const r = [id, mx];
  for (let T = 1; T <= 4; T++) {
    const p = T <= mx ? patch(px, py, T, R) : null;
    r.push(...(p ? [Math.round(p.n * res * res), Math.round(p.e * res), p.capped] : [0, 0, 0]));
  }
  o.push(r.join(','));
});
fs.writeFileSync(out, `${o.join('\n')}\n`);
