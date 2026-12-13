import { sectionRisk } from './section';
import type { TrackRisk } from './types';

/**
 * A network section's rated track as the detail draws it (route line, profile). The verdict goes through sectionRisk:
 * a section is never Favourable on its own. When that leaves it with no verdict, its green samples are drawn grey
 * too, so the line and the profile are never greener than the card ("No verdict"). Orange and red samples stay: they
 * are the section's own warnings. A section with a verdict (orange, red) keeps its colours, as a tour does.
 */
export function sectionTrack(t: TrackRisk): TrackRisk {
  const risk = sectionRisk(t.risk);
  const samples = risk.cls === 'unknown' ? t.samples.map((c) => (c === 'green' ? 'unknown' : c)) : t.samples;
  return { ...t, risk, samples };
}
