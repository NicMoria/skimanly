'use client';

import dynamic from 'next/dynamic';
import { Info, Layers, LocateFixed } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { snowFlags } from '@/lib/conditions';
import {
  liveMismatch,
  refreshBulletin,
  refreshRatings,
  useBulletin,
  useGuideStatus,
  useOnVisible,
  useRatings,
  useSnow,
  useTourDetail,
  useTourDetails,
  useTourIndex,
  useWeather,
  type PlaceResult,
} from '@/lib/data';
import { dayOptions, difficultyBucket, fmtRelativeDayTime, gainBucket, zurichDate } from '@/lib/format';
import { tourToGpx, gpxFileName, GPX_MIME } from '@/lib/gpx';
import { rateTrack, regionDangerLevel, regionLevels } from '@/lib/risk';
import { estimateSnowDepth, sameSummitRoutes } from '@/lib/routes';
import { buildTourSearch } from '@/lib/search';
import { STORAGE_KEYS, usePersistentState } from '@/lib/storage';
import type {
  BaseStyle,
  DangerLevel,
  DangerSubdivision,
  GuideRequest,
  LatLon,
  MapAltRoute,
  MapOverlays,
  RegionBulletin,
  RiskClass,
  SnowStation,
  TourDetail,
  TourIndexEntry,
  TourMapProps,
  TourRisk,
  TrackRisk,
} from '@/lib/types';
import AboutSheet from './AboutSheet';
import { BottomSheet, type Snap } from './BottomSheet';
import { useDayWeather, useNearbyStations } from './ConditionsSections';
import DayPicker from './DayPicker';
import GuideChat from './GuideChat';
import { useMediaQuery, useMounted, useSafeAreaBottom } from './hooks';
import LayersSheet from './LayersSheet';
import { FirstRunHint, MapErrorBoundary, MapPlaceholder, Toast, type ToastMsg } from './Overlays';
import SearchPanel from './SearchPanel';
import TourDetailPanel, { headerInfo } from './TourDetailPanel';
import TourListPanel, {
  EMPTY_FILTERS,
  type ListItem,
  type Situation,
  type TourFilters,
  type VerdictState,
} from './TourListPanel';
import { IconButton, Spinner, cx, riskLabel, type LiveNote } from './ui';

const TourMap = dynamic(() => import('@/components/map/TourMap'), {
  ssr: false,
  loading: () => <MapPlaceholder />,
});

// ─────────────────────────── constants ───────────────────────────

interface LayerPrefs {
  base: BaseStyle;
  overlays: MapOverlays;
  terrain3d: boolean;
}

const DEFAULT_LAYERS: LayerPrefs = {
  base: 'winter',
  overlays: { danger: true, slope: false, skiRoutes: false, wildlife: false, snow: false },
  terrain3d: false,
};

function validateLayers(v: unknown): LayerPrefs {
  const o = (v ?? {}) as Partial<LayerPrefs>;
  // An old saved "Summer" (topo) choice falls back to the winter map.
  const base: BaseStyle = o.base === 'aerial' || o.base === 'winter' ? o.base : 'winter';
  const ov = (o.overlays ?? {}) as Partial<MapOverlays>;
  const b = (x: unknown, d: boolean) => (typeof x === 'boolean' ? x : d);
  return {
    base,
    overlays: {
      danger: b(ov.danger, true),
      slope: b(ov.slope, false),
      skiRoutes: b(ov.skiRoutes, false),
      wildlife: b(ov.wildlife, false),
      snow: b(ov.snow, false),
    },
    terrain3d: b(o.terrain3d, false),
  };
}

const CH_BBOX: [number, number, number, number] = [5.9, 45.8, 10.5, 47.85];
const EMPTY_TOURS: TourIndexEntry[] = [];
const EMPTY_STATIONS: SnowStation[] = [];
const EMPTY_RATINGS: Record<string, RiskClass> = {};
const EMPTY_ALTS: MapAltRoute[] = [];
const SUB_RANK: Record<string, number> = { minus: 0, neutral: 1, plus: 2 };
const LIST_ORDER: Record<RiskClass, number> = { green: 0, orange: 1, red: 2, unknown: 3 };
const DAY_NOTE = 'Bulletin for this day not published yet — showing latest.';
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
  const [savedList, setSavedList] = usePersistentState<string[]>(STORAGE_KEYS.saved, [], (v) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [],
  );
  const savedIds = useMemo(() => new Set(savedList), [savedList]);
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
  const [guideOpen, setGuideOpen] = useState(false);
  const [filters, setFilters] = useState<TourFilters>(EMPTY_FILTERS);
  // Snow stations: for the open tour, the snow overlay and the snow-depth filter.
  const snowState = useSnow(!!selectedId || layers.overlays.snow || filters.snow > 0);
  const [toast, setToast] = useState<ToastMsg | null>(null);
  const focusKey = useRef(0);
  const listSnapRef = useRef<Snap>('peek');

  const notify = useCallback((text: string) => setToast({ text, key: Date.now() }), []);
  const day = days[dayOffset] ?? days[0];

  // ─────────── deep link + URL sync ───────────
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('tour');
    if (id) {
      setSelectedId(id);
      setSnap('half');
    }
    setDays(dayOptions());
  }, []);

  useEffect(() => {
    if (!mounted) return;
    const url = new URL(window.location.href);
    if (selectedId) url.searchParams.set('tour', selectedId);
    else url.searchParams.delete('tour');
    const next = `${url.pathname}${url.search}${url.hash}`;
    const cur = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== cur) window.history.replaceState(window.history.state, '', next);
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
  const ratings: Record<string, RiskClass> = ratingsOk ? ratingsData.ratings : EMPTY_RATINGS;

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

  const entryById = useMemo(() => new Map((index?.tours ?? []).map((t) => [t.id, t])), [index]);

  const searchIndex = useMemo(
    () => (searchUsed && index ? buildTourSearch(index.tours, regionNames) : null),
    [searchUsed, index, regionNames],
  );

  // ─────────── viewport list ───────────
  const bbox = viewport?.bbox ?? CH_BBOX;
  const inView = useMemo(() => {
    if (!index) return EMPTY_TOURS;
    const [w, s, e, n] = bbox;
    return index.tours.filter((t) => t.lon >= w && t.lon <= e && t.lat >= s && t.lat <= n);
  }, [index, bbox]);

  // Estimated snow depth per tour (nearest SLF stations), only while the snow filter is on.
  const snowReport = snowState.data;
  const snowDepth: Record<string, number | null> | null = useMemo(() => {
    if (!filters.snow || !index || !snowReport) return null;
    const out: Record<string, number | null> = {};
    const now = Date.now();
    for (const t of index.tours) out[t.id] = estimateSnowDepth(t, snowReport.stations, now)?.hs ?? null;
    return out;
  }, [filters.snow, index, snowReport]);

  const anyFilter =
    filters.favourable || filters.saved || filters.difficulty.length > 0 || filters.gain.length > 0 || filters.snow > 0;
  const passes = useCallback(
    (t: TourIndexEntry) => {
      if (filters.favourable && ratings[t.id] !== 'green') return false;
      if (filters.saved && !savedIds.has(t.id)) return false;
      if (filters.difficulty.length) {
        const b = difficultyBucket(t.d);
        if (!b || !filters.difficulty.includes(b)) return false;
      }
      if (filters.gain.length && !filters.gain.includes(gainBucket(t.g))) return false;
      // Until the snow data is in (or if it fails) the snow filter is not applied; the list says so.
      if (filters.snow && snowDepth) {
        const hs = snowDepth[t.id];
        if (hs == null || hs < filters.snow) return false;
      }
      return true;
    },
    [filters, ratings, savedIds, snowDepth],
  );

  const listItems: ListItem[] = useMemo(() => {
    const cx0 = (bbox[0] + bbox[2]) / 2;
    const cy0 = (bbox[1] + bbox[3]) / 2;
    const k = Math.cos((cy0 * Math.PI) / 180);
    const arr: { entry: TourIndexEntry; cls: RiskClass; snow: number | null; rank: number; dist: number }[] = [];
    for (const t of inView) {
      if (anyFilter && !passes(t)) continue;
      const cls = ratings[t.id] ?? 'unknown';
      const dx = (t.lon - cx0) * k;
      const dy = t.lat - cy0;
      arr.push({ entry: t, cls, snow: snowDepth?.[t.id] ?? null, rank: LIST_ORDER[cls], dist: dx * dx + dy * dy });
    }
    arr.sort((a, b) => a.rank - b.rank || a.dist - b.dist);
    return arr;
  }, [inView, bbox, ratings, anyFilter, passes, snowDepth]);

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

  const dayNote = useMemo(() => {
    if (!bulletin?.validTo || !day) return null;
    const t = new Date(bulletin.validTo);
    if (Number.isNaN(t.getTime())) return null;
    return day.date > zurichDate(t) ? DAY_NOTE : null;
  }, [bulletin, day]);

  // A newer bulletin exists (the ratings come from it) but it didn't load.
  const bulletinBehind = behind === 'bulletin' && !catchingUp;
  const bulletinStale = !!bulletin && (expired || !!bulletinState.error || bulletinBehind);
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
  const notFound = !!selectedId && !!index && !entry && !!detailState.error;

  // Other routes to the same summit: switchable in the sheet and as tappable lines on the map.
  const routeGroup = useMemo(
    () => (entry && index ? sameSummitRoutes(index.tours, entry) : EMPTY_TOURS),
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

  const track: TrackRisk | null = useMemo(() => {
    if (!detail) return null;
    if (!index || !bulletin) return unknownTrack(detail);
    try {
      return rateTrack(detail, index.regions, bulletin);
    } catch (e) {
      console.error('[skitour] track rating failed', e);
      return unknownTrack(detail);
    }
  }, [detail, index, bulletin]);

  const trackRisk: TourRisk | null =
    (bulletin && index && track && detail ? track.risk : null) ??
    (bulletinStatus === 'error' && track ? track.risk : null);

  const info = headerInfo(entry, detail);
  const infoName = info?.name;
  useEffect(() => {
    document.title = infoName ? `${infoName} — Skimanly` : 'Skimanly — Swiss ski tours & avalanche risk';
  }, [infoName]);
  const rg = entry?.rg || (detail && index ? summitRegion(detail, index.regions) : '');
  const regionName = rg ? regionNames[rg] ?? '' : '';
  const regionBulletin: RegionBulletin | null = useMemo(() => {
    if (!bulletin || !rg) return null;
    const key = bulletin.regionToBulletin[rg];
    return (key && bulletin.bulletins[key]) || null;
  }, [bulletin, rg]);

  // Until the route file is in (or if it fails), show the tour's verdict from the list, which the map shows too.
  const listCls = selectedId ? ratings[selectedId] : undefined;
  const fallbackRisk: TourRisk | null = useMemo(() => {
    if (!bulletin || !listCls || listCls === 'unknown') return null;
    const lvl = rg ? regionDangerLevel(bulletin, rg) : null;
    return { cls: listCls, score: 0, level: lvl?.level ?? 0, sub: lvl?.sub, redM: 0, orangeM: 0, problems: [], reasons: [] };
  }, [bulletin, listCls, rg]);
  const selectedRisk: TourRisk | null = trackRisk ?? fallbackRisk;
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

  const stations = useNearbyStations(snowState.data, detail?.stations);
  const guideState = useGuideStatus(!!selectedId);
  const guideAvailable = guideState.data?.available === true;
  // The briefing is written once: wait for the route's own verdict and the day's weather (or its failure).
  const guideReady =
    !!detail && !!track && !verdictLoading && bulletinStatus !== 'loading' && (!!weatherState.data || !!weatherState.error);

  const mapSelected = useMemo(() => (detail && track ? { detail, track } : null), [detail, track]);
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
    weatherState.reload();
    if (indexState.error) indexState.reload();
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
    setFocus({ lat: p.lat, lon: p.lon, zoom: 12.5, key: ++focusKey.current });
  }, []);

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

  const toggleSave = useCallback(() => {
    if (!selectedId) return;
    const was = savedIds.has(selectedId);
    setSavedList((prev) => (prev.includes(selectedId) ? prev.filter((x) => x !== selectedId) : [...prev, selectedId]));
    notify(was ? 'Removed from saved' : 'Saved');
  }, [selectedId, savedIds, setSavedList, notify]);

  const share = useCallback(async () => {
    if (!selectedId || !info) return;
    const url = `${window.location.origin}${window.location.pathname}?tour=${encodeURIComponent(selectedId)}`;
    const verdict = selectedRisk && selectedRisk.cls !== 'unknown' && !verdictLoading ? riskLabel(selectedRisk.cls) : '';
    const which =
      bulletinStale && bulletin ? `the bulletin from ${fmtRelativeDayTime(bulletin.publicationTime)}` : 'today’s bulletin';
    const text = `${info.name} (${info.summitEl} m)${verdict ? `: ${verdict} with ${which}` : ''}`;
    if (navigator.share) {
      try {
        await navigator.share({ title: `${info.name} — Skimanly`, text, url });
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
  }, [selectedId, info, selectedRisk, verdictLoading, bulletinStale, bulletin, notify]);

  const downloadGpx = useCallback(() => {
    if (!detail) return;
    try {
      const blob = new Blob([tourToGpx(detail)], { type: GPX_MIME });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = gpxFileName(detail);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      notify('GPX downloaded');
    } catch {
      notify('Couldn’t create the GPX file');
    }
  }, [detail, notify]);

  // Whether the latest bulletin speaks for the selected day (the guide must not give a "go" from an older one).
  // A newer bulletin that didn't load means this one no longer does either.
  const dayCovered = !!bulletin && !dayNote && !expired && !bulletinBehind;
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
                  text: bulletin ? 'This route couldn’t be rated right now.' : 'The avalanche bulletin didn’t load.',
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
      if (layersOpen || aboutOpen || guideOpen || searchOpen) return;
      if (selectedId) closeTour();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [layersOpen, aboutOpen, guideOpen, searchOpen, selectedId, closeTour]);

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
      liveNote={liveNote}
      onRetryLive={retryLive}
      dayOption={day}
      weatherState={weatherState}
      weatherDay={weatherDay}
      weatherFlags={wxFlags}
      snowState={snowState}
      stations={stations}
      saved={savedIds.has(selectedId)}
      onToggleSave={toggleSave}
      onShare={share}
      onGpx={downloadGpx}
      guideAvailable={guideAvailable}
      guideReady={guideReady}
      onAskGuide={() => setGuideOpen(true)}
      onClose={closeTour}
      notFound={notFound}
      indexState={indexStatus}
      onRetryIndex={indexState.reload}
      routes={routeGroup}
      ratings={ratings}
      onSelectRoute={onSelectTour}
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
      snowStatus={!filters.snow ? 'idle' : snowState.data ? 'ok' : snowState.error ? 'error' : 'loading'}
      onRetrySnow={snowState.reload}
      filters={filters}
      onFilters={setFilters}
      savedIds={savedIds}
      regionNames={regionNames}
      indexState={indexStatus}
      onRetryIndex={indexState.reload}
      onSelect={(t) => openTour(t.id)}
      onAbout={() => setAboutOpen(true)}
    />
  );

  const desktop = mounted && isDesktop;
  const chromeHidden = !desktop && snap === 'full';
  // Landscape phones get the sidebar too: keep content out of the notch / home-indicator areas.
  const bottomPadding = desktop ? safeBottom : sheetPx;
  const sidebarWidth = `calc(${SIDEBAR_W}px + env(safe-area-inset-left, 0px))`;
  const showHint = mounted && hintHydrated && !hintDismissed && !selectedId && !searchOpen && (desktop || snap === 'peek');

  const searchRow = (
    <div className="flex min-w-0 items-start gap-2">
      <SearchPanel
        open={searchOpen}
        onOpen={() => {
          setSearchOpen(true);
          setSearchUsed(true);
        }}
        onClose={() => setSearchOpen(false)}
        index={searchIndex}
        indexLoading={indexStatus === 'loading'}
        ratings={ratings}
        regionNames={regionNames}
        onPickTour={(t) => openTour(t.id)}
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
            selectedId={selectedId}
            selected={mapSelected}
            alternatives={alternatives}
            baseStyle={layers.base}
            overlays={layers.overlays}
            terrain3d={layers.terrain3d}
            regionLevels={levels}
            snowStations={snowStations}
            userLocation={userLocation}
            focus={focus}
            bottomPadding={bottomPadding}
            onSelectTour={onSelectTour}
            onMapClick={onMapClick}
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
        base={layers.base}
        onBase={(base) => setLayers({ ...layers, base })}
        overlays={layers.overlays}
        onOverlays={(overlays) => setLayers({ ...layers, overlays })}
      />
      <AboutSheet open={aboutOpen} onClose={() => setAboutOpen(false)} />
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
