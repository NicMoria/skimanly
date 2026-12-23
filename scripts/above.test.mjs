import { describe, expect, it } from 'vitest';
import { ABOVE_FAR_M, ABOVE_M, aboveGroups, aboveProblems, slopeAbove } from './above.mjs';

const [N, NE, E, SE, S, SW, W, NW] = [0, 1, 2, 3, 4, 5, 6, 7];
const tan = (deg) => Math.tan((deg * Math.PI) / 180);
/** What slopeAbove gives for a slope class facing these ways. */
const facing = (cls, ...aspects) => cls + 8 * aspects.reduce((m, a) => m | (1 << a), 0);
const classOf = (deg) => (deg < 30 ? 0 : Math.min(5, Math.floor((deg - 25) / 5)));

/**
 * Ground given as height z(x, y) (metres; x east, y north, track at 0, 0), with the slope map that belongs to it.
 * The raster starts 1 km west and north of the track, like the model's top left corner.
 */
function ground(z, steep = (x, y) => classOf((Math.atan(Math.hypot(z(x + 5, y) - z(x - 5, y), z(x, y + 5) - z(x, y - 5)) / 10) * 180) / Math.PI)) {
  return { at: (c, r) => z((c + 0.5) * 10 - 1000, 1000 - (r + 0.5) * 10), x: 1000, y: -1000, classAt: steep };
}
const above = (z, steep) => slopeAbove(ground(z, steep));

describe('the slope above the track (above.mjs)', () => {
  it('sees a steep slope that starts right beside the track, with the way that slope faces', () => {
    // valley floor, from 10 m north of the track on a 42° slope facing south
    expect(above((x, y) => 1500 + Math.max(0, y - 10) * tan(42) + 0.02 * x)).toEqual([facing(3, S), facing(3, S)]);
  });

  it('ignores steep ground below the track', () => {
    // a gentle shoulder that breaks off at 42° to the south
    expect(above((x, y) => 2000 + (y < -15 ? (y + 15) * tan(42) : 0.05 * y))).toEqual([0, 0]);
  });

  it('ignores a higher steep slope that slides somewhere else', () => {
    // 20 m east a crest; its far side is steep and higher than the track, but falls away from it
    const z = (x, y) => 2000 + 0.05 * y + (x < 25 ? Math.max(0, x) * tan(28) : 25 * tan(28) - (x - 25) * tan(42));
    expect(above(z)).toEqual([0, 0]);
  });

  it('a slope that starts farther away counts only for the wider ring, and not at all at a low angle', () => {
    const slope = (from) => above((x, y) => 1500 + Math.max(0, y - from) * tan(50) + 0.01 * y);
    expect(slope(45)).toEqual([0, facing(5, S)]);
    expect(slope(85)).toEqual([0, 0]); // seen from the track at under 25°: it runs out before
  });

  it('on a steep slope the track has that slope above it', () => {
    expect(above((x, y) => 2300 + x * tan(37))).toEqual([facing(2, W), facing(2, W)]);
  });

  it('keeps every direction the steep ground above faces, and the steepest class', () => {
    // a corner: slopes facing south and west meet above the track
    const [near] = above((x, y) => 2000 + Math.max(0, y - 5) * tan(38) + Math.max(0, x - 5) * tan(38));
    expect(near & 7).toBeGreaterThanOrEqual(2);
    expect((near >> 3) & (1 << S)).toBeTruthy();
    expect((near >> 3) & (1 << W)).toBeTruthy();
    expect((near >> 3) & ((1 << N) | (1 << NE) | (1 << E))).toBe(0);
  });

  it('30–35° above is not recorded: it is never red and rarely slides', () => {
    expect(above((x, y) => 1500 + Math.max(0, y - 5) * tan(33))).toEqual([0, 0]);
  });

  it('takes the class from the slope map, so a rock step the map leaves out does not count', () => {
    expect(above((x, y) => 1500 + Math.max(0, y - 10) * tan(42), () => 0)).toEqual([0, 0]);
  });

  it('fails where the model has no heights instead of saying "nothing above"', () => {
    expect(() => above(() => NaN, () => 3)).toThrow(/height/);
  });

  it('looks 50 m and 100 m up', () => expect([ABOVE_M, ABOVE_FAR_M]).toEqual([50, 100]));
});

const rec = (o = {}) => ({ id: 'st-1', el: [1500, 1510, 1520, 1530], d: [0, 30, 60, 90], asp: [S, S, -1, S], sc: [0, 1, 0, 2], nc: [2, 3, 3, 3], ri: [4, 4, 4, 4], up: [0, facing(3, N, NE), facing(3, N, NE), facing(2, N)], up100: [facing(2, N), facing(3, N, NE), facing(3, N, NE), facing(2, N)], ...o });

describe('index groups of the slope above', () => {
  it('sums metres per cell; only where the track itself is under 35°', () => {
    const mask = (1 << N) | (1 << NE);
    expect(aboveGroups(rec())).toEqual([4, 15, -1, 0, 3, mask, 30, 4, 15, S, 1, 3, mask, 30]);
  });
  it('a track with nothing above has no groups', () => expect(aboveGroups(rec({ up: [0, 0, 0, 0] }))).toEqual([]));
});

describe('checks of the committed values', () => {
  it('accepts a good record', () => expect(aboveProblems(rec())).toEqual([]));
  it.each([
    ['missing', { up: undefined }, /up/],
    ['wrong length', { up100: [0] }, /length/],
    ['a class without a direction', { up: [0, 3, 0, 0] }, /outside/],
    ['a class under 35°', { up: [0, facing(1, N), 0, 0] }, /outside/],
    ['more near than far', { up100: [0, facing(2, N), facing(3, N, NE), facing(2, N)] }, /100 m/],
    ['steeper than the ground around', { nc: [2, 2, 3, 3] }, /nc/],
  ])('reports %s', (_, o, msg) => expect(aboveProblems(rec(o)).join()).toMatch(msg));
});
