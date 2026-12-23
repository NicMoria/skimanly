/**
 * The slope above the track: the steep ground an avalanche would slide down from onto a track point. Used by
 * build-tours.mjs (full build) and build-above.mjs (refresh of the committed files); rated in src/lib/risk.ts, rule 5d.
 *
 * `nc` only says how steep the ground is within 75 m, whether it lies above or below the track. This looks up the fall
 * line instead: from the track to every neighbour pixel that is higher and drains into the ones found so far. Only
 * ground seen from the track at 25° or more counts; what lies lower than that runs out before it gets there.
 *
 * Why: along tours that pass an accident, stretches with ≥ 35° right above are where it happened far more often than
 * elsewhere on the same tour (docs/research/avalanche-accidents/BACKTEST.md, section 9).
 */
import { sampleLen } from './steep-steps.mjs';

/** Right above: counts for the verdict. */
export const ABOVE_M = 50;
/** A turnaround also keeps clear of red ground this far above. */
export const ABOVE_FAR_M = 100;
/** Everything slopeAbove reads lies within this of the point (plus the reader's own margin). */
export const ABOVE_REACH_M = ABOVE_FAR_M + 20;
const MIN_ANGLE = Math.tan((25 * Math.PI) / 180);
/** From 35° (slope class 2). */
export const ABOVE_MIN_CLASS = 2;
const PX = 10; // metres per pixel of the height model
const HERE_M = 15; // the ground the track itself is on
const R = ABOVE_FAR_M / PX + 2;
const W = 2 * R + 1;
const NEIGHBOURS = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]]; // [col, row], N clockwise // prettier-ignore

/** Compass direction (rad, 0 = N, clockwise) a height pixel faces, null when flat. */
function facing(at, c, r) {
  const z = (dc, dr) => at(c + dc, r + dr);
  const e = z(1, -1) + 2 * z(1, 0) + z(1, 1) - (z(-1, -1) + 2 * z(-1, 0) + z(-1, 1));
  const n = z(-1, -1) + 2 * z(0, -1) + z(1, -1) - (z(-1, 1) + 2 * z(0, 1) + z(1, 1));
  if (!Number.isFinite(e + n)) throw new Error('slope above: no height');
  return e || n ? Math.atan2(-e, -n) : null;
}

/**
 * [within ABOVE_M, within ABOVE_FAR_M] of a track point, each 0 (nothing ≥ 35° above) or class + 8 × directions: the
 * steepest slope class (2–5) and a bit mask of the ways this ground faces (bit 0 = N, 1 = NE … 7 = NW).
 *
 * at(col, row) → height; x, y: the point in the height model (heights.mjs); classAt(east, north) → class of the opened
 * slope map, metres from the point.
 */
export function slopeAbove({ at: read, x, y, classAt }) {
  const c0 = Math.floor(x / PX);
  const r0 = Math.floor(-y / PX);
  // every height and direction is needed several times: keep them for this point
  const kept = new Map();
  const at = (c, r) => {
    const k = (r - r0) * 1024 + (c - c0);
    let z = kept.get(k);
    if (z === undefined) kept.set(k, (z = read(c, r)));
    return z;
  };
  const faces = new Map();
  const face = (c, r) => {
    const k = (r - r0) * 1024 + (c - c0);
    let f = faces.get(k);
    if (f === undefined) faces.set(k, (f = facing(at, c, r)));
    return f;
  };
  const seen = new Uint8Array(W * W);
  const queue = [];
  const add = (c, r) => {
    const k = (r - r0 + R) * W + (c - c0 + R);
    if (Math.abs(c - c0) > R || Math.abs(r - r0) > R || seen[k]) return;
    seen[k] = 1;
    queue.push([c, r]);
  };
  for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) add(c0 + dc, r0 + dr);
  const z0 = at(c0, r0);
  if (!Number.isFinite(z0)) throw new Error('slope above: no height');
  const cls = [0, 0];
  const dirs = [0, 0];
  for (let q = 0; q < queue.length; q++) {
    const [c, r] = queue[q];
    const e = (c + 0.5) * PX - x;
    const n = -(r + 0.5) * PX - y;
    const dist = Math.hypot(e, n);
    if (dist > ABOVE_FAR_M) continue;
    const z = at(c, r);
    const k = classAt(e, n);
    if (k >= ABOVE_MIN_CLASS && (dist < HERE_M || z - z0 >= dist * MIN_ANGLE)) {
      const f = face(c, r);
      const bit = f === null ? 0xff : 1 << ((Math.round(f / (Math.PI / 4)) + 8) % 8);
      for (const ring of dist <= ABOVE_M ? [0, 1] : [1]) {
        cls[ring] = Math.max(cls[ring], k);
        dirs[ring] |= bit;
      }
    }
    NEIGHBOURS.forEach(([dc, dr], i) => {
      const higher = at(c + dc, r + dr);
      if (!Number.isFinite(higher)) throw new Error('slope above: no height');
      if (higher <= z) return;
      const f = face(c + dc, r + dr);
      if (f === null) return;
      const down = ((i + 4) % 8) * (Math.PI / 4); // from the neighbour back to this pixel
      if (Math.cos(f - down) >= Math.SQRT1_2 - 1e-9) add(c + dc, r + dr); // it drains here, ± 45°
    });
  }
  return cls.map((k, ring) => (k ? k + 8 * dirs[ring] : 0));
}

/**
 * TourIndexEntry.fu: where a track under 35° has steeper ground right above it, summed into flat groups
 * [regionIdx, elevBand, aspectIdx, sc, class above, directions above, metres] (same as aboveFromDetail in risk.ts).
 */
export function aboveGroups({ up, el, asp, sc, ri, d }) {
  const groups = new Map();
  for (let i = 0; i < up.length; i++) {
    if (!up[i] || sc[i] >= ABOVE_MIN_CLASS) continue;
    const key = [ri[i], Math.floor(el[i] / 100), asp[i], sc[i], up[i] & 7, up[i] >> 3];
    const k = key.join('|');
    if (!groups.has(k)) groups.set(k, { key, m: 0 });
    groups.get(k).m += sampleLen(d, i);
  }
  return [...groups.values()]
    .filter((g) => Math.round(g.m) >= 1)
    .sort((a, b) => a.key.map((v, j) => v - b.key[j]).find((v) => v) ?? 0)
    .flatMap((g) => [...g.key, Math.round(g.m)]);
}

/** Problems of a detail record's up and up100 arrays ([] = fine). */
export function aboveProblems(d) {
  const out = [];
  for (const k of ['up', 'up100']) {
    const a = d[k];
    if (!Array.isArray(a) || a.length !== d.sc.length) out.push(`${d.id}: array ${k} length ${a?.length} ≠ ${d.sc.length}`);
    else {
      const bad = a.filter((v) => v !== 0 && !(Number.isInteger(v) && (v & 7) >= ABOVE_MIN_CLASS && (v & 7) <= 5 && v >> 3 >= 1 && v >> 3 <= 255)).length;
      if (bad) out.push(`${d.id}: ${bad} ${k} values outside their range`);
    }
  }
  if (out.length) return out;
  if (d.up.some((v, i) => (v & 7) > (d.up100[i] & 7) || (v >> 3) & ~(d.up100[i] >> 3))) out.push(`${d.id}: more within 50 m than within 100 m above`);
  if (d.up.some((v, i) => (v & 7) > d.nc[i])) out.push(`${d.id}: up steeper than nc`);
  return out;
}
