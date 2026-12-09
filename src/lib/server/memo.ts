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
}

export interface MemoOptions {
  /** Fresh for this long. */
  ttlMs: number;
  /** If a refresh fails, keep serving the previous value for up to this long after it was stored. Default 0 (off). */
  staleOnErrorMs?: number;
  /** Max entries kept in this cache (oldest evicted first). Default 200. */
  maxEntries?: number;
}

export class Memo<T> {
  private readonly entries = new Map<string, Entry<T>>();
  constructor(private readonly opts: MemoOptions) {}

  async get(key: string, load: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const hit = this.entries.get(key);
    if (hit && hit.value !== undefined && hit.expiresAt > now) return hit.value;
    if (hit?.inflight) return hit.inflight;

    const entry: Entry<T> = hit ?? { storedAt: 0, expiresAt: 0 };
    const p = load().then(
      (value) => {
        entry.value = value;
        entry.storedAt = Date.now();
        entry.expiresAt = entry.storedAt + this.opts.ttlMs;
        entry.inflight = undefined;
        return value;
      },
      (err) => {
        entry.inflight = undefined;
        const stale = this.opts.staleOnErrorMs ?? 0;
        if (entry.value !== undefined && Date.now() - entry.storedAt <= stale) return entry.value;
        if (entry.value === undefined) this.entries.delete(key);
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
