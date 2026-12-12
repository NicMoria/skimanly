'use client';

import { ExternalLink, X } from 'lucide-react';
import { areaLine, type RestrictedArea, type RestrictedResult } from './restricted';

/** At most this many areas on the card (a spot is rarely in more than two). */
const MAX_AREAS = 3;

function Area({ a, first }: { a: RestrictedArea; first: boolean }) {
  return (
    <div className={first ? '' : 'mt-2 border-t border-slate-900/[0.06] pt-2'}>
      <h3 className="text-[15px] font-semibold leading-tight text-slate-900">{a.title}</h3>
      {a.name ? <p className="mt-0.5 text-[13px] leading-snug text-slate-500">{a.name}</p> : null}
      <p className="mt-1 text-[13px] leading-snug text-slate-700">{areaLine(a)}</p>
      {a.note ? <p className="mt-0.5 text-[13px] italic leading-snug text-slate-600">“{a.note}”</p> : null}
      {a.nextFiring ? (
        <p className="mt-0.5 text-[13px] leading-snug text-slate-700">Next published firing: {a.nextFiring}</p>
      ) : null}
      {a.link ? (
        <a
          href={a.link}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-11 items-center gap-1 text-[13px] font-medium text-sky-700 hover:underline"
        >
          {a.linkText}
          <ExternalLink size={13} aria-hidden />
        </a>
      ) : null}
    </div>
  );
}

/**
 * The card of a tap on a wildlife or firing area (map/restricted.ts): what it is, its rule and dates, the canton's own
 * words for "other rules" zones (in their language) and the official page (or map.geo.admin.ch at the spot); "loading"
 * while geo.admin answers, or, when it didn't, that there is a restricted area here.
 */
export default function RestrictedCard({
  result,
  onClose,
}: {
  result: Exclude<RestrictedResult, { state: 'none' }>;
  onClose: () => void;
}) {
  const areas = result.state === 'found' ? result.areas.slice(0, MAX_AREAS) : [];
  return (
    <section
      aria-label="Restricted area"
      aria-live="polite"
      className="glass pointer-events-auto mt-2 min-h-0 overflow-y-auto overscroll-contain rounded-2xl first:mt-0"
    >
      <div className="flex items-start gap-1 pl-3.5">
        <div className="min-w-0 flex-1 pb-1 pt-2.5">
          {result.state === 'loading' ? (
            <>
              <h3 className="text-[15px] font-semibold leading-tight text-slate-900">Wildlife or firing area</h3>
              <p className="mt-1 text-[13px] leading-snug text-slate-500">Loading the rules…</p>
            </>
          ) : result.state === 'unknown' ? (
            <>
              <h3 className="text-[15px] font-semibold leading-tight text-slate-900">Restricted area</h3>
              <p className="mt-1 text-[13px] leading-snug text-slate-700">Check the rules on site.</p>
            </>
          ) : (
            areas.map((a, i) => <Area key={`${a.kind}|${a.name}|${i}`} a={a} first={i === 0} />)
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-slate-900/5"
        >
          <X size={18} strokeWidth={2.4} aria-hidden />
        </button>
      </div>
    </section>
  );
}
