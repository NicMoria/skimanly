/**
 * Short, avoidable steep steps on a track ("a small step with a way around it"), as opposed to sustained or repeated
 * steep terrain. Pure geometry on the slope-class raster of the build (swisstopo hangneigung-ueber_30, z14, ≈ 6.6 m/px);
 * offline only. The risk engine decides what a step is worth on a given day (ARCHITECTURE.md rule 6b).
 *
 * For a slope class T (3 = ≥ 40°, 4 = ≥ 45°, 5 = ≥ 50°) a step is a run of neighbouring samples with sc ≥ T that
 *  - is short: at most STEP_MAX_M of track,
 *  - stands alone: no other sample with sc ≥ T within STEP_APART_M of track before or after it,
 *  - has a way around: from the track just before to the track just after it, over ground below class T, never closer
 *    than STEP_CLEAR_PX to ground of class T, within STEP_ASIDE_M of the step and at most STEP_DETOUR_M long.
 * At most STEP_MAX_COUNT of them per tour: more is one after another, and then none counts. Never a step: one at the very
 * start or end of the track, one that holds the summit, or one where the track turns back on itself (you go there on
 * purpose, so there is no way around it). Class 2 (35–40°) is left out: it is only red from level 3 on, where SLF's method
 * looks at the whole slope and a way around is no relief.
 * classAt must give the steeper of the smoothed (opened) and the original raster: the smoothing removes bands narrower than
 * ~33 m, and nobody walks through a rock band. Unknown ground (tile not downloaded) is class 5: never a way around.
 */
export const STEP_MIN_CLASS = 3;
export const STEP_MAX_M = 65; // two 30 m samples
export const STEP_APART_M = 200;
export const STEP_MAX_COUNT = 2;
export const STEP_CLEAR_PX = 2; // ≈ 13 m
export const STEP_ASIDE_M = 75;
export const STEP_DETOUR_M = 250;
const STEP_TURN_M = 15; // the track just before and just after the step this close together: it turns back there
const STEP_END_M = 20; // the way around starts and ends within this distance of the track

/** Farthest ground from the track that wayAround looks at (m, without the raster's own opening). */
export const STEP_REACH_M = STEP_ASIDE_M + 7 * (STEP_CLEAR_PX + 1);

/** Length of track that sample i stands for (same weighting as the fingerprint). */
export function sampleLen(d, i) {
  const a = i > 0 ? Math.max(0, d[i] - d[i - 1]) : 0;
  const b = i < d.length - 1 ? Math.max(0, d[i + 1] - d[i]) : 0;
  return (a + b) / 2;
}

/**
 * Is there a way around samples i0..i1 below class T? xy(i) → [px, py] global pixel of sample i, classAt(x, y) → class.
 * res: metres per pixel.
 */
export function wayAround({ xy, classAt, res, n }, i0, i1, T) {
  if (i0 < 1 || i1 > n - 2) return false;
  const run = [];
  for (let i = i0 - 1; i <= i1 + 1; i++) run.push(xy(i));
  const [ax, ay] = run[0];
  const [bx, by] = run[run.length - 1];
  if (Math.hypot(ax - bx, ay - by) * res < STEP_TURN_M) return false;
  const aside = STEP_ASIDE_M / res;
  const end = STEP_END_M / res;
  const near = (x, y, pts, r) => pts.some(([a, b]) => (x + 0.5 - a) ** 2 + (y + 0.5 - b) ** 2 <= r * r);
  const clearMemo = new Map();
  const clear = (x, y) => {
    const k = x * 4194304 + y; // z14 global pixels < 2^22
    let v = clearMemo.get(k);
    if (v === undefined) {
      v = near(x, y, run, aside);
      for (let dy = -STEP_CLEAR_PX; v && dy <= STEP_CLEAR_PX; dy++)
        for (let dx = -STEP_CLEAR_PX; v && dx <= STEP_CLEAR_PX; dx++) if (classAt(x + dx, y + dy) >= T) v = false;
      clearMemo.set(k, v);
    }
    return v;
  };
  const before = [xy(i0 - 1), ...(i0 >= 2 ? [xy(i0 - 2)] : [])];
  const after = [xy(i1 + 1), ...(i1 + 2 < n ? [xy(i1 + 2)] : [])];
  // Dijkstra with bucketed distances (steps of 1 and √2 px), bounded by STEP_DETOUR_M.
  const maxPx = STEP_DETOUR_M / res;
  const dist = new Map();
  const buckets = [];
  const push = (x, y, c) => {
    if (c > maxPx) return;
    const k = x * 4194304 + y;
    const old = dist.get(k);
    if (old !== undefined && old <= c) return;
    dist.set(k, c);
    (buckets[Math.floor(c)] ||= []).push([x, y, c]);
  };
  const around = (pts, fn) => {
    for (const [a, b] of pts)
      for (let y = Math.floor(b - end); y <= b + end; y++) for (let x = Math.floor(a - end); x <= a + end; x++) if (near(x, y, pts, end)) fn(x, y);
  };
  around(before, (x, y) => clear(x, y) && push(x, y, 0));
  for (let b = 0; b < buckets.length; b++) {
    const q = buckets[b];
    if (!q) continue;
    for (let i = 0; i < q.length; i++) {
      const [x, y, c] = q[i];
      if (dist.get(x * 4194304 + y) < c) continue;
      if (near(x, y, after, end)) return true;
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && clear(x + dx, y + dy)) push(x + dx, y + dy, c + (dx && dy ? Math.SQRT2 : 1));
    }
  }
  return false;
}

/**
 * Per sample: the lowest slope class T at which the sample belongs to a step, 0 = none. A step at class T is one at
 * every higher class too (the steeper ground lies inside it), so "st > 0 && st <= T" answers for any T ≤ sc.
 * track.summits: indexes of the samples at the summit (a loop can pass it twice). minClass: only the backtest goes below STEP_MIN_CLASS.
 */
export function steepSteps(track, geo, minClass = STEP_MIN_CLASS) {
  const { sc, d, summits = [] } = track;
  const n = sc.length;
  const st = new Array(n).fill(0);
  const g = { ...geo, n };
  for (let T = 5; T >= minClass; T--) {
    const found = [];
    for (let i = 0; i < n; i++) {
      if (sc[i] < T) continue;
      let j = i;
      let len = sampleLen(d, i);
      while (j + 1 < n && sc[j + 1] >= T) len += sampleLen(d, ++j);
      let ok = len <= STEP_MAX_M && !summits.some((s) => s >= i && s <= j);
      for (let k = i - 1; ok && k >= 0 && d[i] - d[k] < STEP_APART_M; k--) if (sc[k] >= T) ok = false;
      for (let k = j + 1; ok && k < n && d[k] - d[j] < STEP_APART_M; k++) if (sc[k] >= T) ok = false;
      if (ok && wayAround(g, i, j, T)) found.push([i, j]);
      i = j;
    }
    if (found.length <= STEP_MAX_COUNT) for (const [i, j] of found) for (let k = i; k <= j; k++) st[k] = T;
  }
  return st;
}

/**
 * TourIndexEntry.fs: the steps of a detail record, summed like the fingerprint into flat groups
 * [regionIdx, elevBand, aspectIdx, sc, st, metres] (same as stepsFromDetail in src/lib/risk.ts).
 */
export function stepGroups({ st, el, asp, sc, ri, d }) {
  if (!st) return [];
  const groups = new Map();
  for (let i = 0; i < st.length; i++) {
    if (!(st[i] > 0)) continue;
    const key = [ri[i], Math.floor(el[i] / 100), asp[i], sc[i], st[i]];
    const k = key.join('|');
    if (!groups.has(k)) groups.set(k, { key, m: 0 });
    groups.get(k).m += sampleLen(d, i);
  }
  return [...groups.values()]
    .filter((g) => Math.round(g.m) >= 1)
    .sort((a, b) => a.key.map((v, j) => v - b.key[j]).find((v) => v) ?? 0)
    .flatMap((g) => [...g.key, Math.round(g.m)]);
}

/** Indexes of the samples of a detail record that are its summit. */
export function summitSamples({ lat = [], lon, summit }) {
  return lat.flatMap((v, i) => (v === summit?.lat && lon[i] === summit.lon ? [i] : []));
}

/** Problems of a detail record's st array ([] = fine). */
export function stepProblems(d) {
  if (!('st' in d)) return [];
  const { st, sc } = d;
  if (!Array.isArray(st) || st.length !== sc.length) return [`${d.id}: array st length ${st?.length} ≠ ${sc.length}`];
  const out = [];
  if (!st.some((v) => v > 0)) out.push(`${d.id}: st without a step (must be omitted)`);
  const bad = st.filter((v, i) => v !== 0 && !(Number.isInteger(v) && v >= STEP_MIN_CLASS && v <= sc[i])).length;
  if (bad) out.push(`${d.id}: ${bad} st values outside ${STEP_MIN_CLASS}…sc`);
  if (st[0] || st[st.length - 1]) out.push(`${d.id}: step at the start or end of the track`);
  if (summitSamples(d).some((i) => st[i])) out.push(`${d.id}: step at the summit`);
  if (st.filter((v, i) => v === STEP_MIN_CLASS && st[i - 1] !== v).length > STEP_MAX_COUNT) out.push(`${d.id}: more than ${STEP_MAX_COUNT} steps`);
  return out;
}
