import { describe, expect, it } from 'vitest';
import { closedAt } from './build-tours.mjs';

describe('ground on the way around a step', () => {
  // a 40–45° band, 8 px wide where the track crosses it, narrowing to 3 px beside it: the smoothing removes the narrow part
  const raw = (x, y) => (y >= 100 && y < (Math.abs(x - 100) <= 4 ? 108 : 103) ? 3 : 0);
  const smoothed = (x, y) => (Math.abs(x - 100) <= 4 ? raw(x, y) : 0);
  it('counts as steep where either the smoothed or the original slope map says so', () => {
    const at = closedAt(smoothed, raw);
    expect(at(100, 101)).toBe(3);
    expect(at(130, 101)).toBe(3);
    expect(at(130, 110)).toBe(0);
    expect(closedAt(raw, smoothed)(130, 101)).toBe(3);
  });
});
