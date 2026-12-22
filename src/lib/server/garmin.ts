/**
 * Garmin Connect Personal API: the owner's own activities, read-only.
 * Docs: https://developer.garmin.com/gc-developer-program/personal/personal-api/ (key → 24 h access token → GET).
 * Garmin publishes no list of activity types, so ski tours are recognised by "backcountry" in the type, or by
 * fitting a tour of the app (matchSummit).
 */
import fullIndex from '@/data/tours-index.full.json';
import type { GarminFailure, MyTour, MyToursPage, TourIndexEntry } from '@/lib/types';
import { fetchJson, UpstreamError } from './http';

const BASE = 'https://personal.connectapi.garmin.com';
const TOKEN_PATH = '/personalapitoken-service/personal-api/personal-api-key/token';
const LIST_PATH = '/activitylist-service/activities/search/activities';
const TIMEOUT_MS = 15_000;
/** Renew a token this long before it runs out (Garmin's own client does the same). */
const RENEW_MS = 3_600_000;

const PAGE = 50;
const MAX_PAGES = 4;
const ENOUGH = 10;
/** Less ascent than this is no ski tour (m). */
const MIN_GAIN = 200;

/** Same start: within this many metres. Same top: within this many metres of height. */
const START_M = 800;
const TOP_M = 60;

export class GarminError extends Error {
  constructor(readonly reason: GarminFailure) {
    super(`Garmin: ${reason}`);
    this.name = 'GarminError';
  }
}

const failure = (status: number | undefined): GarminFailure =>
  status === 401 || status === 403 ? 'key' : status === 429 ? 'busy' : 'down';

// ─────────────────────────── API ───────────────────────────

/** GARMIN_PERSONAL_API_BASE_URL (same name as in Garmin's client) is for tests against a stand-in. */
const baseUrl = () => process.env.GARMIN_PERSONAL_API_BASE_URL?.trim() || BASE;

let token: { key: string; value: string; exp: number } | null = null;

async function accessToken(key: string): Promise<string> {
  if (token && token.key === key && token.exp - Date.now() > RENEW_MS) return token.value;
  token = null;
  let res: Response;
  try {
    res = await fetch(baseUrl() + TOKEN_PATH, {
      method: 'POST',
      cache: 'no-store',
      headers: { Accept: '*/*', Authorization: `ApiKey ${key}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new GarminError('down');
  }
  if (!res.ok) throw new GarminError(failure(res.status));
  const value = (await res.text()).trim();
  token = { key, value, exp: tokenExpiry(value) };
  return value;
}

/** `exp` of a JWT in ms; 0 when unreadable (then the token is used once and not kept). */
function tokenExpiry(jwt: string): number {
  try {
    const { exp } = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString()) as { exp?: unknown };
    return typeof exp === 'number' ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}

async function searchActivities(key: string, start: number, retry = true): Promise<unknown[]> {
  const bearer = await accessToken(key);
  const query = new URLSearchParams({ start: String(start), limit: String(PAGE), minElevation: String(MIN_GAIN) });
  let list: unknown;
  try {
    list = await fetchJson(`${baseUrl()}${LIST_PATH}?${query}`, { timeoutMs: TIMEOUT_MS, headers: { Authorization: `Bearer ${bearer}` } });
  } catch (err) {
    const status = err instanceof UpstreamError ? err.status : undefined;
    if (status === 401 && retry) {
      token = null; // revoked before its time
      return searchActivities(key, start, false);
    }
    throw new GarminError(failure(status));
  }
  if (!Array.isArray(list)) throw new GarminError('down');
  return list;
}

/** Ski tours from `start` on, newest first. Reads on through other sports until there are enough, at most 4 requests. */
export async function myTours(key: string, start: number): Promise<MyToursPage> {
  const tours: MyTour[] = [];
  let next: number | null = start;
  for (let i = 0; i < MAX_PAGES && next !== null && tours.length < ENOUGH; i++) {
    const page: unknown[] = await searchActivities(key, next);
    for (const a of page) {
      const t = toMyTour(a);
      if (t) tours.push(t);
    }
    next = page.length < PAGE ? null : next + PAGE;
  }
  return { tours, next };
}

// ─────────────────────────── activity → tour ───────────────────────────

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Garmin activity → what the page shows (nothing else leaves the server); null when it is no ski tour. */
export function toMyTour(activity: unknown): MyTour | null {
  if (typeof activity !== 'object' || activity === null) return null;
  const a = activity as Record<string, unknown>;
  const id = num(a.activityId);
  const date = /^\d{4}-(\d{2})-\d{2}(?= )/.exec(String(a.startTimeLocal));
  if (id === null || !date) return null;
  const type = String((a.activityType as { typeKey?: unknown } | null | undefined)?.typeKey ?? '');
  const top = num(a.maxElevation);
  const lat = num(a.startLatitude);
  const lon = num(a.startLongitude);
  const match = lat !== null && lon !== null && top !== null ? matchSummit(lat, lon, top) : null;
  if (!type.includes('backcountry')) {
    // Some watches file a ski tour under "other". Runs, rides and lift skiing can share a tour's start and height.
    const month = Number(date[1]);
    if (!match || (month > 5 && month < 11) || /run|cycl|bik|resort/.test(type)) return null;
  }
  const km = num(a.distance);
  const gain = num(a.elevationGain);
  const sec = num(a.duration);
  return {
    id: String(id),
    name: (typeof a.activityName === 'string' && a.activityName.trim().slice(0, 120)) || 'Ski tour',
    date: date[0],
    km: km === null ? null : Math.round(km / 100) / 10,
    gain: gain === null ? null : Math.round(gain),
    minutes: sec === null ? null : Math.round(sec / 60),
    top: top === null ? null : Math.round(top),
    match,
  };
}

const TOURS = (fullIndex as unknown as { tours: TourIndexEntry[] }).tours;

/**
 * The app's tour with this start and highest point, only if a single summit fits: from half the trailheads several
 * summits of the same height can be reached, and a wrong name is worse than none.
 */
export function matchSummit(lat: number, lon: number, top: number): MyTour['match'] {
  const kx = 111_320 * Math.cos((lat * Math.PI) / 180);
  let best: TourIndexEntry | null = null;
  let bestM = Infinity;
  for (const t of TOURS) {
    const m = Math.hypot((t.slat - lat) * 111_320, (t.slon - lon) * kx);
    if (m > START_M || Math.min(Math.abs(t.el - top), Math.abs(t.hi - top)) > TOP_M) continue;
    if (best && best.n !== t.n) return null;
    if (m < bestM) {
      best = t;
      bestM = m;
    }
  }
  return best && { id: best.id, name: best.n };
}
