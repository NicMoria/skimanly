import { describe, expect, it } from 'vitest';
import { isSectionId, sectionRisk } from '@/lib/section';
import type { RiskClass, TourRisk } from '@/lib/types';

const risk = (cls: RiskClass): TourRisk => ({ cls, score: 0, level: 2, redM: 0, orangeM: 0, problems: [], reasons: [] });

describe('network sections', () => {
  it('are recognised by id', () => {
    expect(isSectionId('sn-3187')).toBe(true);
    expect(isSectionId('st-1')).toBe(false);
    expect(isSectionId(null)).toBe(false);
  });

  it('are never Favourable on their own (the way to them is not rated)', () => {
    expect(sectionRisk(risk('green'))).toMatchObject({ cls: 'unknown', partial: true, level: 2 });
    const g = { ...risk('green'), reasons: [
      { severity: 'orange' as const, text: 'Start early' },
      { severity: 'green' as const, text: "fits today's level 2" },
    ] };
    expect(sectionRisk(g).reasons.map((r) => r.text)).toEqual(['Start early']);
    // their own terrain already makes the outing at least this bad: kept
    expect(sectionRisk(risk('orange'))).toEqual(risk('orange'));
    expect(sectionRisk(risk('red'))).toEqual(risk('red'));
    expect(sectionRisk(risk('unknown'))).toEqual(risk('unknown'));
  });
});
