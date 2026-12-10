'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  BulletinSummary,
  GuideRequest,
  GuideStatus,
  SectionSearchFile,
  SnowReport,
  TourDetail,
  TourIndexFile,
  TourLinesFile,
  TourRatings,
  WeatherForecast,
} from './types';

/**
 * Client data loading: module-level promise caches + tiny hooks.
 * Static data (tour index, tour details) is cached for the session; live data has a TTL so a phone
 * left open in a pocket refreshes when the app becomes visible again.
 */

const MIN = 60_000;
export const TTL = {
  bulletin: 15 * MIN,
  ratings: 15 * MIN,
  snow: 30 * MIN,
  weather: 30 * MIN,
} as const;
/** The guide's availability rarely changes; re-check now and then (e.g. after the key was configured). */
const GUIDE_TTL = 30 * MIN;

// ─────────────────────────── fetch + cache ───────────────────────────

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function fetchJson<T>(url: string, timeoutMs = 20_000, init?: RequestInit): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    if (!res.ok) throw new HttpError(res.status, `${url} → HTTP ${res.status}`);
    return (await res.json()) as T;
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw new Error(`${url} timed out`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

interface CacheEntry {
  promise: Promise<unknown>;
  at: number;
}

const cache = new Map<string, CacheEntry>();
/** Last successfully resolved value per key (also kept after TTL expiry, so stale data can be shown while refreshing). */
const resolved = new Map<string, { value: unknown; at: number }>();

function cached<T>(key: string, loader: () => Promise<T>, ttlMs?: number): Promise<T> {
  const hit = cache.get(key);
  if (hit && (ttlMs == null || Date.now() - hit.at < ttlMs)) return hit.promise as Promise<T>;
  const promise = loader().then(
    (value) => {
      resolved.set(key, { value, at: Date.now() });
      return value;
    },
    (err) => {
      // Never cache failures: the next call retries.
      if (cache.get(key)?.promise === promise) cache.delete(key);
      throw err;
    },
  );
  cache.set(key, { promise, at: Date.now() });
  return promise;
}

export function peekCached<T>(key: string): T | null {
  return (resolved.get(key)?.value as T | undefined) ?? null;
}

// ─────────────────────────── loaders ───────────────────────────

export const keys = {
  index: 'index',
  lines: 'lines',
  sectionSearch: 'section-search',
  tour: (id: string) => `tour:${id}`,
  bulletin: (lang: string) => `bulletin:${lang}`,
  ratings: 'ratings',
  snow: 'snow',
  weather: (lat: number, lon: number, el: number) =>
    `weather:${lat.toFixed(3)},${lon.toFixed(3)},${Math.round(el)}`,
  guide: 'guide-status',
};

export function loadIndex(): Promise<TourIndexFile> {
  return cached(keys.index, () => fetchJson<TourIndexFile>('/data/tours-index.json', 90_000));
}

/** All route lines (tours + network sections), ~650 KB gzipped: loaded once the map is zoomed in. */
export function loadLines(): Promise<TourLinesFile> {
  return cached(keys.lines, () => fetchJson<TourLinesFile>('/data/tour-lines.json', 90_000));
}

/** Named network sections for the search (~60 KB gzipped): loaded once search is used. */
export function getSectionSearch(): Promise<SectionSearchFile> {
  return cached(keys.sectionSearch, () => fetchJson<SectionSearchFile>('/data/sections-search.json', 60_000));
}

export function loadTour(id: string): Promise<TourDetail> {
  return cached(keys.tour(id), () =>
    fetchJson<TourDetail>(`/data/tours/${encodeURIComponent(id)}.json`, 30_000),
  );
}

/**
 * Query that makes a forced refresh miss the CDN copy (the API routes ignore it, the CDN keys on it).
 * It changes once a minute, so clients refreshing at the same time still share one fresh copy.
 */
export function freshQuery(pub?: string, now = Date.now()): string {
  return `fresh=${encodeURIComponent(`${pub ?? ''}~${Math.floor(now / MIN)}`)}`;
}

/** Replaces the cached value of `key` with a new fetch, even within the TTL. Failures are handled by the hooks. */
function refetch<T>(key: string, url: string, ttlMs: number): Promise<T> {
  cache.delete(key);
  const p = cached(key, () => fetchJson<T>(url, 30_000), ttlMs);
  p.catch(() => undefined);
  return p;
}

const bulletinUrl = (lang: string) => `/api/bulletin?lang=${encodeURIComponent(lang)}`;

export function loadBulletin(lang = 'en'): Promise<BulletinSummary> {
  return cached(keys.bulletin(lang), () => fetchJson<BulletinSummary>(bulletinUrl(lang), 30_000), TTL.bulletin);
}

/** Fetches the bulletin again past the client cache and the CDN. `pub` = the publication we expect to get. */
export function refreshBulletin(lang = 'en', pub?: string): Promise<BulletinSummary> {
  return refetch(keys.bulletin(lang), `${bulletinUrl(lang)}&${freshQuery(pub)}`, TTL.bulletin);
}

/** Every tour's verdict against the live bulletin (rated server-side from the terrain fingerprints). */
export function loadRatings(): Promise<TourRatings> {
  return cached(keys.ratings, () => fetchJson<TourRatings>('/api/ratings', 30_000), TTL.ratings);
}

/** Fetches the ratings again past the client cache and the CDN. `pub` = the bulletin publication they must match. */
export function refreshRatings(pub?: string): Promise<TourRatings> {
  return refetch(keys.ratings, `/api/ratings?${freshQuery(pub)}`, TTL.ratings);
}

/**
 * The list and map use /api/ratings, the header and the tour view /api/bulletin. Both are cached separately
 * (CDN, server, client), so around an SLF publication they can come from different bulletins.
 * Returns which side is behind, or null when they match (or one is missing).
 */
export function liveMismatch(
  bulletinPub: string | null | undefined,
  ratingsPub: string | null | undefined,
): 'ratings' | 'bulletin' | null {
  if (!bulletinPub || !ratingsPub || bulletinPub === ratingsPub) return null;
  // Unparseable times: assume the ratings are behind (the bulletin is what the user reads).
  return Date.parse(bulletinPub) < Date.parse(ratingsPub) ? 'bulletin' : 'ratings';
}

export function loadSnow(): Promise<SnowReport> {
  // A report without SLF's daily snow (that upstream failed) is retried soon, like the server and CDN do.
  const last = resolved.get(keys.snow)?.value as SnowReport | undefined;
  const ttl = last && !last.dailyDates?.length ? 2 * MIN : TTL.snow;
  return cached(keys.snow, () => fetchJson<SnowReport>('/api/snow', 30_000), ttl);
}

export function loadWeather(lat: number, lon: number, elevation: number): Promise<WeatherForecast> {
  const q = `lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&elevation=${Math.round(elevation)}`;
  return cached(
    keys.weather(lat, lon, elevation),
    () => fetchJson<WeatherForecast>(`/api/weather?${q}`, 20_000),
    TTL.weather,
  );
}

/** A failed check rejects (and is not cached), so the next tour opened checks again. */
export function loadGuideStatus(): Promise<GuideStatus> {
  return cached(keys.guide, () => fetchJson<GuideStatus>('/api/guide', 10_000), GUIDE_TTL);
}

export interface PlaceResult {
  label: string;
  lat: number;
  lon: number;
  kind: string;
}

export interface PlaceSearch {
  results: PlaceResult[];
  /** Why there are no results other than "nothing matched": refused for now (busy) or failed (unavailable). */
  failed: 'busy' | 'unavailable' | null;
}

/** GeoAdmin place search through our proxy. Never throws. */
export async function geocode(q: string, signal?: AbortSignal): Promise<PlaceSearch> {
  const query = q.trim();
  if (query.length < 2) return { results: [], failed: null };
  try {
    const res = await fetch(`/api/geocode?q=${encodeURIComponent(query)}`, { signal });
    if (res.status === 429) return { results: [], failed: 'busy' };
    if (res.status >= 500) return { results: [], failed: 'unavailable' };
    if (!res.ok) return { results: [], failed: null }; // 400: query we can't search for (e.g. too long)
    const json = (await res.json()) as { results?: PlaceResult[] };
    const results = Array.isArray(json.results)
      ? json.results.filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon) && r.label)
      : [];
    return { results, failed: null };
  } catch {
    return { results: [], failed: 'unavailable' };
  }
}

/** POST /api/guide and stream the text/plain answer chunk by chunk. */
export async function streamGuide(
  body: GuideRequest,
  onText: (chunk: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch('/api/guide', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok) {
    let msg = `The guide is unavailable right now (HTTP ${res.status}).`;
    try {
      const t = await res.text();
      if (t && t.length < 300) msg = t;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }
  if (!res.body) {
    onText(await res.text());
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) onText(decoder.decode(value, { stream: true }));
  }
  const tail = decoder.decode();
  if (tail) onText(tail);
}

// ─────────────────────────── hooks ───────────────────────────

export interface AsyncState<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  reload: () => void;
}

interface InternalState<T> {
  key: string | null;
  data: T | null;
  error: Error | null;
}

/**
 * Generic loader hook. `key` identifies the resource (null = idle). Keeps showing the last value for
 * the same key while a refresh is in flight or after a refresh fails.
 */
export function useAsync<T>(key: string | null, loader: () => Promise<T>): AsyncState<T> {
  const [state, setState] = useState<InternalState<T>>(() => ({
    key,
    data: key ? peekCached<T>(key) : null,
    error: null,
  }));
  const [nonce, setNonce] = useState(0);
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  useEffect(() => {
    if (!key) {
      setState({ key: null, data: null, error: null });
      return;
    }
    let alive = true;
    setState((s) =>
      s.key === key && s.data ? { ...s, error: null } : { key, data: peekCached<T>(key), error: null },
    );
    loaderRef.current().then(
      (data) => {
        if (alive) setState({ key, data, error: null });
      },
      (error: unknown) => {
        if (!alive) return;
        const err = error instanceof Error ? error : new Error(String(error));
        setState((s) => ({ key, data: s.key === key ? s.data : null, error: err }));
      },
    );
    return () => {
      alive = false;
    };
  }, [key, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const current: InternalState<T> =
    state.key === key ? state : { key, data: key ? peekCached<T>(key) : null, error: null };
  return {
    data: current.data,
    error: current.error,
    loading: key != null && current.data == null && current.error == null,
    reload,
  };
}

export function useTourIndex(): AsyncState<TourIndexFile> {
  return useAsync(keys.index, loadIndex);
}

/** Route lines; `enabled` = false keeps it idle until first needed (then it stays loaded). */
export function useTourLines(enabled: boolean): AsyncState<TourLinesFile> {
  return useAsync(enabled ? keys.lines : null, loadLines);
}

/** Section search data; idle until `enabled` (then it stays loaded). A failure only means no section results. */
export function useSectionSearch(enabled: boolean): AsyncState<SectionSearchFile> {
  return useAsync(enabled ? keys.sectionSearch : null, getSectionSearch);
}

export function useTourDetail(id: string | null): AsyncState<TourDetail> {
  return useAsync(id ? keys.tour(id) : null, () => loadTour(id as string));
}

/** Several tour details at once (failures are skipped). `ids` = null → idle. */
export function useTourDetails(ids: string[] | null): AsyncState<TourDetail[]> {
  const key = ids && ids.length ? `tours:${ids.join(',')}` : null;
  return useAsync(key, async () => {
    const res = await Promise.allSettled((ids ?? []).map((id) => loadTour(id)));
    return res.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
  });
}

export function useBulletin(lang = 'en'): AsyncState<BulletinSummary> {
  return useAsync(keys.bulletin(lang), () => loadBulletin(lang));
}

export function useRatings(): AsyncState<TourRatings> {
  return useAsync(keys.ratings, loadRatings);
}

export function useSnow(enabled = true): AsyncState<SnowReport> {
  return useAsync(enabled ? keys.snow : null, loadSnow);
}

export function useWeather(
  point: { lat: number; lon: number; el: number } | null,
): AsyncState<WeatherForecast> {
  const key = point ? keys.weather(point.lat, point.lon, point.el) : null;
  return useAsync(key, () => loadWeather(point!.lat, point!.lon, point!.el));
}

export function useGuideStatus(enabled = true): AsyncState<GuideStatus> {
  return useAsync(enabled ? keys.guide : null, loadGuideStatus);
}

/** Calls `onStale` when the page becomes visible again (phone unlocked, tab re-opened). */
export function useOnVisible(onVisible: () => void): void {
  const ref = useRef(onVisible);
  ref.current = onVisible;
  useEffect(() => {
    const h = () => {
      if (document.visibilityState === 'visible') ref.current();
    };
    document.addEventListener('visibilitychange', h);
    return () => document.removeEventListener('visibilitychange', h);
  }, []);
}
