import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { STEP_APART_M, STEP_MAX_M, steepSteps, stepGroups, stepProblems } from './steep-steps.mjs';

const RES = 6.6; // m per pixel, like z14 at 46.6° N
const STEP = 30; // track spacing

/**
 * A straight track along x (sample i at x = i · 30 m, y = 0) over a map of steep rectangles
 * [x0, x1, y0, y1, class] in metres. sc = class under the track, like the pipeline.
 */
function world(rects, n = 60) {
  const at = (mx, my) => rects.reduce((c, [x0, x1, y0, y1, k]) => (mx >= x0 && mx < x1 && my >= y0 && my < y1 ? Math.max(c, k) : c), 0);
  const O = 10_000; // pixel offset: no negative pixels
  const d = Array.from({ length: n }, (_, i) => i * STEP);
  const sc = d.map((x) => at(x, 0));
  const geo = { res: RES, xy: (i) => [O + (i * STEP) / RES, O], classAt: (x, y) => at((x + 0.5 - O) * RES, (y + 0.5 - O) * RES) };
  return { track: { sc, d }, geo };
}
const steps = (rects, n, summit) => {
  const w = world(rects, n);
  return steepSteps({ ...w.track, summits: summit }, w.geo);
};
const marked = (st) => st.flatMap((v, i) => (v ? [[i, v]] : []));

describe('steepSteps', () => {
  it('finds a short step with gentler ground beside it', () => {
    // 60 m of 40–45° at 600–660 m, ending 15 m above the track: go round above it
    expect(marked(steps([[590, 640, -20, 20, 3]]))).toEqual([
      [20, 3],
      [21, 3],
    ]);
  });

  it('no way around: a steep band across the whole slope is not a step', () => {
    expect(marked(steps([[590, 640, -500, 500, 3]]))).toEqual([]);
  });

  it('a gap in the band counts only when it is wide enough to stay clear of the steep ground', () => {
    const band = (gap) => [[590, 640, -500, 20, 3], [590, 640, 20 + gap, 500, 3]];
    expect(marked(steps(band(20)))).toEqual([]);
    expect(marked(steps(band(60)))).toHaveLength(2);
  });

  it('a way around farther off than the limit does not count', () => {
    expect(marked(steps([[590, 640, -120, 120, 3]]))).toEqual([]);
  });

  it('a long steep section is not a step, however easy it is to avoid', () => {
    const long = steps([[590, 590 + STEP_MAX_M + 40, -20, 20, 3]]);
    expect(marked(long)).toEqual([]);
  });

  it('one step after another is not a step: they must stand apart', () => {
    const two = (gap) => [[590, 640, -20, 20, 3], [630 + gap, 680 + gap, -20, 20, 3]];
    expect(marked(steps(two(120)))).toEqual([]);
    expect(marked(steps(two(STEP_APART_M + 60)))).toHaveLength(4);
  });

  it('a step at the end of the track (summit slope) or at its start is never one', () => {
    expect(marked(steps([[1740, 1800, -20, 20, 3]], 60))).toEqual([]);
    expect(marked(steps([[0, 40, -20, 20, 3]], 60))).toEqual([]);
  });

  it('the summit itself cannot be walked around', () => {
    const r = [[590, 640, -20, 20, 3]];
    expect(marked(steps(r, 60, [40]))).toHaveLength(2);
    for (const summit of [[20], [21], [3, 21]]) expect(marked(steps(r, 60, summit))).toEqual([]);
  });

  it('a step where the track turns back on itself is never one', () => {
    // up the x axis to sample 20 and back the same way; the turn lies in the steep patch
    const w = world([[590, 640, -20, 20, 3]], 41);
    const fold = (i) => (i <= 20 ? i : 40 - i);
    const sc = w.track.sc.map((_, i) => w.track.sc[fold(i)]);
    expect(sc.flatMap((c, i) => (c ? [i] : []))).toEqual([20]);
    expect(marked(steepSteps({ sc, d: w.track.d }, { ...w.geo, xy: (i) => w.geo.xy(fold(i)) }))).toEqual([]);
  });

  it('two steps count, three are one after another', () => {
    const at = (xs) => xs.map((x) => [x, x + 50, -20, 20, 3]);
    expect(marked(steps(at([290, 590])))).toHaveLength(4);
    expect(marked(steps(at([290, 590, 890])))).toEqual([]);
  });

  it('records the lowest class the way around avoids', () => {
    // a 45–50° core inside a wide 40–45° band: only the core can be avoided
    expect(marked(steps([[400, 900, -500, 500, 3], [590, 640, -20, 20, 4]]))).toEqual([
      [20, 4],
      [21, 4],
    ]);
    // the same core with gentle ground around it: avoidable from class 3 on
    expect(marked(steps([[590, 640, -20, 20, 4]]))).toEqual([
      [20, 3],
      [21, 3],
    ]);
  });

  it('leaves 35–40° alone', () => {
    expect(marked(steps([[590, 640, -20, 20, 2]]))).toEqual([]);
  });

  it('unknown ground (reported as class 5) is never a way around', () => {
    const w = world([[590, 640, -20, 20, 3]]);
    const known = w.geo.classAt;
    const st = steepSteps(w.track, { ...w.geo, classAt: (x, y) => (Math.abs(y + 0.5 - 10_000) * RES > 25 ? 5 : known(x, y)) });
    expect(marked(st)).toEqual([]);
  });
});

describe('step data', () => {
  const d = { id: 'st-1', st: [0, 3, 3, 0, 4, 0], sc: [0, 3, 4, 0, 4, 0], el: [2000, 2010, 2020, 2110, 2120, 2130], asp: [0, 0, 0, 1, 1, 1], ri: [2, 2, 2, 2, 2, 2], d: [0, 30, 60, 90, 120, 150] };
  it('sums steps into sorted groups', () => {
    expect(stepGroups(d)).toEqual([2, 20, 0, 3, 3, 30, 2, 20, 0, 4, 3, 30, 2, 21, 1, 4, 4, 30]);
    expect(stepGroups({ ...d, st: undefined })).toEqual([]);
  });
  it('reports broken step arrays', () => {
    expect(stepProblems(d)).toEqual([]);
    expect(stepProblems({ ...d, st: [0, 3] })[0]).toMatch(/length/);
    expect(stepProblems({ ...d, st: [0, 0, 0, 0, 0, 0] })[0]).toMatch(/without a step/);
    expect(stepProblems({ ...d, st: [0, 4, 3, 0, 4, 0] })[0]).toMatch(/outside/);
    expect(stepProblems({ ...d, sc: [3, 3, 4, 0, 4, 0], st: [3, 3, 3, 0, 4, 0] })[0]).toMatch(/start or end/);
  });

  it('the committed tracks and the index agree', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const index = JSON.parse(fs.readFileSync(path.join(root, 'src/data/tours-index.full.json'), 'utf8'));
    const wrong = [];
    let withSteps = 0;
    for (const t of index.tours) {
      const det = JSON.parse(fs.readFileSync(path.join(root, `public/data/tours/${t.id}.json`), 'utf8'));
      if (det.st) withSteps++;
      if (stepProblems(det).length || JSON.stringify(stepGroups(det)) !== JSON.stringify(t.fs ?? [])) wrong.push(t.id);
    }
    expect(wrong).toEqual([]);
    expect(withSteps).toBeGreaterThan(500);
  });
});
