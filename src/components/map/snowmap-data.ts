'use client';

import { useCallback, useEffect, useState } from 'react';
import { SNOW_MAP_LAYERS, type SnowMapGrid, type SnowMapLayerId } from '@/lib/types';
import { gridBytes } from './snowmap-image';

/**
 * The snow map's data in the browser: GET /api/snowmap?layer=<id>, one layer at a time and only while the snow map is
 * on (the caller passes null otherwise). A promise cache per layer with a TTL (the CDN keeps a copy for 15 min), like
 * src/lib/data.ts: switching back to a layer within the TTL draws at once, a failure is never cached (Try again
 * fetches), and the last good grid of a layer stays shown while a refresh is in flight or after it failed (it carries
 * its own times, so the legend still labels it right).
 */

export const SNOW_MAP_TTL_MS = 10 * 60_000;
/** A depth grid that is the model alone (no SLF station correction on the server) is fetched again sooner. */
export const SNOW_MAP_MODEL_ONLY_TTL_MS = 2 * 60_000;
/**
 * How long the browser waits for a layer: longer than the server's build budget (45 s, meteoswiss.ts
 * BUILD_BUDGET_MS) plus overhead, so a slow upstream still gets the server's answer — often its last good layer —
 * rather than an error while the server holds a usable one. Under the route's maxDuration (60 s).
 */
export const SNOW_MAP_TIMEOUT_MS = 55_000;
const MAX_SIDE = 4096;

export const snowMapUrl = (layer: SnowMapLayerId): string => `/api/snowmap?layer=${encodeURIComponent(layer)}`;

export function isSnowMapLayer(v: unknown): v is SnowMapLayerId {
  return typeof v === 'string' && (SNOW_MAP_LAYERS as readonly string[]).includes(v);
}

const isFin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isTime = (v: unknown): v is string => typeof v === 'string' && Number.isFinite(Date.parse(v));

/**
 * Checks a /api/snowmap response for `layer` and returns it typed; throws a short error when it isn't a usable grid
 * (wrong layer, odd size, corners, unit, no-value byte, times or station count, values that don't decode to w·h
 * bytes). Never draws a broken grid.
 */
export function parseSnowMapGrid(v: unknown, layer: SnowMapLayerId): SnowMapGrid {
  const g = v as Partial<SnowMapGrid> | null;
  const bad = (what: string): never => {
    throw new Error(`snow map ${layer}: ${what}`);
  };
  if (!g || typeof g !== 'object') bad('no grid');
  if (g!.layer !== layer) bad(`got layer ${String(g!.layer)}`);
  const { w, h, bbox, unitCm } = g!;
  if (!Number.isInteger(w) || !Number.isInteger(h) || w! < 1 || h! < 1 || w! > MAX_SIDE || h! > MAX_SIDE) bad('size');
  if (!Array.isArray(bbox) || bbox.length !== 4 || !bbox.every(isFin)) bad('bbox');
  const [west, south, east, north] = bbox!;
  if (!(west < east && south < north && west >= -180 && east <= 180 && south > -85 && north < 85)) bad('bbox');
  if (!isFin(unitCm) || unitCm <= 0) bad('unit');
  const nv = g!.noValue;
  if (nv !== undefined && !(Number.isInteger(nv) && nv! >= 1 && nv! <= 254)) bad('noValue');
  if (typeof g!.values !== 'string') bad('values');
  if (!isTime(g!.from) || !isTime(g!.to)) bad('times');
  if (typeof g!.source !== 'string') bad('source');
  const st = g!.stations;
  if (st !== undefined && !(Number.isInteger(st) && st! >= 0)) bad('stations');
  const grid = g as SnowMapGrid;
  try {
    gridBytes(grid);
  } catch {
    bad('values');
  }
  return grid;
}

interface Entry {
  promise: Promise<SnowMapGrid>;
  at: number;
  ttl: number;
}
const cache = new Map<SnowMapLayerId, Entry>();
const resolved = new Map<SnowMapLayerId, SnowMapGrid>();

/** The last grid of `layer` that loaded in this session (also after its TTL), null if none. */
export function peekSnowMap(layer: SnowMapLayerId): SnowMapGrid | null {
  return resolved.get(layer) ?? null;
}

async function fetchGrid(layer: SnowMapLayerId): Promise<SnowMapGrid> {
  const url = snowMapUrl(layer);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SNOW_MAP_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`${url} → HTTP ${res.status}`);
    return parseSnowMapGrid(await res.json(), layer);
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw new Error(`${url} timed out`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The grid of `layer`, from the in-memory cache within SNOW_MAP_TTL_MS (a model-only depth grid:
 * SNOW_MAP_MODEL_ONLY_TTL_MS). Failures are not cached.
 */
export function loadSnowMap(layer: SnowMapLayerId, now = Date.now()): Promise<SnowMapGrid> {
  const hit = cache.get(layer);
  if (hit && now - hit.at < hit.ttl) return hit.promise;
  const entry: Entry = { promise: null as unknown as Promise<SnowMapGrid>, at: now, ttl: SNOW_MAP_TTL_MS };
  const promise = fetchGrid(layer).then(
    (grid) => {
      resolved.set(layer, grid);
      if (grid.layer === 'depth' && grid.stations === 0) entry.ttl = SNOW_MAP_MODEL_ONLY_TTL_MS;
      return grid;
    },
    (err) => {
      if (cache.get(layer)?.promise === promise) cache.delete(layer);
      throw err;
    },
  );
  entry.promise = promise;
  cache.set(layer, entry);
  return promise;
}

export interface SnowMapState {
  data: SnowMapGrid | null;
  error: Error | null;
  loading: boolean;
  /** Load again (TTL-gated; after a failure it fetches). */
  reload: () => void;
}

interface Internal {
  layer: SnowMapLayerId | null;
  data: SnowMapGrid | null;
  error: Error | null;
}

/** The snow map grid of `layer` (null = off: nothing is fetched). Same states as data.ts useAsync. */
export function useSnowMap(layer: SnowMapLayerId | null): SnowMapState {
  const [state, setState] = useState<Internal>(() => ({
    layer,
    data: layer ? peekSnowMap(layer) : null,
    error: null,
  }));
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!layer) {
      setState({ layer: null, data: null, error: null });
      return;
    }
    let alive = true;
    setState((s) =>
      s.layer === layer && s.data ? { ...s, error: null } : { layer, data: peekSnowMap(layer), error: null },
    );
    loadSnowMap(layer).then(
      (data) => {
        if (alive) setState({ layer, data, error: null });
      },
      (e: unknown) => {
        if (!alive) return;
        const error = e instanceof Error ? e : new Error(String(e));
        setState((s) => ({ layer, data: s.layer === layer ? s.data : peekSnowMap(layer), error }));
      },
    );
    return () => {
      alive = false;
    };
  }, [layer, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const cur: Internal = state.layer === layer ? state : { layer, data: layer ? peekSnowMap(layer) : null, error: null };
  return {
    data: cur.data,
    error: cur.error,
    loading: layer != null && cur.data == null && cur.error == null,
    reload,
  };
}

/** The legend's status for a SnowMapState: loading, in, or failed (with nothing to show). */
export function snowMapStatus(s: Pick<SnowMapState, 'data' | 'error'>): 'loading' | 'ok' | 'error' {
  return s.data ? 'ok' : s.error ? 'error' : 'loading';
}
