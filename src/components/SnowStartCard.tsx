'use client';

import { Footprints } from 'lucide-react';
import { useId } from 'react';
import { fmtM } from '@/lib/format';
import { snowStartText, type HigherStart, type SnowStart } from '@/lib/snow-start';
import type { RiskClass } from '@/lib/types';
import { RouteRow } from './RouteRows';
import { verdictText } from './ui';

/** "ZS+ · starts 2935 m, 1990 m higher" (no grade: "starts 2935 m, 1990 m higher"). */
export function higherMeta(h: Pick<HigherStart, 'grade' | 'startEl' | 'higherM'>): string {
  const where = `starts ${fmtM(h.startEl)}, ${fmtM(Math.round(h.higherM / 10) * 10)} higher`;
  return h.grade ? `${h.grade} · ${where}` : where;
}

const NO_HEIGHTS: Record<string, number> = {};

/** Spoken form of a "Start higher" row: "Piz X from Y, Be careful, starts 2935 m, 1990 m higher". */
export function higherAriaLabel(h: Pick<HigherStart, 'name' | 'startEl' | 'higherM'>, cls: RiskClass, upTo?: number): string {
  return `${h.name}, ${verdictText(cls, upTo)}, starts ${fmtM(h.startEl)}, ${fmtM(Math.round(h.higherM / 10) * 10)} higher`;
}

/**
 * Where the numbers come from, and what they don't say. Tours add that the verdict covers the walking part too; on a
 * later day, that this is the snow now, not a forecast.
 */
export function snowStartFooter(section: boolean, laterDay: string | null | undefined): string {
  let s = 'From the snow map: SLF stations and MeteoSwiss model, ~1.5 km. The snow line can be a few hundred metres off.';
  if (!section) s += ' The verdict covers the whole route, walking part included.';
  if (laterDay) s += ` Snow now, not a forecast for ${laterDay}.`;
  return s;
}

/**
 * "Little snow at the start" (src/lib/snow-start.ts): shown under the verdict once the snow map's depth grid is in and
 * the start has under 30 cm. Display only: slate, never the verdict colours, and it never changes a verdict. "Start
 * higher" lists other routes to the same summit in the group's order (never by verdict), each with its own mark from
 * /api/ratings (grey when missing) and opening to its own full verdict.
 */
export default function SnowStartCard({
  snowStart,
  section,
  descent = false,
  higher,
  ratings,
  upTo = NO_HEIGHTS,
  onSelectRoute,
  laterDay = null,
}: {
  snowStart: SnowStart;
  /** a network section: "at the low end", and no line about the walking part */
  section: boolean;
  /** an SAC descent whose track runs up from the end of the run (isDescentTrack): "at the low end" and "snow down to" */
  descent?: boolean;
  higher: readonly HigherStart[];
  ratings: Record<string, RiskClass>;
  /** Tours that are Be careful only up to a height (m): tour id → height. */
  upTo?: Record<string, number>;
  onSelectRoute: (id: string) => void;
  /** The picked day's long label ("Fri 18 Dec") when it is not today; null today. */
  laterDay?: string | null;
}) {
  const titleId = useId();
  const { title, lines } = snowStartText(snowStart, section, descent);
  return (
    <section aria-labelledby={titleId} className="mx-4 mt-3 rounded-2xl bg-slate-900/[0.04] p-3.5">
      <div className="flex items-start gap-2">
        <Footprints size={16} strokeWidth={2.2} className="mt-[3px] shrink-0 text-slate-600" aria-hidden />
        <div className="min-w-0 flex-1">
          <h3 id={titleId} className="text-[15px] font-semibold leading-snug text-slate-900">
            {title}
          </h3>
          {lines.map((l) => (
            <p key={l} className="mt-0.5 text-[14px] leading-snug text-slate-700">
              {l}
            </p>
          ))}
        </div>
      </div>
      {higher.length ? (
        <div className="mt-3">
          <p className="text-[13px] text-slate-500">Start higher</p>
          <ul className="mt-0.5">
            {higher.map((h) => {
              const cls = ratings[h.id] ?? 'unknown';
              return (
                <li key={h.id}>
                  <RouteRow
                    cls={cls}
                    upTo={upTo[h.id]}
                    name={h.name}
                    meta={higherMeta(h)}
                    ariaLabel={higherAriaLabel(h, cls, upTo[h.id])}
                    onClick={() => onSelectRoute(h.id)}
                  />
                </li>
              );
            })}
          </ul>
          <p className="mt-1 text-[12px] leading-snug text-slate-500">
            Each route has its own verdict. Check that lifts and roads are open.
          </p>
        </div>
      ) : null}
      <p className="mt-3 text-[12px] leading-snug text-slate-500">{snowStartFooter(section, laterDay)}</p>
    </section>
  );
}
