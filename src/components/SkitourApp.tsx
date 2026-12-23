'use client';

import dynamic from 'next/dynamic';
import { Info, Layers, LocateFixed } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dailySnowCurrent, snowFlags } from '@/lib/conditions';
import {
  keys as dataKeys,
  liveMismatch,
  peekCached,
  refreshBulletin,
  refreshRatings,
  useBulletin,
  useGuideStatus,
  useOnVisible,
  useRatings,
  useSectionSearch,
  useSnow,
  useTourDetail,
  useTourDetails,
  useTourIndex,
  useTourLines,
  useWeather,
  type PlaceResult,
} from '@/lib/data';
import { dayOptions, difficultyBucket, fmtRelativeDayTime, gainBucket, zurichDate } from '@/lib/format';
import { mayUseGarmin, useGarminStatus } from '@/lib/garmin-session';
import { tourToGpx, gpxFileName, GPX_MIME } from '@/lib/gpx';
import { rateTrack, regionDangerLevel, regionLevels } from '@/lib/risk';
import { powderEstimate, recentWeather, type PowderEstimate } from '@/lib/powder';
import { estimateSnow, sameSummitRoutes, type TourSnow } from '@/lib/routes';
import { buildSectionSearch, buildTourSearch, sectionsView, type SectionMember } from '@/lib/search';
import { favoriteCut, useFavorites } from '@/lib/favorites';
import { HISTORY_DOC, HISTORY_TOUR, historyStep, historyTour, tourHistoryState } from '@/lib/history';
import { isSectionId } from '@/lib/section';
import { sectionTrack } from '@/lib/section-track';
import { higherStarts, snowAtStart, usableDepthGrid, type CmAt, type HigherStart, type SnowStart } from '@/lib/snow-start';
import { STORAGE_KEYS, usePersistentState } from '@/lib/storage';
import { holdTitle, tourTitle } from '@/lib/doc-title';
import {
  carefulUpTo,
  cutFromTurn,
  cutRange,
  rateCut,
  suggestTurn,
  travelledDetail,
  turnaroundText,
  type CutRating,
  type RouteCut,
  type TurnSuggestion,
} from '@/lib/trim';
import { shownVerdicts } from '@/lib/verdict';
import type {
  DangerLevel,
  DangerSubdivision,
  GuideRequest,
  LatLon,
  MapAltRoute,
  RegionBulletin,
  RiskClass,
  SnowMapLayerId,
  SnowStation,
  TourDetail,
  TourIndexEntry,
  TourMapProps,
  TourRisk,
  TrackRisk,
} from '@/lib/types';
import AboutSheet from './AboutSheet';
import WatchSheet from './WatchSheet';
import { BottomSheet, type Snap } from './BottomSheet';
import { mergeStations, useDayWeather, useNearbyStations } from './ConditionsSections';
import DayPicker from './DayPicker';
import GuideChat from './GuideChat';
import { useDepthClock } from './depth-clock';
import { useMediaQuery, useMounted, useSafeAreaBottom } from './hooks';
import LayersSheet from './LayersSheet';
import { DEFAULT_LAYERS, validateLayers, type LayerPrefs } from './map/layer-prefs';
import { snowMapStatus, useSnowMap } from './map/snowmap-data';
import { gridValueAt } from './map/snowmap-image';
import RoutePicker, { type PickerRoute } from './RoutePicker';
import { FirstRunHint, MapErrorBoundary, MapPlaceholder, Toast, type ToastMsg } from './Overlays';
import SearchPanel from './SearchPanel';
import SnowFilterSheet, { type SnowDataStatus } from './SnowFilterSheet';
import TourDetailPanel, { dayNoteText, headerInfo, noBulletinDayLabel } from './TourDetailPanel';
import TourListPanel, {
  EMPTY_FILTERS,
  hasFilter,
  hasSnowFilter,
  rowSnowOf,
  type ListItem,
  type Situation,
  type TourFilters,
  type VerdictState,
} from './TourListPanel';
import { IconButton, Spinner, cx, verdictText, type LiveNote } from './ui';

const TourMap = dynamic(() => import('@/components/map/TourMap'), {
  ssr: false,
  loading: () => <MapPlaceholder />,
});

// ─────────────────────────── constants ───────────────────────────

const CH_BBOX: [number, number, number, number] = [5.9, 45.8, 10.5, 47.85];
/** The route lines (~650 KB) load once the map is zoomed in this far with the route layer on. */
const LINES_LOAD_ZOOM = 9.5;
const EMPTY_TOURS: TourIndexEntry[] = [];
const EMPTY_STATIONS: SnowStation[] = [];
const NO_VERDICTS: ReturnType<typeof shownVerdicts> = { ratings: {}, upTo: {} };
const EMPTY_ALTS: MapAltRoute[] = [];
const EMPTY_HIGHER: HigherStart[] = [];
const SUB_RANK: Record<string, number> = { minus: 0, neutral: 1, plus: 2 };
const LIST_ORDER: Record<RiskClass, number> = { green: 0, orange: 1, red: 2, unknown: 3 };
/** Sidebar width on wide screens (landscape phones add their left safe area on top). */
const SIDEBAR_W = 400;
/** At most this many forced refetches to bring ratings and bulletin in line, until the next retry / foreground. */
const MAX_SYNC_TRIES = 4;
/**
 * Verdicts stay hidden while ratings and bulletin disagree, and an expired bulletin is flagged. A server can hold
 * the previous bulletin for a few minutes after a publication, so try again on our own a few times.
 */
const AUTO_SYNC_MS = 75_000;
const MAX_AUTO_SYNC = 4;

/** This page load, for the history entries it pushes (src/lib/history.ts). */
const PAGE_LOAD = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

function unknownTrack(detail: TourDetail): TrackRisk {
  const n = detail.lat.length;
  return {
    risk: { cls: 'unknown', score: 0, level: 0, redM: 0, orangeM: 0, problems: [], reasons: [] },
    samples: new Array<RiskClass>(n).fill('unknown'),
    core: new Array<boolean>(n).fill(false),
  };
}

function summitRegion(detail: TourDetail, regions: string[]): string {
  for (let i = detail.ri.length - 1; i >= 0; i--) {
    const r = detail.ri[i];
    if (r >= 0 && r < regions.length) return regions[r];
  }
  return '';
}

// ─────────────────────────── app ───────────────────────────

export default function SkitourApp() {
  const mounted = useMounted();
  const isDesktop = useMediaQuery('(min-width: 768px)');
  const safeBottom = useSafeAreaBottom();

  // Live + static data
  const indexState = useTourIndex();
  const bulletinState = useBulletin('en');
  const ratingsState = useRatings();
  const index = indexState.data;
  const bulletin = bulletinState.data;
  const bulletinStatus: 'loading' | 'ok' | 'error' = bulletin ? 'ok' : bulletinState.loading ? 'loading' : 'error';
  const indexStatus: 'loading' | 'ok' | 'error' = index ? 'ok' : indexState.loading ? 'loading' : 'error';

  // Preferences
  const [layers, setLayers] = usePersistentState<LayerPrefs>(STORAGE_KEYS.layers, DEFAULT_LAYERS, validateLayers);
  const favorites = useFavorites();
  const { toggle: toggleFavorite, setCut: setFavoriteCut } = favorites;
  // Ids only (in order): moving a favourite's turnaround must not re-filter the list or redraw the map points.
  const favKey = favorites.list.map((f) => f.id).join('\n');
  const favIds = useMemo(() => (favKey ? favKey.split('\n') : []), [favKey]);
  const savedIds = useMemo(() => new Set(favIds), [favIds]);
  // Your own turnaround per tour, for this visit (favourites keep theirs on the device).
  const [cuts, setCuts] = useState<Record<string, RouteCut | null>>({});
  const [hintDismissed, setHintDismissed, hintHydrated] = usePersistentState<boolean>(STORAGE_KEYS.hint, false, (v) => v === true);

  // UI state
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [days, setDays] = useState(() => dayOptions());
  const [dayOffset, setDayOffset] = useState(0);
  const [viewport, setViewport] = useState<{ bbox: [number, number, number, number]; zoom: number } | null>(null);
  const [focus, setFocus] = useState<TourMapProps['focus']>(null);
  const [userLocation, setUserLocation] = useState<LatLon | null>(null);
  const [locating, setLocating] = useState(false);
  const [snap, setSnap] = useState<Snap>('peek');
  const [sheetPx, setSheetPx] = useState(150);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchUsed, setSearchUsed] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [watchFile, setWatchFile] = useState<File | null>(null); // open while set
  const garminStatus = useGarminStatus(aboutOpen);
  const garmin = mayUseGarmin(garminStatus);
  const [guideOpen, setGuideOpen] = useState(false);
  const [filters, setFilters] = useState<TourFilters>(EMPTY_FILTERS);
  const [snowSheetOpen, setSnowSheetOpen] = useState(false);
  // Snow stations: for the open tour, the snow overlay, the snow filters and the list rows. Once the list has been
  // on screen (half/full sheet, or the sidebar) they stay loaded.
  const listVisible = !selectedId && ((mounted && isDesktop) || snap !== 'peek');
  const [snowWanted, setSnowWanted] = useState(false);
  useEffect(() => {
    if (listVisible || snowSheetOpen) setSnowWanted(true);
  }, [listVisible, snowSheetOpen]);
  const snowState = useSnow(
    !!selectedId || layers.overlays.snow || hasSnowFilter(filters) || listVisible || snowSheetOpen || snowWanted,
  );
  // The snow map grid (/api/snowmap): only while the snow map is on, one layer at a time. Display only.
  const snowMapState = useSnowMap(layers.overlays.snow ? layers.snowLayer : null);
  const setSnowLayer = useCallback(
    (snowLayer: SnowMapLayerId) => setLayers((p) => (p.snowLayer === snowLayer ? p : { ...p, snowLayer })),
    [setLayers],
  );
  const [toast, setToast] = useState<ToastMsg | null>(null);
  const focusKey = useRef(0);
  const listSnapRef = useRef<Snap>('peek');

  const notify = useCallback((text: string) => setToast({ text, key: Date.now() }), []);
  const day = days[dayOffset] ?? days[0];
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const snapRef = useRef(snap);
  snapRef.current = snap;

  // ─────────── deep link + URL sync ───────────
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('tour');
    if (id) {
      setSelectedId(id);
      setSnap('half');
    }
    setDays(dayOptions());
  }, []);

  // Back / Forward (phone back button, edge swipe): follow the URL's ?tour. Closing resets like closeTour.
  useEffect(() => {
    const onPop = () => {
      const id = new URLSearchParams(window.location.search).get('tour');
      const cur = selectedRef.current;
      if (id) {
        if (id === cur) return;
        if (!cur) listSnapRef.current = snapRef.current;
        setSelectedId(id);
        setSnap('half');
      } else if (cur) {
        setSelectedId(null);
        setGuideOpen(false);
        setSnap(listSnapRef.current === 'full' ? 'half' : listSnapRef.current);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // The open tour in the URL and the browser history: opening one pushes an entry, so the phone's Back closes it
  // instead of leaving the app; switching routes replaces it; closing steps back over our own entry (src/lib/history.ts).
  const urlTour = useRef<string | null>(null);
  useEffect(() => {
    if (!mounted) return;
    const prev = urlTour.current;
    urlTour.current = selectedId;
    const url = new URL(window.location.href);
    if (selectedId) url.searchParams.set('tour', selectedId);
    else url.searchParams.delete('tour');
    const next = `${url.pathname}${url.search}${url.hash}`;
    const cur = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    const state: unknown = window.history.state;
    const ownEntry = !!prev && historyTour(state, PAGE_LOAD) === prev;
    const step = historyStep(prev, selectedId, { urlMatches: next === cur, ownEntry });
    if (step === 'push' && selectedId) {
      // only our keys: Next's patched pushState adds its own and updates its router URL
      window.history.pushState({ [HISTORY_TOUR]: selectedId, [HISTORY_DOC]: PAGE_LOAD }, '', next);
    } else if (step === 'replace') {
      // our entry follows the open route, so closing later still steps back over it
      window.history.replaceState(ownEntry && selectedId ? tourHistoryState(state, selectedId, PAGE_LOAD) : state, '', next);
    } else if (step === 'back') {
      window.history.back();
    }
  }, [selectedId, mounted]);

  // ─────────── ratings ───────────
  // Every tour is rated server-side (/api/ratings) from terrain fingerprints that stay off the phone;
  // the selected tour is re-rated here from its full track with the same engine (see `track` below).
  // Ratings and bulletin are fetched and cached separately (CDN, server, client), so around an SLF publication
  // they can come from different bulletins. Verdicts are only shown when they match the bulletin on screen;
  // otherwise the side that is behind is fetched again past the caches.
  const ratingsData = ratingsState.data;
  const behind = liveMismatch(bulletin?.publicationTime, ratingsData?.publicationTime);
  const ratingsOk = !!ratingsData && !!bulletin && !behind;
  // A later day picked before its bulletin is out (the latest one ends before it): no verdicts for it anywhere.
  const dayNote = useMemo(() => {
    if (!bulletin?.validTo || !day) return null;
    const t = new Date(bulletin.validTo);
    if (Number.isNaN(t.getTime())) return null;
    return day.date > zurichDate(t) ? dayNoteText(day) : null;
  }, [bulletin, day]);
  const dayAhead = !!dayNote;

  const reloadBulletin = bulletinState.reload;
  const reloadRatings = ratingsState.reload;
  const [syncing, setSyncing] = useState(false);
  const syncSeq = useRef(0);
  const syncTried = useRef(new Set<string>());

  const watchSync = useCallback((p: Promise<unknown>) => {
    const seq = ++syncSeq.current;
    setSyncing(true);
    const done = () => {
      if (syncSeq.current === seq) setSyncing(false);
    };
    p.then(done, done);
  }, []);

  // One forced refetch per pair of publications, a few at most: an out-of-date server copy can't cause a loop.
  const syncPair = behind && bulletin && ratingsData ? `${bulletin.publicationTime}|${ratingsData.publicationTime}` : null;
  const syncPairRef = useRef(syncPair);
  syncPairRef.current = syncPair;

  /** Refetch bulletin + ratings past the client cache and the CDN copy (Retry, expired bulletin). */
  const retryLive = useCallback(() => {
    syncTried.current.clear();
    // This refetch covers the pair on screen; a different pair afterwards gets its own targeted refetch.
    if (syncPairRef.current) syncTried.current.add(syncPairRef.current);
    watchSync(Promise.allSettled([refreshBulletin('en'), refreshRatings()]));
    reloadBulletin();
    reloadRatings();
  }, [watchSync, reloadBulletin, reloadRatings]);

  const syncDue = !!syncPair && !syncTried.current.has(syncPair) && syncTried.current.size < MAX_SYNC_TRIES;
  // Counts as catching up from the first render (the refetch starts in an effect), so "out of date" never flashes.
  const catchingUp = syncing || syncDue;

  useEffect(() => {
    if (!behind || !bulletin || !ratingsData || !syncPair || !syncDue) return;
    syncTried.current.add(syncPair);
    if (behind === 'ratings') {
      watchSync(refreshRatings(bulletin.publicationTime));
      reloadRatings();
    } else {
      watchSync(refreshBulletin('en', ratingsData.publicationTime));
      reloadBulletin();
    }
  }, [behind, bulletin, ratingsData, syncPair, syncDue, watchSync, reloadBulletin, reloadRatings]);

  const verdictState: VerdictState = ratingsOk
    ? 'ok'
    : behind
      ? catchingUp
        ? 'updating'
        : 'outdated'
      : ratingsState.error && !ratingsData
        ? 'error'
        : 'loading';

  // An expired bulletin is never shown as current: re-render when it runs out, and fetch the next one past the CDN.
  const [now, setNow] = useState(() => Date.now());
  const validToMs = bulletin ? Date.parse(bulletin.validTo) : NaN;
  const expired = Number.isFinite(validToMs) && validToMs <= now;
  useEffect(() => {
    if (!Number.isFinite(validToMs)) return;
    const wait = validToMs - Date.now();
    if (wait <= 0 || wait > 0x7fffffff) return;
    const t = setTimeout(() => setNow(Date.now()), wait + 1000);
    return () => clearTimeout(t);
  }, [validToMs]);

  // One switch greys the list, map pins and clusters, alternatives, search, the route picker, a section's joined
  // routes and the "Start higher" rows: today's verdicts never stand in for a day the bulletin doesn't cover.
  // `upTo`: tours shown as Be careful only up to a height (m), the top is Not today. Like the turnaround on the tour
  // page only with a current bulletin; otherwise they stay Not today.
  const currentBulletin = !expired && !bulletinState.error;
  const { ratings, upTo } = useMemo(
    () => (ratingsOk && !dayAhead && ratingsData ? shownVerdicts(ratingsData, currentBulletin) : NO_VERDICTS),
    [ratingsOk, dayAhead, ratingsData, currentBulletin],
  );
  const expiredRefreshFor = useRef<string | null>(null);
  useEffect(() => {
    if (!expired || !bulletin || expiredRefreshFor.current === bulletin.validTo) return;
    expiredRefreshFor.current = bulletin.validTo;
    retryLive();
  }, [expired, bulletin, retryLive]);

  // Out-of-sync verdicts or an expired bulletin: keep trying on our own for a few minutes (then Retry / foreground).
  const autoSyncs = useRef(0);
  const needsSync = verdictState === 'outdated' || expired;
  const liveSettled = verdictState === 'ok' && !expired;
  useEffect(() => {
    if (liveSettled) autoSyncs.current = 0;
  }, [liveSettled]);
  useEffect(() => {
    if (!needsSync || syncing || autoSyncs.current >= MAX_AUTO_SYNC) return;
    const t = setTimeout(() => {
      autoSyncs.current++;
      retryLive();
    }, AUTO_SYNC_MS);
    return () => clearTimeout(t);
  }, [needsSync, syncing, retryLive]);

  const levels = useMemo(() => (bulletin ? regionLevels(bulletin) : {}), [bulletin]);

  const regionNames = useMemo(
    () => ({ ...(bulletin?.regionNames ?? {}), ...(index?.regionNames ?? {}) }),
    [bulletin, index],
  );

  // Route lines: every tour and network section as a tappable line. Loaded once needed, then kept.
  const [linesWanted, setLinesWanted] = useState(false);
  const linesNeeded =
    (layers.overlays.skiRoutes && (viewport?.zoom ?? 0) >= LINES_LOAD_ZOOM) ||
    !!selectedId?.startsWith('sn-') ||
    (filters.saved && favIds.some((id) => id.startsWith('sn-')));
  useEffect(() => {
    if (linesNeeded) setLinesWanted(true);
  }, [linesNeeded]);
  const linesState = useTourLines(linesWanted);
  const lines = linesState.data;
  // A failed load is retried when the route layer is switched on again or the app comes back (useOnVisible).
  const linesRef = useRef(linesState);
  linesRef.current = linesState;
  useEffect(() => {
    if (layers.overlays.skiRoutes && linesRef.current.error) linesRef.current.reload();
  }, [layers.overlays.skiRoutes]);
  const linesFailed = !!linesState.error;
  useEffect(() => {
    if (linesFailed) notify('Route lines couldn’t load. Retrying when you come back.');
  }, [linesFailed, notify]);

  // Tours by id; network sections (x = 1) too, so a tapped section opens like a tour. Sections stay out of the
  // list, clusters and filters, which all use index.tours (search lists them from sections-search.json).
  const entryById = useMemo(() => {
    const m = new Map((index?.tours ?? []).map((t) => [t.id, t]));
    for (const s of lines?.sections ?? []) if (!m.has(s.id)) m.set(s.id, { ...s, x: 1 as const });
    return m;
  }, [index, lines]);

  const searchIndex = useMemo(
    () => (searchUsed && index ? buildTourSearch(index.tours, regionNames) : null),
    [searchUsed, index, regionNames],
  );
  // Named route sections for search, grouped by summit (no verdict). A failed load only means no section results
  // (retried when search opens again).
  const sectionSearchState = useSectionSearch(searchUsed);
  const sectionSearch = sectionSearchState.data;
  const sectionIndex = useMemo(
    () => (sectionSearch ? buildSectionSearch(sectionSearch, index?.tours ?? EMPTY_TOURS) : null),
    [sectionSearch, index],
  );

  // ─────────── viewport list ───────────
  const bbox = viewport?.bbox ?? CH_BBOX;
  const inView = useMemo(() => {
    if (!index) return EMPTY_TOURS;
    const [w, s, e, n] = bbox;
    return index.tours.filter((t) => t.lon >= w && t.lon <= e && t.lat >= s && t.lat <= n);
  }, [index, bbox]);

  // Snow per tour from the nearest SLF stations (estimateSnow): one estimate per tour, report and hour, worked out when
  // first needed (the rows on screen; every tour while a snow filter is on) and shared by the rows, the filters and the
  // detail.
  const snowReport = snowState.data;
  const hasDailySnow = !!snowReport?.dailyDates?.length;
  // `now` moves on when the app comes back: within the hour the estimates are kept, at the next hour stations that got
  // too old (36 h) drop out and SLF's daily new snow is checked for age again.
  const nowHour = Math.floor(now / 3_600_000);
  const snowCache = useMemo(() => {
    const at = Date.now();
    return {
      report: snowReport,
      at,
      byId: new Map<string, TourSnow | null>(),
      // SLF's daily new snow more than a day old counts as missing for the rows and the new-snow filter.
      dailyCurrent: dailySnowCurrent(snowReport?.dailyDates, at),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snowReport, nowHour]);
  const newSnowOk = hasDailySnow && snowCache.dailyCurrent;
  const snowOf = useCallback(
    (t: TourIndexEntry): TourSnow | null => {
      const { report, byId, at } = snowCache;
      if (!report) return null;
      let v = byId.get(t.id);
      if (v === undefined) {
        try {
          v = estimateSnow(t, report, at);
        } catch {
          v = null;
        }
        byId.set(t.id, v);
      }
      return v;
    },
    [snowCache],
  );
  const rowSnow = useCallback(
    (t: TourIndexEntry) => (snowCache.report ? rowSnowOf(snowOf(t), snowCache.dailyCurrent) : null),
    [snowCache, snowOf],
  );
  const snowStatus: SnowDataStatus = snowReport
    ? newSnowOk
      ? 'ok'
      : 'noNewSnow'
    : snowState.error
      ? 'error'
      : snowState.loading
        ? 'loading'
        : 'idle';

  const anyFilter = hasFilter(filters);
  const passes = useCallback(
    (t: TourIndexEntry) => {
      // Paused (not cleared) while no verdicts show for the picked day.
      if (filters.favourable && !dayAhead && ratings[t.id] !== 'green') return false;
      if (filters.saved && !savedIds.has(t.id)) return false;
      if (filters.difficulty.length) {
        const b = difficultyBucket(t.d);
        if (!b || !filters.difficulty.includes(b)) return false;
      }
      if (filters.gain.length && !filters.gain.includes(gainBucket(t.g))) return false;
      // Until the snow data is in (or if it fails) the snow filters are not applied; the list says so. The new-snow
      // filter also needs SLF's daily new snow, at most a day old. Tours without a station in reach are hidden.
      const depthOn = filters.snow > 0 && !!snowReport;
      const freshOn = filters.fresh > 0 && newSnowOk;
      if (depthOn || freshOn) {
        const s = snowOf(t);
        if (!s) return false;
        if (depthOn && s.hs < filters.snow) return false;
        if (freshOn && (s.hn3 == null || s.hn3 < filters.fresh)) return false;
      }
      return true;
    },
    [filters, dayAhead, ratings, savedIds, snowReport, newSnowOk, snowOf],
  );

  const listItems: ListItem[] = useMemo(() => {
    const cx0 = (bbox[0] + bbox[2]) / 2;
    const cy0 = (bbox[1] + bbox[3]) / 2;
    const k = Math.cos((cy0 * Math.PI) / 180);
    const arr: (ListItem & { rank: number; dist: number })[] = [];
    // Favorites are your own list: all of them, wherever the map is.
    const base: TourIndexEntry[] = filters.saved
      ? favIds.flatMap((id) => {
          const e = entryById.get(id);
          return e ? [e] : [];
        })
      : inView;
    for (const t of base) {
      if (anyFilter && !passes(t)) continue;
      const cls = ratings[t.id] ?? 'unknown';
      const dx = (t.lon - cx0) * k;
      const dy = t.lat - cy0;
      // No snow here: TourListPanel works it out for the rows it shows (rowSnow).
      arr.push({
        entry: t,
        cls,
        upTo: upTo[t.id] ?? null,
        // Be careful up to a height only: after the tours that are Be careful to the top
        rank: LIST_ORDER[cls] + (upTo[t.id] != null ? 0.5 : 0),
        dist: dx * dx + dy * dy,
      });
    }
    // Verdict first, then distance: snow never lifts a tour above a safer one.
    arr.sort((a, b) => a.rank - b.rank || a.dist - b.dist);
    return arr;
  }, [inView, bbox, ratings, upTo, anyFilter, passes, filters.saved, favIds, entryById]);

  const mapTours = useMemo(() => {
    if (!index) return EMPTY_TOURS;
    if (!anyFilter) return index.tours;
    return index.tours.filter((t) => passes(t) || t.id === selectedId);
  }, [index, anyFilter, passes, selectedId]);

  const situation: Situation | null = useMemo(() => {
    if (!bulletin) return null;
    const zoom = viewport?.zoom ?? 7;
    const pickBest = (regionIds: Iterable<string>) => {
      let best = 0;
      const at: string[] = [];
      for (const rg of regionIds) {
        const l = levels[rg];
        if (!l) continue;
        if (l > best) {
          best = l;
          at.length = 0;
          at.push(rg);
        } else if (l === best) at.push(rg);
      }
      return { best, at };
    };
    let scope: Situation['scope'] = 'view';
    let { best, at } = zoom >= 8 ? pickBest(new Set(inView.map((t) => t.rg))) : { best: 0, at: [] as string[] };
    if (!best) {
      scope = 'switzerland';
      ({ best, at } = pickBest(Object.keys(levels)));
    }
    if (!best) return null;
    let sub: DangerSubdivision | undefined;
    for (const rg of at.slice(0, 60)) {
      const d = regionDangerLevel(bulletin, rg);
      if (d && d.level === best && d.sub && (sub == null || SUB_RANK[d.sub] > SUB_RANK[sub])) sub = d.sub;
    }
    return { level: best as DangerLevel, sub, scope, validTo: bulletin.validTo };
  }, [bulletin, levels, inView, viewport]);

  // A newer bulletin exists (the ratings come from it) but it didn't load.
  const bulletinBehind = behind === 'bulletin' && !catchingUp;
  const bulletinStale = !!bulletin && (expired || !!bulletinState.error || bulletinBehind);
  // Whether the latest bulletin speaks for the selected day (the guide must not give a "go" from an older one, and
  // the one-tap turnaround isn't offered). A newer bulletin that didn't load means this one no longer does either.
  const dayCovered = !!bulletin && !dayNote && !expired && !bulletinBehind;
  // What the user must know about the live data, most important first; it replaces the day note.
  const liveNote: LiveNote | null = !bulletin
    ? null
    : expired
      ? { text: `This bulletin expired ${fmtRelativeDayTime(bulletin.validTo)}.`, retry: true, busy: syncing }
      : bulletinState.error || bulletinBehind
        ? {
            // Keep the day note's point: this bulletin doesn't speak for a later day either.
            text: `Couldn’t refresh. Showing the bulletin from ${fmtRelativeDayTime(bulletin.publicationTime)}.${
              dayNote ? ' The bulletin for this day isn’t out yet.' : ''
            }`,
            retry: true,
            busy: syncing,
          }
        : dayNote
          ? { text: dayNote }
          : null;

  // ─────────── selected tour ───────────
  const entry = selectedId ? entryById.get(selectedId) ?? null : null;
  const detailState = useTourDetail(selectedId);
  const detail = detailState.data && detailState.data.id === selectedId ? detailState.data : null;
  // Sections are named by the route lines, tours by the index: only "not found" once the list that would name it is in.
  const knownList = isSectionId(selectedId) ? !!lines : !!index;
  const notFound = !!selectedId && knownList && !entry && !!detailState.error;

  // Other routes to the same summit: switchable in the sheet and as tappable lines on the map (tours only).
  const routeGroup = useMemo(
    () => (entry && index && entry.x !== 1 ? sameSummitRoutes(index.tours, entry) : EMPTY_TOURS),
    [entry, index],
  );
  // Load the whole group (selected one included) so switching inside it keeps the same key: no flicker.
  const groupIds = useMemo(() => (routeGroup.length > 1 ? routeGroup.map((t) => t.id) : null), [routeGroup]);
  const groupDetails = useTourDetails(groupIds);
  const alternatives: MapAltRoute[] = useMemo(() => {
    if (!groupIds || !groupDetails.data) return EMPTY_ALTS;
    return groupDetails.data.map((d) => ({
      id: d.id,
      label: entryById.get(d.id)?.r || d.name,
      cls: ratings[d.id] ?? 'unknown',
      lat: d.lat,
      lon: d.lon,
    }));
  }, [groupIds, groupDetails.data, entryById, ratings]);

  // A network section is only a piece of a route: never Favourable on its own (src/lib/section.ts).
  const isSection = isSectionId(selectedId);
  const track: TrackRisk | null = useMemo(() => {
    if (!detail) return null;
    // No bulletin for the picked day: grey profile and route, no verdict carried over from today.
    if (!index || !bulletin || dayAhead) return unknownTrack(detail);
    try {
      const t = rateTrack(detail, index.regions, bulletin);
      // a section with no verdict draws no green either (section-track.ts)
      return isSection ? sectionTrack(t) : t;
    } catch (e) {
      console.error('[skitour] track rating failed', e);
      return unknownTrack(detail);
    }
  }, [detail, index, bulletin, isSection, dayAhead]);

  // Your version of the tour (turn around before the top): rated on its own, shown next to the full verdict.
  const cut: RouteCut | null = selectedId
    ? selectedId in cuts
      ? cuts[selectedId]
      : favoriteCut(favorites.byId.get(selectedId))
    : null;
  const cutB = cut?.b;
  const range = useMemo(
    () => (detail && cutB !== undefined ? cutRange(detail, { b: cutB }) : null),
    [detail, cutB],
  );
  const cutRating: CutRating | null = useMemo(() => {
    if (!detail || !range || !index || !bulletin || dayAhead) return null;
    try {
      const r = rateCut(detail, { b: detail.d[range[1]] }, index.regions, bulletin);
      if (!r || !isSection) return r;
      const track = sectionTrack({ ...r.track, risk: r.risk });
      return { ...r, risk: track.risk, track };
    } catch (e) {
      console.error('[skitour] cut rating failed', e);
      return null;
    }
  }, [detail, range, index, bulletin, isSection, dayAhead]);
  // Still waiting for what the rating needs (not failed): show "working it out", never "couldn't rate".
  const cutPending = !!range && !cutRating && !dayAhead && (indexStatus === 'loading' || bulletinStatus === 'loading');
  // One tap "turn around before the red part": a shorter route rated like any cut (suggestTurn). Only once the
  // track, index and bulletin the full verdict uses are all in, only for a day that bulletin covers (and not with an
  // out-of-date one); never for a network section.
  const regions = index?.regions;
  const suggestOk = dayCovered && !bulletinStale;
  const suggestion: TurnSuggestion | null = useMemo(() => {
    if (!detail || !regions || !bulletin || isSection || !suggestOk) return null;
    try {
      return suggestTurn(detail, regions, bulletin);
    } catch (e) {
      console.error('[skitour] turnaround suggestion failed', e);
      return null;
    }
  }, [detail, regions, bulletin, isSection, suggestOk]);

  const trackRisk: TourRisk | null =
    (bulletin && index && track && detail ? track.risk : null) ??
    (bulletinStatus === 'error' && track ? track.risk : null);

  const info = headerInfo(entry, detail);
  const infoName = info?.name;
  // Held, not just set: on a direct link Next's streamed metadata would write the default title over it.
  useEffect(() => holdTitle(tourTitle(infoName)), [infoName]);
  const rg = entry?.rg || (detail && index ? summitRegion(detail, index.regions) : '');
  const regionName = rg ? regionNames[rg] ?? '' : '';
  const regionBulletin: RegionBulletin | null = useMemo(() => {
    if (!bulletin || !rg) return null;
    const key = bulletin.regionToBulletin[rg];
    return (key && bulletin.bulletins[key]) || null;
  }, [bulletin, rg]);

  // Until the route file is in (or if it fails), show the tour's verdict from the list, which the map shows too.
  const listUpTo = selectedId ? upTo[selectedId] ?? null : null;
  const listCls = listUpTo != null ? 'red' : selectedId ? ratings[selectedId] : undefined; // the full tour's own
  const fallbackRisk: TourRisk | null = useMemo(() => {
    if (!bulletin || !listCls || listCls === 'unknown') return null;
    const lvl = rg ? regionDangerLevel(bulletin, rg) : null;
    return { cls: listCls, score: 0, level: lvl?.level ?? 0, sub: lvl?.sub, redM: 0, orangeM: 0, problems: [], reasons: [] };
  }, [bulletin, listCls, rg]);
  const selectedRisk: TourRisk | null = trackRisk ?? fallbackRisk;
  // Only the top is red: Be careful up to this height (from the track, like the list's value from the server).
  const carefulTo = trackRisk && detail ? carefulUpTo(detail, trackRisk, suggestion) : trackRisk ? null : listUpTo;
  const verdictLoading =
    // The bulletin is catching up with newer ratings: its verdict would be out of date.
    (behind === 'bulletin' && catchingUp) ||
    (!selectedRisk &&
      (bulletinStatus === 'loading' ||
        (bulletinStatus === 'ok' && (detailState.loading || (!!detail && indexStatus === 'loading')))));

  const tourBand = useMemo(() => {
    if (entry) return { el: entry.el, lo: entry.lo, hi: entry.hi };
    if (detail) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const e of detail.el) {
        if (e < lo) lo = e;
        if (e > hi) hi = e;
      }
      return { el: detail.summit.el, lo, hi };
    }
    return null;
  }, [entry, detail]);

  const wxPoint = useMemo(() => {
    if (entry) return { lat: entry.lat, lon: entry.lon, el: entry.el };
    if (detail) return { lat: detail.summit.lat, lon: detail.summit.lon, el: detail.summit.el };
    return null;
  }, [entry, detail]);
  const weatherState = useWeather(wxPoint);
  const { day: weatherDay, flags: wxFlags } = useDayWeather(weatherState.data, day.date, tourBand);

  // Snow at the open tour: the same estimate as its list row (sections and tours not in the index: from the route file).
  const tourSnow: TourSnow | null = useMemo(() => {
    if (!snowCache.report) return null;
    if (entry) return snowOf(entry);
    if (!detail || !tourBand) return null;
    try {
      const { summit, start } = detail;
      const t = { lat: summit.lat, lon: summit.lon, slat: start.lat, slon: start.lon, lo: tourBand.lo, hi: tourBand.hi };
      return estimateSnow(t, snowCache.report, snowCache.at);
    } catch {
      return null;
    }
  }, [snowCache, snowOf, entry, detail, tourBand]);
  // Station flags use the route file's nearby stations (nearest first) plus the estimate's, so no tour loses a station
  // warning; the nearest station's thin-snow reading counts whatever its type (snowFlags).
  const nearbyStations = useNearbyStations(snowState.data, detail?.stations);
  const stations = useMemo(
    () => mergeStations(nearbyStations, tourSnow?.stations ?? EMPTY_STATIONS),
    [tourSnow, nearbyStations],
  );
  // "Little snow at the start" (display only, never a verdict input): the snow map's depth grid while a tour is open,
  // the same cached grid as the map layer (one CDN-cached request). Only a station-corrected grid ≤ 12 h old counts.
  const depthMap = useSnowMap(selectedId ? 'depth' : null);
  const depthGrid = depthMap.data;
  // The grid's age is judged by a clock of its own (useDepthClock: set when a grid arrives or another tour opens, and
  // every 10 min while a tour is open, however often the tour changes), and whenever `now` moves on.
  const depthClock = useDepthClock(depthGrid, selectedId);
  const depthUsable = !!depthGrid && usableDepthGrid(depthGrid, Math.max(depthClock, now));
  const cmAt: CmAt | null = useMemo(() => {
    if (!depthGrid || !depthUsable) return null;
    return (lon: number, lat: number) => {
      try {
        const v = gridValueAt(depthGrid, lon, lat);
        return v && !v.missing && v.cm != null ? v.cm : null;
      } catch {
        return null;
      }
    };
  }, [depthGrid, depthUsable]);
  const snowStart: SnowStart | null = useMemo(() => {
    if (!detail || !cmAt) return null;
    try {
      return snowAtStart(detail, cmAt);
    } catch {
      return null;
    }
  }, [detail, cmAt]);
  // Other routes to this summit that start higher with snow (tours only; the group details the map already loads).
  const groupDetailsData = groupDetails.data;
  const higher: HigherStart[] = useMemo(() => {
    if (!snowStart || !entry || !detail || !cmAt || isSection) return EMPTY_HIGHER;
    try {
      return higherStarts(entry, detail, routeGroup, groupDetailsData ?? [], cmAt);
    } catch {
      return EMPTY_HIGHER;
    }
  }, [snowStart, entry, detail, cmAt, isSection, routeGroup, groupDetailsData]);
  // A section's joined tours (detail.joins: st- ids), each opening to its own full verdict.
  const joins: TourIndexEntry[] = useMemo(() => {
    if (!isSection || !detail?.joins?.length) return EMPTY_TOURS;
    const out: TourIndexEntry[] = [];
    for (const id of detail.joins) {
      const e = entryById.get(id);
      if (e && e.x !== 1) out.push(e);
    }
    return out;
  }, [isSection, detail, entryById]);
  // Snow quality today (never part of the verdict). Waits for the weather, which supplies the history since it snowed.
  const weatherData = weatherState.data;
  const weatherPending = weatherState.loading;
  const powder: PowderEstimate | null = useMemo(() => {
    if (!snowCache.report || !tourBand || weatherPending) return null;
    const t = Date.now();
    try {
      return powderEstimate({ snow: tourSnow, recent: recentWeather(weatherData, t, tourSnow), tour: tourBand, now: t });
    } catch {
      return null;
    }
  }, [snowCache, tourBand, weatherPending, weatherData, tourSnow]);
  const guideState = useGuideStatus(!!selectedId);
  const guideAvailable = guideState.data?.available === true;
  // The briefing is written once: wait for the route's own verdict and the day's weather (or its failure).
  const guideReady =
    !!detail && !!track && !verdictLoading && bulletinStatus !== 'loading' && (!!weatherState.data || !!weatherState.error);

  const detailCut = useMemo(
    () => (range ? { range, rating: cutRating, pending: cutPending } : null),
    [range, cutRating, cutPending],
  );
  const mapSelected = useMemo(() => {
    if (!detail || !track) return null;
    if (!range) return { detail, track, upTo: carefulTo };
    // Your route in its own colours, the part above your turnaround in grey (also while it can't be rated yet). The summit
    // marker keeps the full tour's verdict: `risk` stays the full track's.
    const samples =
      cutRating?.track.samples ?? track.samples.map((c, i) => (i >= range[0] && i <= range[1] ? c : 'unknown'));
    return { detail, track: { ...track, samples }, range, upTo: carefulTo };
  }, [detail, track, range, cutRating, carefulTo]);
  const snowStations = layers.overlays.snow ? snowState.data?.stations ?? EMPTY_STATIONS : EMPTY_STATIONS;

  // Refresh live data when the app comes back to the foreground (TTL-gated in data.ts); retry what failed.
  useOnVisible(() => {
    syncTried.current.clear();
    autoSyncs.current = 0;
    setNow(Date.now());
    const nowExpired = !!bulletin && Date.parse(bulletin.validTo) <= Date.now();
    if (nowExpired || behind) {
      // A TTL-gated reload would hand back the same out-of-date copies: go past the caches.
      if (nowExpired && bulletin) expiredRefreshFor.current = bulletin.validTo; // the expiry effect must not fetch again
      retryLive();
    } else {
      reloadBulletin();
      reloadRatings();
    }
    snowState.reload();
    snowMapState.reload();
    depthMap.reload();
    weatherState.reload();
    if (indexState.error) indexState.reload();
    if (linesState.error) linesState.reload();
    if (detailState.error) detailState.reload();
    if (guideState.error) guideState.reload();
    setDays(dayOptions());
  });

  // ─────────── actions ───────────
  const openTour = useCallback(
    (id: string) => {
      setSelectedId((prev) => {
        if (!prev) listSnapRef.current = snap;
        return id;
      });
      setSnap((s) => (s === 'full' ? 'full' : 'half'));
      setSearchOpen(false);
      if (!hintDismissed) setHintDismissed(true);
    },
    [snap, hintDismissed, setHintDismissed],
  );

  const closeTour = useCallback(() => {
    setSelectedId(null);
    setGuideOpen(false);
    setSnap(listSnapRef.current === 'full' ? 'half' : listSnapRef.current);
  }, []);

  const onSelectTour = useCallback((id: string) => openTour(id), [openTour]);

  // A tap on overlapping route lines: list them, tours first (then in the order the map found them).
  const [picker, setPicker] = useState<PickerRoute[] | null>(null);
  const onPickRoutes = useCallback(
    (ids: string[]) => {
      const routes: PickerRoute[] = [];
      for (const id of ids) {
        const e = entryById.get(id);
        if (e) routes.push({ entry: e, cls: e.x === 1 ? 'unknown' : ratings[id] ?? 'unknown', upTo: upTo[id] });
      }
      routes.sort((a, b) => (a.entry.x === 1 ? 1 : 0) - (b.entry.x === 1 ? 1 : 0));
      if (routes.length === 1) openTour(routes[0].entry.id);
      else if (routes.length > 1) setPicker(routes.slice(0, 12));
    },
    [entryById, ratings, upTo, openTour],
  );
  const closePicker = useCallback(() => setPicker(null), []);
  const pickRoute = useCallback(
    (id: string) => {
      setPicker(null);
      openTour(id);
    },
    [openTour],
  );

  const onMapClick = useCallback(() => {
    if (searchOpen) setSearchOpen(false);
    else if (selectedId) closeTour();
    else setSnap((s) => (s === 'full' ? 'half' : s));
  }, [searchOpen, selectedId, closeTour]);

  const onViewportChange = useCallback((b: [number, number, number, number], zoom: number) => {
    setViewport((prev) =>
      prev && prev.zoom === zoom && prev.bbox.every((v, i) => Math.abs(v - b[i]) < 1e-7) ? prev : { bbox: b, zoom },
    );
  }, []);

  const onPickPlace = useCallback((p: PlaceResult) => {
    setSearchOpen(false);
    // zoom 11: a town and the tours around it, not only the few right at its centre
    setFocus({ lat: p.lat, lon: p.lon, zoom: 11, key: ++focusKey.current });
  }, []);

  // A section from search: the map only eases to index tours by itself, so centre on the section's top until its
  // track is in (then the map frames the route). Not when the track is already loaded: the route fit wins then.
  const onPickSection = useCallback(
    (id: string, lat: number, lon: number) => {
      openTour(id);
      if (!peekCached(dataKeys.tour(id))) setFocus({ lat, lon, zoom: 13, key: ++focusKey.current });
    },
    [openTour],
  );

  const locate = useCallback(() => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      notify('Location isn’t available on this device');
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setLocating(false);
        const p = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        setUserLocation(p);
        setFocus({ ...p, zoom: 11.5, key: ++focusKey.current });
      },
      (err) => {
        setLocating(false);
        notify(err.code === 1 ? 'Location permission is off' : 'Couldn’t find your location');
      },
      { enableHighAccuracy: true, timeout: 12_000, maximumAge: 60_000 },
    );
  }, [notify]);

  // A favourite keeps your turnaround: stored once you stop moving it (and right away when you leave the tour).
  const pendingCut = useRef<{ id: string; cut: RouteCut | null } | null>(null);
  const pendingTimer = useRef<number | undefined>(undefined);
  const flushCut = useCallback(() => {
    window.clearTimeout(pendingTimer.current);
    const p = pendingCut.current;
    pendingCut.current = null;
    if (p) setFavoriteCut(p.id, p.cut);
  }, [setFavoriteCut]);
  useEffect(() => flushCut, [selectedId, flushCut]);

  const toggleSave = useCallback(() => {
    if (!selectedId) return;
    // The stored metres, not the track-derived range: works while the track is still loading (or failed).
    const current: RouteCut | null = cutB !== undefined ? { b: cutB } : null;
    const now = toggleFavorite(selectedId, current);
    // Removing a favourite keeps the route you are looking at (and adding it back saves it again).
    if (!now) setCuts((prev) => ({ ...prev, [selectedId]: current }));
    pendingCut.current = null;
    notify(now ? 'Added to favorites' : 'Removed from favorites');
  }, [selectedId, toggleFavorite, cutB, notify]);

  /** New turnaround from the editor (sample index, null = the full tour). */
  const onCutChange = useCallback(
    (turn: number | null) => {
      if (!selectedId || !detail) return;
      const next = turn == null ? null : cutFromTurn(detail, turn);
      setCuts((prev) => ({ ...prev, [selectedId]: next }));
      pendingCut.current = { id: selectedId, cut: next };
      window.clearTimeout(pendingTimer.current);
      pendingTimer.current = window.setTimeout(flushCut, 400);
    },
    [selectedId, detail, flushCut],
  );

  const share = useCallback(async () => {
    if (!selectedId || !info) return;
    const url = `${window.location.origin}${window.location.pathname}?tour=${encodeURIComponent(selectedId)}`;
    const verdict = selectedRisk && selectedRisk.cls !== 'unknown' && !verdictLoading ? verdictText(carefulTo != null ? 'orange' : selectedRisk.cls, carefulTo) : '';
    const which =
      bulletinStale && bulletin ? `the bulletin from ${fmtRelativeDayTime(bulletin.publicationTime)}` : 'today’s bulletin';
    // A section's name is the nearest SAC summit, not its top: no height after it.
    const text = `${isSection ? info.name : `${info.name} (${info.summitEl} m)`}${verdict ? `: ${verdict} with ${which}` : ''}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: `${info.name} — Shredtopia`, text, url });
        return;
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      notify('Link copied');
    } catch {
      notify('Couldn’t copy the link');
    }
  }, [selectedId, info, isSection, selectedRisk, carefulTo, verdictLoading, bulletinStale, bulletin, notify]);

  /** The selected route as a GPX file: your own version of it if you set one. */
  const gpxFile = useCallback((): File | null => {
    if (!detail) return null;
    try {
      const gpx = tourToGpx(travelledDetail(detail, range), { turnaround: !!range });
      const name = range ? gpxFileName(detail, turnaroundText(detail.el[range[1]])) : gpxFileName(detail);
      return new File([gpx], name, { type: GPX_MIME });
    } catch {
      return null;
    }
  }, [detail, range]);

  const openWatch = useCallback(() => {
    const file = gpxFile();
    if (file) setWatchFile(file);
    else notify('Couldn’t create the GPX file');
  }, [gpxFile, notify]);

  const downloadGpx = useCallback(() => {
    if (!detail) return;
    const file = gpxFile();
    if (!file) return notify('Couldn’t create the GPX file');
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    notify('GPX downloaded');
  }, [detail, gpxFile, notify]);

  const dayUncoveredNote = !bulletin
    ? 'No avalanche bulletin loaded.'
    : dayNote ??
      (expired
        ? `The latest bulletin expired ${fmtRelativeDayTime(bulletin.validTo)}.`
        : bulletinBehind
          ? `A newer bulletin is out but didn’t load; this is the one from ${fmtRelativeDayTime(bulletin.publicationTime)}.`
          : undefined);

  const buildGuideRequest = useCallback(
    (question?: string): GuideRequest | null => {
      if (!info || !tourBand) return null;
      const base: TourRisk = selectedRisk ?? {
        cls: 'unknown',
        score: 0,
        level: 0,
        redM: 0,
        orangeM: 0,
        problems: [],
        reasons: [],
      };
      // GuideChat waits while the verdict is a bare placeholder. Once nothing is loading any more (no bulletin,
      // route not rateable), say why there is no verdict so the briefing can start.
      const risk: TourRisk =
        guideReady && base.cls === 'unknown' && !base.reasons.length
          ? {
              ...base,
              reasons: [
                {
                  severity: 'unknown',
                  text: !bulletin
                    ? 'The avalanche bulletin didn’t load.'
                    : base.partial
                      ? 'Only this section of the ski-route network is rated, not the way to and from it.'
                      : 'This route couldn’t be rated right now.',
                },
              ],
            }
          : base;
      let sFlags: GuideRequest['flags'] = [];
      try {
        sFlags = snowFlags(stations);
      } catch {
        sFlags = [];
      }
      return {
        question: question?.slice(0, 500),
        tour: {
          id: info.id,
          name: info.name,
          route: info.route,
          difficulty: info.difficulty,
          summitEl: info.summitEl,
          gain: info.gain,
          km: info.km,
          lo: tourBand.lo,
          hi: tourBand.hi,
          regionName: regionName || undefined,
        },
        risk,
        day: weatherDay ?? undefined,
        flags: [...wxFlags, ...(sFlags ?? [])],
        bulletin: bulletin
          ? { validFrom: bulletin.validFrom, validTo: bulletin.validTo, region: regionBulletin ?? undefined }
          : undefined,
        snow: stations.length ? stations : undefined,
        forecastDay: { date: day.date, coveredByBulletin: dayCovered, note: dayCovered ? undefined : dayUncoveredNote },
      };
    },
    [
      info,
      tourBand,
      selectedRisk,
      guideReady,
      stations,
      regionName,
      weatherDay,
      wxFlags,
      bulletin,
      regionBulletin,
      day,
      dayCovered,
      dayUncoveredNote,
    ],
  );

  // Escape closes the open tour (modals and search handle their own Escape first).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (layersOpen || aboutOpen || guideOpen || searchOpen || snowSheetOpen) return;
      if (selectedId) closeTour();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [layersOpen, aboutOpen, guideOpen, searchOpen, snowSheetOpen, selectedId, closeTour]);

  const onSheetHeight = useCallback((px: number) => {
    // Never ask the map to keep more than ~55 % clear: at "full" the map is mostly covered anyway.
    setSheetPx(Math.min(px, Math.round(window.innerHeight * 0.55)));
  }, []);

  // ─────────── render ───────────
  const panel = selectedId ? (
    <TourDetailPanel
      info={info}
      entry={entry}
      detailState={detailState}
      track={track}
      risk={selectedRisk}
      regionName={regionName}
      region={regionBulletin}
      bulletin={bulletin}
      bulletinState={bulletinStatus}
      bulletinStale={bulletinStale}
      verdictLoading={verdictLoading}
      // the day note alone: the verdict card says it ("No verdict yet"), not twice
      liveNote={dayNote && liveNote?.text === dayNote ? null : liveNote}
      onRetryLive={retryLive}
      dayOption={day}
      weatherState={weatherState}
      weatherDay={weatherDay}
      weatherFlags={wxFlags}
      snowState={snowState}
      tourSnow={tourSnow}
      snowStations={stations}
      powder={powder}
      saved={savedIds.has(selectedId)}
      onToggleSave={toggleSave}
      onShare={share}
      onGpx={downloadGpx}
      onWatch={garmin ? openWatch : undefined}
      guideAvailable={guideAvailable}
      guideReady={guideReady}
      onAskGuide={() => setGuideOpen(true)}
      onClose={closeTour}
      notFound={notFound}
      indexState={indexStatus}
      onRetryIndex={indexState.reload}
      routes={routeGroup}
      ratings={ratings}
      upTo={upTo}
      carefulTo={carefulTo}
      onSelectRoute={onSelectTour}
      cut={detailCut}
      onCutChange={onCutChange}
      suggestion={suggestion}
      dayCovered={dayCovered}
      noBulletinDay={dayAhead ? noBulletinDayLabel(day) : null}
      joins={joins}
      snowStart={snowStart}
      higher={higher}
    />
  ) : (
    <TourListPanel
      situation={situation}
      bulletinState={bulletinStatus}
      verdictState={verdictState}
      onRetryLive={retryLive}
      liveNote={liveNote}
      items={listItems}
      totalInView={inView.length}
      snowStatus={snowStatus}
      newSnowStale={hasDailySnow && !snowCache.dailyCurrent}
      rowSnow={rowSnow}
      onRetrySnow={snowState.reload}
      onOpenSnow={() => setSnowSheetOpen(true)}
      filters={filters}
      onFilters={setFilters}
      savedIds={savedIds}
      regionNames={regionNames}
      indexState={indexStatus}
      onRetryIndex={indexState.reload}
      onSelect={(t) => openTour(t.id)}
      dayAhead={dayAhead}
    />
  );

  const desktop = mounted && isDesktop;
  const chromeHidden = !desktop && snap === 'full';
  // Landscape phones get the sidebar too: keep content out of the notch / home-indicator areas.
  const bottomPadding = desktop ? safeBottom : sheetPx;
  const sidebarWidth = `calc(${SIDEBAR_W}px + env(safe-area-inset-left, 0px))`;
  const showHint = mounted && hintHydrated && !hintDismissed && !selectedId && !searchOpen && (desktop || snap === 'peek');

  // "Show all on map" for a section group: route lines on, the map framed on the group's tops.
  const onShowSections = (members: SectionMember[]) => {
    setSearchOpen(false);
    if (!layers.overlays.skiRoutes) setLayers({ ...layers, overlays: { ...layers.overlays, skiRoutes: true } });
    setLinesWanted(true);
    const w = window.innerWidth - (desktop ? SIDEBAR_W : 0);
    const h = window.innerHeight - bottomPadding - 90; // 90: search row at the top
    const v = sectionsView(members, w, h);
    if (v) setFocus({ ...v, key: ++focusKey.current });
  };

  const searchRow = (
    <div className="flex min-w-0 items-start gap-2">
      <SearchPanel
        open={searchOpen}
        onOpen={() => {
          setSearchOpen(true);
          setSearchUsed(true);
          if (sectionSearchState.error) sectionSearchState.reload();
        }}
        onClose={() => setSearchOpen(false)}
        index={searchIndex}
        indexLoading={indexStatus === 'loading'}
        sectionIndex={sectionIndex}
        ratings={ratings}
        upTo={upTo}
        regionNames={regionNames}
        onPickTour={(t) => openTour(t.id)}
        onPickSection={onPickSection}
        onShowSections={onShowSections}
        onPickPlace={onPickPlace}
      />
      {!searchOpen ? <DayPicker days={days} value={dayOffset} onChange={setDayOffset} /> : null}
    </div>
  );

  return (
    <main className="fixed inset-0 overflow-hidden bg-slate-100">
      {/* Map */}
      <div className="absolute inset-y-0 right-0" style={{ left: desktop ? sidebarWidth : 0 }}>
        <MapErrorBoundary>
          <TourMap
            tours={mapTours}
            ratings={ratings}
            upTo={upTo}
            selectedId={selectedId}
            selected={mapSelected}
            alternatives={alternatives}
            lines={lines}
            onPickRoutes={onPickRoutes}
            overlays={layers.overlays}
            terrain3d={layers.terrain3d}
            regionLevels={levels}
            snowStations={snowStations}
            snowDailyDates={snowState.data?.dailyDates ?? null}
            snowLayer={layers.snowLayer}
            onSnowLayer={setSnowLayer}
            snowMap={snowMapState.data}
            snowMapStatus={snowMapStatus(snowMapState)}
            onRetrySnowMap={snowMapState.reload}
            userLocation={userLocation}
            focus={focus}
            bottomPadding={bottomPadding}
            onSelectTour={onSelectTour}
            onMapClick={onMapClick}
            mapTapDismisses={searchOpen || !!selectedId || (!desktop && snap === 'full')}
            onViewportChange={onViewportChange}
          />
        </MapErrorBoundary>
      </div>

      {/* Search dim layer (phones) */}
      {searchOpen && !desktop ? (
        <div className="fixed inset-0 z-[35] animate-fade-in bg-slate-900/10" onClick={() => setSearchOpen(false)} aria-hidden />
      ) : null}

      {/* Floating top bar (phones) */}
      {!desktop ? (
        <div
          className={cx(
            'fixed inset-x-0 top-0 z-40 transition-opacity duration-200',
            chromeHidden ? 'pointer-events-none opacity-0' : 'opacity-100',
          )}
          style={{
            paddingTop: 'calc(env(safe-area-inset-top, 0px) + 10px)',
            paddingLeft: 'calc(env(safe-area-inset-left, 0px) + 12px)',
            paddingRight: 'calc(env(safe-area-inset-right, 0px) + 12px)',
          }}
          aria-hidden={chromeHidden || undefined}
        >
          {searchRow}
        </div>
      ) : null}

      {/* Map controls */}
      <div
        className={cx(
          'fixed z-30 flex flex-col gap-2 transition-opacity duration-200',
          chromeHidden || (searchOpen && !desktop) ? 'pointer-events-none opacity-0' : 'opacity-100',
        )}
        style={{
          top: desktop ? 'calc(env(safe-area-inset-top, 0px) + 12px)' : 'calc(env(safe-area-inset-top, 0px) + 70px)',
          right: 'calc(env(safe-area-inset-right, 0px) + 12px)',
        }}
      >
        <div className="glass flex flex-col items-center rounded-full p-0.5">
          <IconButton label="Map layers" onClick={() => setLayersOpen(true)}>
            <Layers size={20} strokeWidth={2.1} />
          </IconButton>
          <IconButton
            label={layers.terrain3d ? 'Switch to flat map' : 'Show 3D terrain'}
            active={layers.terrain3d}
            aria-pressed={layers.terrain3d}
            onClick={() => setLayers({ ...layers, terrain3d: !layers.terrain3d })}
          >
            <span className="text-[14px] font-bold tracking-[-0.02em]">3D</span>
          </IconButton>
          <IconButton label="Show my location" onClick={locate} disabled={locating}>
            {locating ? <Spinner size={20} className="text-slate-600" /> : <LocateFixed size={20} strokeWidth={2.1} />}
          </IconButton>
        </div>
        <div className="glass flex flex-col items-center rounded-full p-0.5">
          <IconButton label="About, method and data sources" onClick={() => setAboutOpen(true)}>
            <Info size={20} strokeWidth={2.1} />
          </IconButton>
        </div>
      </div>

      {/* Panel: bottom sheet on phones, sidebar on wide screens */}
      {mounted && !isDesktop ? (
        <BottomSheet
          snap={snap}
          onSnapChange={setSnap}
          onVisibleHeight={onSheetHeight}
          contentKey={selectedId ?? 'list'}
          label={selectedId ? 'Tour details' : 'Tours in view'}
        >
          {panel}
        </BottomSheet>
      ) : null}
      {desktop ? (
        <aside
          className="fixed inset-y-0 left-0 z-30 flex flex-col border-r border-slate-900/[0.06] bg-white/95 backdrop-blur-xl"
          style={{
            width: sidebarWidth,
            paddingLeft: 'env(safe-area-inset-left, 0px)',
            paddingTop: 'env(safe-area-inset-top, 0px)',
          }}
          aria-label={selectedId ? 'Tour details' : 'Tours in view'}
        >
          <div className="relative z-10 shrink-0 px-3 pb-2 pt-3">{searchRow}</div>
          <div
            key={selectedId ?? 'list'}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-2"
            style={{ paddingBottom: 'env(safe-area-inset-bottom, 0px)' }}
          >
            {panel}
          </div>
        </aside>
      ) : null}

      {showHint ? (
        <FirstRunHint
          onDismiss={() => setHintDismissed(true)}
          bottom={desktop ? 'calc(env(safe-area-inset-bottom, 0px) + 20px)' : sheetPx + 12}
        />
      ) : null}

      <LayersSheet
        open={layersOpen}
        onClose={() => setLayersOpen(false)}
        overlays={layers.overlays}
        onOverlays={(overlays) => setLayers({ ...layers, overlays })}
        snowLayer={layers.snowLayer}
        onSnowLayer={setSnowLayer}
      />
      <SnowFilterSheet
        open={snowSheetOpen}
        onClose={() => setSnowSheetOpen(false)}
        value={{ depth: filters.snow, fresh: filters.fresh }}
        onChange={(v) => setFilters((f) => ({ ...f, snow: v.depth, fresh: v.fresh }))}
        status={snowStatus}
        newSnowStale={hasDailySnow && !snowCache.dailyCurrent}
        onRetry={snowState.reload}
      />
      <RoutePicker routes={picker} onPick={pickRoute} onClose={closePicker} />
      <AboutSheet open={aboutOpen} onClose={() => setAboutOpen(false)} garmin={garminStatus} />
      <WatchSheet file={garmin ? watchFile : null} onClose={() => setWatchFile(null)} onDownload={downloadGpx} />
      {info && guideAvailable ? (
        <GuideChat
          open={guideOpen}
          onClose={() => setGuideOpen(false)}
          tourId={info.id}
          tourName={info.name}
          buildRequest={buildGuideRequest}
        />
      ) : null}

      <Toast toast={toast} />
    </main>
  );
}
