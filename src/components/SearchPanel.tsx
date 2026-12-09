'use client';

import { MapPin, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { geocode, type PlaceResult, type PlaceSearch } from '@/lib/data';
import { fmtM } from '@/lib/format';
import { searchTours, type TourSearchIndex } from '@/lib/search';
import type { RiskClass, TourIndexEntry } from '@/lib/types';
import { RiskMark, Spinner, cx } from './ui';

type Item = { kind: 'tour'; tour: TourIndexEntry } | { kind: 'place'; place: PlaceResult };

/**
 * Search field + results (tours first, then places). Rendered in place of the search pill while open.
 */
export default function SearchPanel({
  open,
  onOpen,
  onClose,
  index,
  indexLoading,
  ratings,
  regionNames,
  onPickTour,
  onPickPlace,
}: {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  index: TourSearchIndex | null;
  indexLoading: boolean;
  ratings: Record<string, RiskClass>;
  regionNames: Record<string, string>;
  onPickTour: (t: TourIndexEntry) => void;
  onPickPlace: (p: PlaceResult) => void;
}) {
  const [q, setQ] = useState('');
  const [places, setPlaces] = useState<PlaceResult[]>([]);
  const [placesLoading, setPlacesLoading] = useState(false);
  const [placesFailed, setPlacesFailed] = useState<PlaceSearch['failed']>(null);
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const tours = useMemo(() => (index && q.trim() ? searchTours(index, q, 8) : []), [index, q]);

  useEffect(() => {
    const query = q.trim();
    if (!open || query.length < 2) {
      setPlaces([]);
      setPlacesLoading(false);
      setPlacesFailed(null);
      return;
    }
    const ctrl = new AbortController();
    setPlacesLoading(true);
    const t = setTimeout(() => {
      geocode(query, ctrl.signal).then((r) => {
        if (!ctrl.signal.aborted) {
          setPlaces(r.results.slice(0, 6));
          setPlacesFailed(r.failed);
          setPlacesLoading(false);
        }
      });
    }, 250);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [q, open]);

  useEffect(() => {
    if (open) inputRef.current?.focus({ preventScroll: true });
    else setQ('');
  }, [open]);

  const items: Item[] = useMemo(
    () => [
      ...tours.map((tour) => ({ kind: 'tour' as const, tour })),
      ...places.map((place) => ({ kind: 'place' as const, place })),
    ],
    [tours, places],
  );

  useEffect(() => setActive(0), [q]);

  const pick = (it: Item) => {
    if (it.kind === 'tour') onPickTour(it.tour);
    else onPickPlace(it.place);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(items.length - 1, a + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === 'Enter' && items[active]) {
      e.preventDefault();
      pick(items[active]);
    }
  };

  if (!open) {
    return (
      <button
        type="button"
        onClick={onOpen}
        className="glass flex h-12 min-w-0 flex-1 items-center gap-2.5 rounded-full pl-4 pr-5 text-left text-[16px] text-slate-500"
        aria-label="Search tours and places"
      >
        <Search size={19} strokeWidth={2.2} className="shrink-0 text-slate-500" aria-hidden />
        <span className="truncate">Search tours and places</span>
      </button>
    );
  }

  const query = q.trim();
  const listId = 'search-results';

  return (
    <div className="relative min-w-0 flex-1">
      <div className="glass flex h-12 items-center gap-2 rounded-full pl-4 pr-1.5">
        <Search size={19} strokeWidth={2.2} className="shrink-0 text-slate-500" aria-hidden />
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder="Peak, route or place"
          className="h-full min-w-0 flex-1 bg-transparent text-[16px] text-slate-900 outline-none placeholder:text-slate-400 focus-visible:outline-none"
          role="combobox"
          aria-expanded={items.length > 0}
          aria-controls={listId}
          aria-activedescendant={items[active] ? `sr-${active}` : undefined}
          aria-autocomplete="list"
          aria-label="Search tours and places"
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
        />
        <button
          type="button"
          onClick={onClose}
          aria-label="Close search"
          className="-m-1 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-slate-900/5"
        >
          <X size={18} strokeWidth={2.4} />
        </button>
      </div>

      {query ? (
        <div className="glass-strong absolute inset-x-0 top-[56px] z-10 max-h-[min(70dvh,560px)] animate-pop-in overflow-y-auto overscroll-contain rounded-3xl py-2 shadow-float">
          <ul id={listId} role="listbox" aria-label="Search results">
            {tours.length > 0 ? (
              <li role="presentation" className="px-4 pb-1 pt-2 text-[13px] font-medium text-slate-500">
                Tours
              </li>
            ) : null}
            {items.map((it, i) =>
              it.kind === 'tour' ? (
                <li key={`t${it.tour.id}`} role="option" id={`sr-${i}`} aria-selected={i === active}>
                  <button
                    type="button"
                    onClick={() => pick(it)}
                    onMouseEnter={() => setActive(i)}
                    className={cx(
                      'flex min-h-[52px] w-full items-center gap-3 px-4 py-2 text-left',
                      i === active && 'bg-slate-900/[0.05]',
                    )}
                  >
                    <RiskMark cls={ratings[it.tour.id] ?? 'unknown'} size={22} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-medium text-slate-900">
                        {it.tour.n} <span className="font-normal text-slate-500 tabular">{fmtM(it.tour.el)}</span>
                      </span>
                      <span className="block truncate text-[13px] text-slate-500">
                        {[it.tour.r, regionNames[it.tour.rg]].filter(Boolean).join(', ')}
                      </span>
                    </span>
                    {it.tour.d ? <span className="text-[13px] font-medium text-slate-600">{it.tour.d}</span> : null}
                  </button>
                </li>
              ) : (
                <li key={`p${i}`} role="option" id={`sr-${i}`} aria-selected={i === active}>
                  {i === tours.length ? (
                    <div className="px-4 pb-1 pt-3 text-[13px] font-medium text-slate-500" aria-hidden>
                      Places
                    </div>
                  ) : null}
                  <button
                    type="button"
                    onClick={() => pick(it)}
                    onMouseEnter={() => setActive(i)}
                    className={cx(
                      'flex min-h-[48px] w-full items-center gap-3 px-4 py-2 text-left',
                      i === active && 'bg-slate-900/[0.05]',
                    )}
                  >
                    <span className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-slate-200 text-slate-600">
                      <MapPin size={13} strokeWidth={2.4} aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[15px] text-slate-900">{it.place.label}</span>
                  </button>
                </li>
              ),
            )}
          </ul>
          {items.length === 0 && !placesLoading ? (
            <p className="px-4 py-3 text-[14px] text-slate-500">
              {indexLoading
                ? 'Tours are still loading…'
                : placesFailed === 'busy'
                  ? `No tours match “${query}”. Place search is busy — try again in a few minutes.`
                  : placesFailed === 'unavailable'
                    ? `No tours match “${query}”, and place search is unavailable right now.`
                    : `Nothing found for “${query}”.`}
            </p>
          ) : null}
          {placesLoading && places.length === 0 ? (
            <div className="flex items-center gap-2 px-4 py-3 text-[14px] text-slate-500">
              <Spinner size={15} /> Looking up places…
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
