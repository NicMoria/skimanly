'use client';

import { ChevronDown, ExternalLink } from 'lucide-react';
import { useState } from 'react';
import { definesZone, formatAspects, problemLabel } from '@/lib/risk';
import { fmtElevationBand, fmtRelativeDayTime } from '@/lib/format';
import { ASPECTS, type Aspect, type AvalancheProblem, type RegionBulletin } from '@/lib/types';
import { Quiet, RetryButton, Section, cx } from './ui';

/** The official SLF avalanche bulletin (English), linked from the main screen and every tour. */
export const SLF_BULLETIN_URL = 'https://www.slf.ch/en/avalanche-bulletin-and-snow-situation/';

export const IGNORED_PROBLEMS = new Set(['no_distinct_avalanche_problem', 'favourable_situation']);

export function aspectMask(aspects: Aspect[] | undefined): number {
  if (!aspects || aspects.length === 0) return 0xff;
  let m = 0;
  for (const a of aspects) {
    const i = ASPECTS.indexOf(a);
    if (i >= 0) m |= 1 << i;
  }
  return m;
}

/** Where a problem lies, and its level when SLF rates it below the region's `top` level (rule 3 of the risk engine). */
export function problemWhere(p: AvalancheProblem, top: number): string {
  if (!definesZone(p)) return '';
  const zone = [formatAspects(aspectMask(p.aspects)), fmtElevationBand(p)].filter(Boolean).join(', ');
  return p.level && p.level < top ? `${zone} · only level ${p.level}` : zone;
}

function ProblemRow({ p, top, expanded }: { p: AvalancheProblem; top: number; expanded: boolean }) {
  const where = problemWhere(p, top);
  return (
    <li className="py-2.5 first:pt-0">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-[15px] font-semibold text-slate-900">{problemLabel(p.type)}</span>
        {p.period === 'later' ? <span className="text-[13px] text-slate-500">later in the day</span> : null}
        {p.period === 'earlier' ? <span className="text-[13px] text-slate-500">in the morning</span> : null}
      </div>
      {where ? <div className="text-[14px] text-slate-600">{where}</div> : null}
      {expanded && p.comment ? <p className="mt-1.5 text-[14px] leading-relaxed text-slate-600">{p.comment}</p> : null}
    </li>
  );
}

const LINK =
  'inline-flex h-11 items-center gap-1.5 rounded-full bg-slate-900/[0.05] px-4 text-[14px] font-medium text-slate-800 hover:bg-slate-900/[0.08]';

export default function BulletinSection({
  region,
  regionName,
  validTo,
  state,
  onRetry,
}: {
  region: RegionBulletin | null;
  regionName: string;
  validTo?: string;
  /**
   * `error`: the bulletin didn't load (nothing to show); `none`: it loaded, but SLF doesn't rate this region today
   * (or the route has no region).
   */
  state: 'loading' | 'ok' | 'error' | 'none';
  /** Load the bulletin again (offered with `error`). */
  onRetry?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const extra: { title: string; text?: string }[] = region
    ? [
        { title: 'Snowpack', text: region.snowpack },
        { title: 'Weather review and forecast', text: region.weather },
        { title: 'Tendency', text: region.tendency },
      ].filter((x) => x.text)
    : [];
  const hasMore = !!region && (extra.length > 0 || region.problems.some((p) => p.comment));

  return (
    <Section
      title={regionName ? `Bulletin for ${regionName}` : 'Avalanche bulletin'}
      aside={validTo ? `until ${fmtRelativeDayTime(validTo)}` : undefined}
    >
      {state === 'loading' ? (
        <Quiet>Loading the bulletin…</Quiet>
      ) : state === 'error' ? (
        <Quiet action={onRetry ? <RetryButton small onClick={onRetry} /> : undefined}>The bulletin didn’t load.</Quiet>
      ) : !region ? (
        <Quiet>SLF doesn’t rate this region today.</Quiet>
      ) : (
        <div>
          {region.unscheduled ? (
            <p className="mb-2 text-[13px] font-medium text-rose-700">Unscheduled update</p>
          ) : null}
          {region.highlights ? (
            <p className="mb-3 text-[15px] font-medium leading-relaxed text-slate-900">{region.highlights}</p>
          ) : null}
          {region.problems.length ? (
            <ul className="divide-y divide-slate-900/[0.06]">
              {region.problems.map((p, i) => (
                <ProblemRow key={`${p.type}${i}`} p={p} top={Math.max(...region.danger.map((r) => r.level))} expanded={expanded} />
              ))}
            </ul>
          ) : null}
          {expanded
            ? extra.map((x) => (
                <div key={x.title} className="mt-3">
                  <h4 className="text-[14px] font-semibold text-slate-900">{x.title}</h4>
                  <p className="mt-1 text-[14px] leading-relaxed text-slate-600">{x.text}</p>
                </div>
              ))
            : null}
          {hasMore ? (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded((e) => !e)}
              className="mt-2 inline-flex h-11 items-center gap-1 rounded-full pr-2 text-[14px] font-medium text-sky-700"
            >
              {expanded ? 'Show less' : 'Read the full text'}
              <ChevronDown size={16} className={cx('transition-transform', expanded && 'rotate-180')} aria-hidden />
            </button>
          ) : null}
        </div>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <a className={LINK} href={SLF_BULLETIN_URL} target="_blank" rel="noreferrer">
          Full SLF bulletin <ExternalLink size={14} aria-hidden />
        </a>
        <a className={LINK} href="https://whiterisk.ch" target="_blank" rel="noreferrer">
          White Risk <ExternalLink size={14} aria-hidden />
        </a>
      </div>
    </Section>
  );
}
