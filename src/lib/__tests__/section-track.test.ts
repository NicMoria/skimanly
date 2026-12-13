/**
 * A section with "No verdict" (sectionRisk: never Favourable on its own) is never drawn green: its route line and
 * profile go grey where they would be green, and its warnings stay.
 */
import { describe, expect, it } from 'vitest';
import { sectionTrack } from '@/lib/section-track';
import type { RiskClass, TourRisk, TrackRisk } from '@/lib/types';

const risk = (cls: RiskClass): TourRisk => ({
  cls,
  score: 0,
  level: 2,
  redM: 0,
  orangeM: cls === 'orange' ? 120 : 0,
  problems: [],
  reasons: [
    { severity: 'green', text: 'Fits today’s level' },
    { severity: 'orange', text: 'Short section: ≈20 m of 30–35° NW slopes' },
  ],
});
const track = (cls: RiskClass, samples: RiskClass[]): TrackRisk => ({ risk: risk(cls), samples, core: samples.map(() => false) });

describe('sectionTrack', () => {
  it('a green section has no verdict, and no green sample is left on its line or profile', () => {
    const t = sectionTrack(track('green', ['green', 'green', 'orange', 'green']));
    expect(t.risk.cls).toBe('unknown');
    expect(t.risk.partial).toBe(true);
    expect(t.samples).toEqual(['unknown', 'unknown', 'orange', 'unknown']);
    expect(t.samples).not.toContain('green');
    // the warning stays, the "fits today's level" line goes (sectionRisk)
    expect(t.risk.reasons.map((r) => r.severity)).toEqual(['orange']);
  });

  it('any other "No verdict" section is not drawn green either', () => {
    expect(sectionTrack(track('unknown', ['green', 'unknown', 'red'])).samples).toEqual(['unknown', 'unknown', 'red']);
  });

  it('a section with a verdict keeps its colours, as a tour does', () => {
    const samples: RiskClass[] = ['green', 'orange', 'red'];
    const o = sectionTrack(track('orange', samples));
    expect(o.risk.cls).toBe('orange');
    expect(o.samples).toEqual(samples);
    expect(sectionTrack(track('red', samples)).samples).toEqual(samples);
  });
});
