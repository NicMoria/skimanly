/**
 * Server-side SLF bulletin loader shared by /api/bulletin and /api/ratings.
 *
 * The upstream CAAML JSON (≈2.4 MB) exceeds Next's 2 MB fetch-cache limit, so it is fetched with `no-store`
 * and the compact summary is cached here (short in-process memo) and at the CDN by the routes.
 */
import { BULLETIN_LANGS, SLF_BULLETIN_URL, compactBulletin, type BulletinLang } from '@/lib/bulletin';
import type { BulletinSummary } from '@/lib/types';
import { fetchJson } from './http';
import { Memo } from './memo';

const TIMEOUT_MS = 15_000;

// 5 min fresh. If SLF is briefly unreachable, keep serving the last good bulletin for up to 2 h
// (the UI shows its validity window, so an outdated bulletin is visible as such).
const memo = new Memo<BulletinSummary>({ ttlMs: 5 * 60_000, staleOnErrorMs: 2 * 3600_000, maxEntries: 8 });

/** Query-string language → supported bulletin language (default English). */
export function parseBulletinLang(q: string | null | undefined): BulletinLang {
  const v = (q || 'en').trim().toLowerCase();
  return (BULLETIN_LANGS as readonly string[]).includes(v) ? (v as BulletinLang) : 'en';
}

export function loadBulletin(lang: BulletinLang): Promise<BulletinSummary> {
  return memo.get(lang, async () => {
    const raw = await fetchJson<unknown>(SLF_BULLETIN_URL(lang), { timeoutMs: TIMEOUT_MS, cache: 'no-store' });
    const s = compactBulletin(raw, lang, new Date().toISOString());
    if (Object.keys(s.regionToBulletin).length === 0) throw new Error('SLF bulletin contained no regions');
    return s;
  });
}
