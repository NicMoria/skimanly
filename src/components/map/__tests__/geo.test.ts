import { describe, expect, it } from 'vitest';
import { HIDDEN_RAMP, rampExpression } from '../geo';

describe('rampExpression', () => {
  it('returns a hidden ramp for an empty route (deselect) instead of throwing', () => {
    expect(rampExpression([], 0)).toEqual(HIDDEN_RAMP);
    expect(rampExpression([], 1)).toEqual(HIDDEN_RAMP);
  });

  it('reveals the route up to progress and hides the rest', () => {
    const e = rampExpression([[0, '#16a34a'], [0.5, '#16a34a'], [0.50001, '#e11d48']], 0.25) as unknown[];
    expect(e.slice(0, 3)).toEqual(['interpolate', ['linear'], ['line-progress']]);
    expect(e).toContain('rgba(22,163,74,0)');
    expect(e).not.toContain('#e11d48');
  });
});
