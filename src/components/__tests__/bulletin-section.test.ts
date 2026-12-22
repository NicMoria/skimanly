import { describe, expect, it } from 'vitest';
import type { AvalancheProblem } from '@/lib/types';
import { problemWhere } from '../BulletinSection';

const p = (x: Partial<AvalancheProblem>): AvalancheProblem => ({ type: 'gliding_snow', aspects: [], period: 'all_day', ...x });

describe('problemWhere (line under each problem in the bulletin section)', () => {
  it('says so when SLF rates the problem lower than the region', () => {
    expect(problemWhere(p({ hi: 2400, level: 2 }), 3)).toBe('all aspects, below 2400 m · only level 2');
  });

  it('says nothing about the level when it is the region’s, or not given', () => {
    expect(problemWhere(p({ hi: 2400, level: 3 }), 3)).toBe('all aspects, below 2400 m');
    expect(problemWhere(p({ hi: 2400 }), 3)).toBe('all aspects, below 2400 m');
  });

  it('shows the zone SLF gives with "no distinct avalanche problem", and nothing without one', () => {
    expect(problemWhere(p({ type: 'no_distinct_avalanche_problem', aspects: ['N'], lo: 2000, level: 2 }), 2)).toBe('N, above 2000 m');
    expect(problemWhere(p({ type: 'no_distinct_avalanche_problem', level: 1 }), 1)).toBe('');
  });
});
