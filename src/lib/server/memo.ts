/**
 * Tiny in-process TTL cache with in-flight de-duplication and stale-on-error.
 *
 * The CDN (Cache-Control s-maxage) is the primary cache; this only protects the upstream
 * APIs from bursts on a warm server instance (dev server, long-running node, warm lambda).
 */

interface Entry<T> {
  value?: T;
  storedAt: number;
  expiresAt: number;
  inflight?: Promise<T>;
  /** A failed load remembered (errorTtlMs): rethrown until errorUntil without loading again. */
  error?: unknown;
  errorUntil?: number;
}

export interface MemoOptions<T = unknown> {
  /** Fresh for this long. */
  ttlMs: number;
  /** Fresh for this long instead, per loaded value (e.g. shorter for a degraded answer). Default: ttlMs. */
  ttlFor?: (value: T) => number;
  /** If a refresh fails, keep serving the previous value for up to this long after it was stored. Default 0 (off). */
  staleOnErrorMs?: number;
  /**
   * After a refresh failed and the previous value was served instead, keep serving it (without trying again) for this
   * long, never past the stale window. Default 0: every call while expired tries again (and waits for it).
   */
  retryAfterErrorMs?: number;
  /**
   * After a load failed with no value to fall back on, rethrow that error for this long without loading again, so an
   * upstream outage is not hit again by every request. Default 0 (off: the next call loads again).
   */
  errorTtlMs?: number;
  /** errorTtlMs per error instead (e.g. short for a timeout, longer for a definite answer). Default: errorTtlMs. */
  errorTtlFor?: (err: unknown) => number;
  /** Max entries kept in this cache (oldest evicted first). Default 200. */
  maxEntries?: number;
}

export class Memo<T> {
  private readonly entries = new Map<string, Entry<T>>();
  constructor(private readonly opts: MemoOptions<T>) {}

  async get(key: string, load: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const hit = this.entries.get(key);
    if (hit && hit.value !== undefined && hit.expiresAt > now) return hit.value;
    if (hit?.inflight) return hit.inflight;
    if (hit && hit.value === undefined && hit.errorUntil !== undefined && hit.errorUntil > now) throw hit.error;

    const entry: Entry<T> = hit ?? { storedAt: 0, expiresAt: 0 };
    const p = load().then(
      (value) => {
        entry.value = value;
        entry.storedAt = Date.now();
        entry.expiresAt = entry.storedAt + (this.opts.ttlFor ? this.opts.ttlFor(value) : this.opts.ttlMs);
        entry.inflight = undefined;
        entry.error = undefined;
        entry.errorUntil = undefined;
        return value;
      },
      (err) => {
        entry.inflight = undefined;
        const t = Date.now();
        const stale = this.opts.staleOnErrorMs ?? 0;
        if (entry.value !== undefined && t - entry.storedAt <= stale) {
          const retry = this.opts.retryAfterErrorMs ?? 0;
          if (retry > 0) entry.expiresAt = Math.min(t + retry, entry.storedAt + stale);
          return entry.value;
        }
        const errorTtl = (this.opts.errorTtlFor ? this.opts.errorTtlFor(err) : this.opts.errorTtlMs) ?? 0;
        if (this.entries.get(key) === entry) {
          if (errorTtl > 0) {
            entry.value = undefined; // too old to serve
            entry.error = err;
            entry.errorUntil = t + errorTtl;
          } else if (entry.value === undefined) {
            this.entries.delete(key);
          }
        }
        throw err;
      },
    );
    entry.inflight = p;
    if (!hit) {
      this.entries.set(key, entry);
      this.evict();
    }
    return p;
  }

  clear(): void {
    this.entries.clear();
  }

  private evict(): void {
    const max = this.opts.maxEntries ?? 200;
    while (this.entries.size > max) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}
