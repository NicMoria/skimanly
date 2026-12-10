import type { TourRisk } from './types';

/**
 * Network sections (`sn-…`, `x: 1`) are pieces of swisstopo's ski-route network without a SAC route: only the
 * piece itself is rated, never the way to it and back. So a section is never Favourable on its own (a green
 * section high on a mountain can be reached only through terrain nobody rated); orange and red stay, because the
 * section's own terrain already makes the whole outing at least that bad.
 */
export function isSectionId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith('sn-');
}

export function sectionRisk(risk: TourRisk): TourRisk {
  if (risk.cls !== 'green') return risk;
  // As for any "No verdict" (rule 1): keep the warnings, drop the "fits today's level" line.
  return { ...risk, cls: 'unknown', partial: true, reasons: risk.reasons.filter((r) => r.severity !== 'green') };
}
