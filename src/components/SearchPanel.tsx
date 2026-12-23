'use client';

import { ChevronDown, MapPin, Route, Search, X } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { geocode, type PlaceResult, type PlaceSearch } from '@/lib/data';
import { fmtKm, fmtM } from '@/lib/format';
import {
  searchSections,
  searchTours,
  type SectionGroup,
  type SectionMember,
  type SectionSearchIndex,
  type TourSearchIndex,
} from '@/lib/search';
import type { RiskClass, TourIndexEntry } from '@/lib/types';
import { RiskMark, Spinner, UpToTag, cx } from './ui';

/** Sections listed in an open group before "Show all N". */
const GROUP_PAGE = 8;

export type SearchItem =
  | { kind: 'tour'; tour: TourIndexEntry }
  | { kind: 'group'; group: SectionGroup; open: boolean }
  // `nested`: a row inside an open group; otherwise a group of one, shown as its section directly
  | { kind: 'section'; group: SectionGroup; member: SectionMember; nested: boolean }
  | { kind: 'more'; group: SectionGroup }
  | { kind: 'sectionsMap'; group: SectionGroup }
  | { kind: 'place'; place: PlaceResult };

/** Lowercase, accents and surrounding spaces removed: "  Davos " → "davos", "Älggi" → "alggi". */
export function foldQuery(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

/**
 * The best place goes first when the query is clearly a place: at least 2 characters, the first place's name starts
 * with it, and no tour's name does ("davos" → Davos, not a Piz … somewhere near it).
 */
export function placeFirst(tours: readonly TourIndexEntry[], places: readonly PlaceResult[], query: string): boolean {
  const q = foldQuery(query);
  if (q.length < 2 || !places[0]) return false;
  if (!foldQuery(places[0].label).startsWith(q)) return false;
  return !tours.some((t) => foldQuery(t.n).startsWith(q));
}

/**
 * The result rows in order (also the arrow-key order): tours, then each section group (a group of one as its section;
 * an open group with its first GROUP_PAGE sections, "Show all N" and "Show all on map"), then places. A place whose
 * name starts with the query, when no tour's does, comes first (placeFirst).
 */
export function searchItems(
  tours: TourIndexEntry[],
  groups: SectionGroup[],
  places: PlaceResult[],
  expanded: ReadonlySet<string>,
  showAll: ReadonlySet<string>,
  query = '',
): SearchItem[] {
  const first = placeFirst(tours, places, query) ? places[0] : null;
  const out: SearchItem[] = first ? [{ kind: 'place', place: first }] : [];
  for (const tour of tours) out.push({ kind: 'tour', tour });
  for (const group of groups) {
    if (group.members.length === 1) {
      out.push({ kind: 'section', group, member: group.members[0], nested: false });
      continue;
    }
    const isOpen = expanded.has(group.name);
    out.push({ kind: 'group', group, open: isOpen });
    if (!isOpen) continue;
    // One more row than a page is shown as is, not behind "Show all".
    const all = showAll.has(group.name) || group.members.length <= GROUP_PAGE + 1;
    for (const member of all ? group.members : group.members.slice(0, GROUP_PAGE))
      out.push({ kind: 'section', group, member, nested: true });
    if (!all) out.push({ kind: 'more', group });
    out.push({ kind: 'sectionsMap', group });
  }
  for (const place of places) if (place !== first) out.push({ kind: 'place', place });
  return out;
}

/** Rows that keep search open when picked: a group header opens or closes, "Show all N" lists the rest. */
export function keepsSearchOpen(it: SearchItem): boolean {
  return it.kind === 'group' || it.kind === 'more';
}

/**
 * Focus handling of a row that keeps search open: a click or tap never moves the focus onto it (the field keeps it, so
 * arrows, Enter and Escape go on working), and it reports which pointer pressed it (see refocusAfterPick).
 * Every other row closes search, so it needs none.
 */
export function rowFocusProps(it: SearchItem, onPointer: (pointerType: string) => void) {
  if (!keepsSearchOpen(it)) return {};
  return {
    onPointerDown: (e: { pointerType: string }) => onPointer(e.pointerType),
    onMouseDown: (e: { preventDefault: () => void }) => e.preventDefault(),
  };
}

/**
 * Put the focus back in the field after picking `it`? Yes for a row that keeps search open, picked with a mouse, pen or
 * the keyboard. Not after a tap: focusing the field would pop the phone keyboard back up over the rows just opened.
 */
export function refocusAfterPick(it: SearchItem, pointerType: string): boolean {
  return keepsSearchOpen(it) && pointerType !== 'touch';
}

/**
 * What a key does anywhere in the open search panel (field, rows, close button): Escape closes search, the arrows move
 * the highlighted row, Enter picks it, but only from the field (a focused button handles its own Enter).
 */
export function searchKeyAction(key: string, fromField: boolean): 'close' | 'down' | 'up' | 'pick' | null {
  if (key === 'Escape') return 'close';
  if (key === 'ArrowDown') return 'down';
  if (key === 'ArrowUp') return 'up';
  if (key === 'Enter' && fromField) return 'pick';
  return null;
}

/** "Top 2940 m · 130 m up" */
export function sectionLine(m: SectionMember): string {
  return `Top ${fmtM(m.el)} · ${fmtM(m.g)} up`;
}

/** "0.4 km SW of the summit"; '' when unknown. */
export function sectionWhere(m: SectionMember): string {
  if (m.distKm === undefined || !Number.isFinite(m.distKm)) return '';
  if (m.distKm < 0.05) return 'At the summit';
  return `${fmtKm(m.distKm)} ${m.dir ?? ''} of the summit`.replace('  ', ' ');
}

/** "38 sections · 1820–3160 m" (range of the tops) */
export function groupLine(g: SectionGroup): string {
  const range = g.elMin === g.elMax ? fmtM(g.elMax) : `${Math.round(g.elMin)}–${fmtM(g.elMax)}`;
  return `${g.members.length} sections · ${range}`;
}

function SectionIcon() {
  return (
    <span className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-slate-200 text-slate-600">
      <Route size={13} strokeWidth={2.4} aria-hidden />
    </span>
  );
}

/**
 * Search field + results: tours, then route sections (grouped by summit, never with a verdict), then places.
 * Rendered in place of the search pill while open.
 */
export default function SearchPanel({
  open,
  onOpen,
  onClose,
  index,
  indexLoading,
  sectionIndex,
  ratings,
  upTo,
  regionNames,
  onPickTour,
  onPickSection,
  onShowSections,
  onPickPlace,
}: {
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  index: TourSearchIndex | null;
  indexLoading: boolean;
  /** Named network sections; null while loading or if they failed (then there are simply no section results). */
  sectionIndex: SectionSearchIndex | null;
  ratings: Record<string, RiskClass>;
  /** Tours that are Be careful only up to a height (m): tour id → height. */
  upTo: Record<string, number>;
  regionNames: Record<string, string>;
  onPickTour: (t: TourIndexEntry) => void;
  /** Open a section (`sn-…`); lat/lon = its top, for the map. */
  onPickSection: (id: string, lat: number, lon: number) => void;
  /** Show every section of a group on the map. */
  onShowSections: (members: SectionMember[]) => void;
  onPickPlace: (p: PlaceResult) => void;
}) {
  const [q, setQ] = useState('');
  const [places, setPlaces] = useState<PlaceResult[]>([]);
  const [placesLoading, setPlacesLoading] = useState(false);
  const [placesFailed, setPlacesFailed] = useState<PlaceSearch['failed']>(null);
  const [active, setActive] = useState(0);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [showAll, setShowAll] = useState<ReadonlySet<string>>(() => new Set());
  const inputRef = useRef<HTMLInputElement>(null);
  const keyNav = useRef(false);
  // Pointer type of the last press on a row that keeps search open ('' after a pick: keyboard).
  const lastPointer = useRef('');

  const tours = useMemo(() => (index && q.trim() ? searchTours(index, q, 8) : []), [index, q]);
  const groups = useMemo(() => (sectionIndex ? searchSections(sectionIndex, q, 3) : []), [sectionIndex, q]);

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

  const items = useMemo(
    () => searchItems(tours, groups, places, expanded, showAll, q),
    [tours, groups, places, expanded, showAll, q],
  );

  useEffect(() => {
    setActive(0);
    setExpanded(new Set());
    setShowAll(new Set());
  }, [q]);

  // Keep the keyboard row in view (the list scrolls once a group is open).
  useEffect(() => {
    if (!keyNav.current) return;
    keyNav.current = false;
    document.getElementById(`sr-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const toggle = (name: string) =>
    setExpanded((s) => {
      const next = new Set(s);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });

  const focusField = () => inputRef.current?.focus({ preventScroll: true });

  const pick = (it: SearchItem) => {
    if (it.kind === 'tour') onPickTour(it.tour);
    else if (it.kind === 'group') toggle(it.group.name);
    else if (it.kind === 'section') onPickSection(it.member.id, it.member.lat, it.member.lon);
    else if (it.kind === 'more') setShowAll((s) => new Set(s).add(it.group.name));
    else if (it.kind === 'sectionsMap') onShowSections(it.group.members);
    else onPickPlace(it.place);
    // Search stays open: keep the keys working (Escape must still close it).
    if (refocusAfterPick(it, lastPointer.current)) focusField();
    lastPointer.current = '';
  };

  // On the whole panel, not just the field: keys keep working wherever the focus is inside it.
  const onKeyDown = (e: React.KeyboardEvent) => {
    const fromField = e.target === inputRef.current;
    const action = searchKeyAction(e.key, fromField);
    if (action === 'close') {
      e.preventDefault();
      onClose();
    } else if (action === 'down' || action === 'up') {
      e.preventDefault();
      keyNav.current = true;
      setActive((a) => Math.max(0, Math.min(items.length - 1, a + (action === 'down' ? 1 : -1))));
      if (!fromField) focusField();
    } else if (action === 'pick' && items[active]) {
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
  const firstTour = items.findIndex((it) => it.kind === 'tour');
  const firstSection = items.findIndex((it) => it.kind === 'group' || it.kind === 'section');
  // A run of places gets a header: the leading place (placeFirst) and the rest after tours and sections.
  const placeHeader = (i: number): string | null => {
    if (items[i].kind !== 'place' || (i > 0 && items[i - 1].kind === 'place')) return null;
    return i > 0 && items[0].kind === 'place' ? 'More places' : 'Places';
  };
  const header = (text: string) => (
    <div className="px-4 pb-1 pt-3 text-[13px] font-medium text-slate-500" aria-hidden>
      {text}
    </div>
  );
  // Rows inside an open group are indented to the group's title (16 px + 22 px icon + 12 px gap).
  const rowClass = (i: number, minH: string, indent = false, extra?: string) =>
    cx(
      `flex ${minH} w-full items-center gap-3 py-2 pr-4 text-left`,
      indent ? 'pl-[50px]' : 'pl-4',
      i === active && 'bg-slate-900/[0.05]',
      extra,
    );

  const row = (it: SearchItem, i: number) => {
    const common = {
      type: 'button' as const,
      onClick: () => pick(it),
      onMouseEnter: () => setActive(i),
      ...rowFocusProps(it, (p) => (lastPointer.current = p)),
    };
    switch (it.kind) {
      case 'tour':
        return (
          <button {...common} className={rowClass(i, 'min-h-[52px]')}>
            <RiskMark cls={ratings[it.tour.id] ?? 'unknown'} size={22} upTo={upTo[it.tour.id]} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-medium text-slate-900">
                {it.tour.n} <span className="font-normal text-slate-500 tabular">{fmtM(it.tour.el)}</span>
              </span>
              <span className="block truncate text-[13px] text-slate-500">
                {upTo[it.tour.id] != null ? <UpToTag m={upTo[it.tour.id]} className="mr-1.5" /> : null}
                {[it.tour.r, regionNames[it.tour.rg]].filter(Boolean).join(', ')}
              </span>
            </span>
            {it.tour.d ? <span className="text-[13px] font-medium text-slate-600">{it.tour.d}</span> : null}
          </button>
        );
      case 'group':
        return (
          <button {...common} aria-expanded={it.open} className={rowClass(i, 'min-h-[52px]')}>
            <SectionIcon />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-medium text-slate-900">Route near {it.group.name}</span>
              <span className="block truncate text-[13px] text-slate-500 tabular">{groupLine(it.group)}</span>
            </span>
            <ChevronDown
              size={18}
              className={cx('shrink-0 text-slate-400 transition-transform', it.open && 'rotate-180')}
              aria-hidden
            />
          </button>
        );
      case 'section': {
        const where = sectionWhere(it.member);
        if (it.nested)
          return (
            <button {...common} className={rowClass(i, 'min-h-[48px]', true)}>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] text-slate-900 tabular">{sectionLine(it.member)}</span>
                {where ? <span className="block truncate text-[13px] text-slate-500 tabular">{where}</span> : null}
              </span>
            </button>
          );
        return (
          <button {...common} className={rowClass(i, 'min-h-[52px]')}>
            <SectionIcon />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] font-medium text-slate-900">Route near {it.group.name}</span>
              <span className="block text-[13px] leading-snug text-slate-500 tabular">
                {sectionLine(it.member)}
                {where ? ` · ${where}` : ''}
              </span>
            </span>
          </button>
        );
      }
      case 'more':
        return (
          <button {...common} className={rowClass(i, 'min-h-[44px]', true, 'text-[14px] font-medium text-sky-700')}>
            Show all {it.group.members.length}
          </button>
        );
      case 'sectionsMap':
        return (
          <button {...common} className={rowClass(i, 'min-h-[44px]', true, 'text-[14px] font-medium text-sky-700')}>
            <MapPin size={15} strokeWidth={2.4} className="-ml-0.5 shrink-0" aria-hidden />
            Show all on map
          </button>
        );
      case 'place':
        return (
          <button {...common} className={rowClass(i, 'min-h-[48px]')}>
            <span className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full bg-slate-200 text-slate-600">
              <MapPin size={13} strokeWidth={2.4} aria-hidden />
            </span>
            <span className="min-w-0 flex-1 truncate text-[15px] text-slate-900">{it.place.label}</span>
          </button>
        );
    }
  };

  const key = (it: SearchItem, i: number) => {
    switch (it.kind) {
      case 'tour':
        return `t${it.tour.id}`;
      case 'group':
        return `g${it.group.name}`;
      case 'section':
        return `s${it.member.id}`;
      case 'more':
        return `m${it.group.name}`;
      case 'sectionsMap':
        return `v${it.group.name}`;
      case 'place':
        return `p${i}`;
    }
  };

  return (
    <div className="relative min-w-0 flex-1" onKeyDown={onKeyDown}>
      <div className="glass flex h-12 items-center gap-2 rounded-full pl-4 pr-1.5">
        <Search size={19} strokeWidth={2.2} className="shrink-0 text-slate-500" aria-hidden />
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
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
            {items.map((it, i) => {
              const placeTitle = placeHeader(i);
              return (
                <Fragment key={key(it, i)}>
                  {i === firstTour ? (
                    <li role="presentation" className="px-4 pb-1 pt-2 text-[13px] font-medium text-slate-500">
                      Tours
                    </li>
                  ) : null}
                  <li
                    role="option"
                    id={`sr-${i}`}
                    aria-selected={i === active}
                    aria-label={
                      it.kind === 'section' && it.nested
                        ? [`Route near ${it.group.name}`, sectionLine(it.member), sectionWhere(it.member)].filter(Boolean).join(', ')
                        : undefined
                    }
                  >
                    {i === firstSection ? header('Route sections') : null}
                    {placeTitle ? header(placeTitle) : null}
                    {row(it, i)}
                  </li>
                </Fragment>
              );
            })}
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
