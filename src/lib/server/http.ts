/**
 * Small server-side helpers shared by the live API routes
 * (/api/weather, /api/snow, /api/geocode, /api/guide).
 * Server-only: never import from client components.
 */

/** CDN caching for live data that changes every ~30 min (weather, snow stations). */
export const CACHE_LIVE = 'public, s-maxage=1800, stale-while-revalidate=3600';
/** CDN caching for a live answer missing a part that failed upstream (e.g. /api/snow without daily snow): retried soon. */
export const CACHE_SHORT = 'public, s-maxage=60, stale-while-revalidate=60';
/** CDN caching for slow-changing reference data (geocoding). */
export const CACHE_DAY = 'public, s-maxage=86400, stale-while-revalidate=86400';
export const NO_STORE = 'no-store';

/** Thrown when an upstream service fails (network error, timeout, non-2xx, bad JSON). */
export class UpstreamError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = 'UpstreamError';
    this.status = status;
  }
}

export interface FetchJsonOptions {
  timeoutMs?: number;
  /**
   * Next.js' fetch data cache refuses entries > 2 MB, and we cache our own compact
   * response at the CDN anyway, so upstream fetches default to `no-store`.
   */
  cache?: RequestCache;
  headers?: Record<string, string>;
}

/** GET a JSON document with a hard timeout (AbortController). Throws UpstreamError. */
export async function fetchJson<T = unknown>(url: string, opts: FetchJsonOptions = {}): Promise<T> {
  const { timeoutMs = 10_000, cache = 'no-store', headers } = opts;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const host = safeHost(url);
  try {
    let res: Response;
    try {
      res = await fetch(url, {
        cache,
        signal: ctrl.signal,
        headers: { Accept: 'application/json', ...headers },
      });
    } catch (err) {
      if (ctrl.signal.aborted) throw new UpstreamError(`${host} timed out after ${timeoutMs} ms`);
      throw new UpstreamError(`${host} unreachable: ${(err as Error)?.message ?? err}`);
    }
    if (!res.ok) {
      // Drain the body so the socket can be reused.
      await res.text().catch(() => undefined);
      throw new UpstreamError(`${host} returned HTTP ${res.status}`, res.status);
    }
    try {
      return (await res.json()) as T;
    } catch (err) {
      if (ctrl.signal.aborted) throw new UpstreamError(`${host} timed out after ${timeoutMs} ms`);
      throw new UpstreamError(`${host} returned invalid JSON`);
    }
  } finally {
    clearTimeout(timer);
  }
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'upstream';
  }
}

/** JSON error response (never cached). */
export function jsonError(status: number, error: string, extra?: Record<string, unknown>): Response {
  return jsonResponse({ error, ...extra }, NO_STORE, status);
}

/** JSON response with an explicit Cache-Control header. */
export function jsonResponse(body: unknown, cacheControl: string, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': cacheControl },
  });
}

/** Round to `digits` decimals; null/undefined/NaN → null. */
export function round(v: number | null | undefined, digits = 1): number | null {
  if (v == null || !Number.isFinite(v)) return null;
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

/** Parse a finite number from a query-string value; '' / null / garbage → null. */
export function parseNum(v: string | null): number | null {
  if (v == null || v.trim() === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// ─────────────────────────── request guards (POST endpoints that spend money) ───────────────────────────

/** Hosts our own pages are served from, besides the request's own Host. */
export const SITE_HOSTS = ['skimanly.com', 'www.skimanly.com'] as const;

/** True when the body is declared as JSON (`application/json`, any parameters). */
export function isJsonContentType(headers: Headers): boolean {
  const ct = (headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
  return ct === 'application/json';
}

/**
 * Same-site check for browser calls: Origin (else Referer) must be this host, one of SITE_HOSTS,
 * a *.vercel.app preview or localhost. A missing or "null" origin is rejected (browsers always send
 * Origin on a POST). Spoofable by non-browser clients, so it only stops cross-site use from browsers.
 */
export function isSameSiteRequest(headers: Headers): boolean {
  const src = headers.get('origin') ?? headers.get('referer');
  if (!src || src === 'null') return false;
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return false;
  const host = url.host.toLowerCase();
  const hostname = url.hostname.toLowerCase();
  for (const h of [headers.get('x-forwarded-host'), headers.get('host')]) {
    if (h && h.split(',')[0].trim().toLowerCase() === host) return true;
  }
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') return true;
  if ((SITE_HOSTS as readonly string[]).includes(hostname)) return true;
  return hostname.endsWith('.vercel.app');
}

/**
 * Client IP for rate limiting: first X-Forwarded-For entry, else X-Real-IP. Vercel sets both and
 * drops client-supplied values; behind no proxy (plain `next start`) they can be spoofed.
 * IPv6 addresses are grouped by /64, since one client usually owns a whole /64.
 */
export function clientIp(headers: Headers): string {
  const raw = headers.get('x-forwarded-for')?.split(',')[0]?.trim() || headers.get('x-real-ip')?.trim() || '';
  if (!raw) return 'unknown';
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?$/i.exec(raw);
  if (v4) return v4[1];
  if (!raw.includes(':')) return raw.slice(0, 64);
  const ip = raw.replace(/^\[|\](?::\d+)?$/g, '').split('%')[0].toLowerCase();
  const [head, tail] = ip.split('::');
  const h = head ? head.split(':') : [];
  const t = tail === undefined ? [] : tail ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...new Array<string>(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t];
  if (groups.length < 4 || groups.some((g) => !/^[0-9a-f]{0,4}$/.test(g))) return ip.slice(0, 64);
  return `${groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, '') || '0')
    .join(':')}::/64`;
}

export type LimitResult = { ok: true } | { ok: false; retryAfterSec: number };

/**
 * Sliding-log rate limiter: at most `limit` hits per key in any `windowMs` window, so a burst
 * cannot double up at a window boundary. Memory is bounded by `maxKeys` (least recently used dropped).
 * In-memory: on serverless every instance has its own counts, so this is a mitigation, not a hard quota.
 */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly opts: { limit: number; windowMs: number; maxKeys?: number }) {}

  take(key: string, now = Date.now()): LimitResult {
    const { limit, windowMs } = this.opts;
    const cutoff = now - windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    this.hits.delete(key); // re-insert below → most recently used last
    if (recent.length >= limit) {
      this.hits.set(key, recent);
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000)) };
    }
    recent.push(now);
    this.hits.set(key, recent);
    this.evict(cutoff);
    return { ok: true };
  }

  get size(): number {
    return this.hits.size;
  }

  private evict(cutoff: number): void {
    const max = this.opts.maxKeys ?? 10_000;
    if (this.hits.size <= max) return;
    for (const [k, ts] of this.hits) if (ts[ts.length - 1] <= cutoff) this.hits.delete(k);
    // Still full of live keys: drop the least recently used down to 90 % so this does not run on every hit.
    const target = Math.floor(max * 0.9);
    for (const k of this.hits.keys()) {
      if (this.hits.size <= target) break;
      this.hits.delete(k);
    }
  }
}

/** Counter that resets at midnight UTC. In-memory: per server instance, like RateLimiter. */
export class DailyCap {
  private day = '';
  private count = 0;

  take(limit: number, now = new Date()): LimitResult {
    const day = now.toISOString().slice(0, 10);
    if (day !== this.day) {
      this.day = day;
      this.count = 0;
    }
    if (this.count >= limit) {
      const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
      return { ok: false, retryAfterSec: Math.max(1, Math.ceil((next - now.getTime()) / 1000)) };
    }
    this.count++;
    return { ok: true };
  }
}

export type CappedBody = { ok: true; text: string } | { ok: false; status: 400 | 413 };

/**
 * Read a request body as UTF-8, giving up as soon as more than `maxBytes` arrive, whatever
 * Content-Length says (chunked bodies have none). Never buffers more than maxBytes + one chunk.
 */
export async function readBodyCapped(request: Request, maxBytes: number): Promise<CappedBody> {
  const body = request.body;
  if (!body) return { ok: true, text: '' };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        reader.cancel().catch(() => undefined);
        return { ok: false, status: 413 };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400 };
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  try {
    return { ok: true, text: new TextDecoder('utf-8', { fatal: true }).decode(buf) };
  } catch {
    return { ok: false, status: 400 };
  }
}
