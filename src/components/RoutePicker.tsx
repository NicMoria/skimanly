'use client';

import { ChevronRight } from 'lucide-react';
import type { RiskClass, TourIndexEntry } from '@/lib/types';
import { fmtM } from '@/lib/format';
import Modal from './Modal';
import { RiskMark, UpToTag, cx } from './ui';

export interface PickerRoute {
  entry: TourIndexEntry;
  cls: RiskClass;
  /** Be careful only up to this height (m): the top is Not today. */
  upTo?: number | null;
}

/** Several route lines under one tap (shared approaches): pick the one to open. Tours first, sections last. */
export default function RoutePicker({
  routes,
  onPick,
  onClose,
}: {
  routes: PickerRoute[] | null;
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  return (
    <Modal open={!!routes && routes.length > 0} onClose={onClose} title="Routes here">
      <ul className="mt-1 divide-y divide-slate-900/[0.06] overflow-hidden rounded-2xl bg-white ring-1 ring-slate-900/[0.06]">
        {(routes ?? []).map(({ entry, cls, upTo }) => {
          const section = entry.x === 1;
          return (
            <li key={entry.id}>
              <button
                type="button"
                onClick={() => onPick(entry.id)}
                className="flex min-h-[60px] w-full items-center gap-3 px-3.5 py-2.5 text-left hover:bg-slate-50"
              >
                {section ? (
                  <span
                    aria-hidden
                    className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-700/10"
                  >
                    <span className="h-0 w-4 border-t-2 border-dashed border-blue-700" />
                  </span>
                ) : (
                  <RiskMark cls={cls} size={28} upTo={upTo} />
                )}
                <span className="min-w-0 flex-1">
                  {/* A section's name is not a summit: no height after it (its top is below the named peak). */}
                  <span className="block truncate text-[15px] font-medium text-slate-900">
                    {entry.n}
                    {section ? null : (
                      <>
                        {' '}
                        <span className="font-normal text-slate-500">{fmtM(entry.el)}</span>
                      </>
                    )}
                  </span>
                  <span
                    className={cx(
                      'block text-[13px] leading-snug text-slate-500',
                      // the generated line says where the section runs: let it wrap once rather than cut it short
                      section ? 'line-clamp-2' : 'truncate',
                    )}
                  >
                    {upTo != null ? <UpToTag m={upTo} className="mr-1.5" /> : null}
                    {section ? entry.r || 'Route section, no SAC description' : entry.r || 'SAC route'}
                    {entry.d ? ` · ${entry.d}` : ''}
                  </span>
                </span>
                <ChevronRight size={18} className="shrink-0 text-slate-400" aria-hidden />
              </button>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
