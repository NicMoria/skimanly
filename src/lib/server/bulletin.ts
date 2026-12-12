/**
 * Server-side SLF bulletin loader shared by /api/bulletin, /api/ratings and the past snow map layers (/api/snowmap).
 *
 * The upstream CAAML JSON (≈2.4 MB) exceeds Next's 2 MB fetch-cache limit, so it is fetched with `no-store`
 * and the compact summary is cached here (short in-process memo) and at the CDN by the routes.
 *
 * Besides the public BulletinSummary, one fetch also keeps SLF's new-snow numbers server-side (NewSnowIssue): per
 * bulletin, `customData.CH.weather[]` = `{ period: {start, end}, newSnow: [{elevationM, snowCm, precipitationType?}] }`
 * for three 17:00–17:00 (Europe/Zurich) windows. The morning (08:00) issue on day D has D−3→D−2, D−2→D−1 and
 * D−1→D (the last one partly forecast); the 17:00 issue on day D has D−2→D−1, D−1→D and D→D+1 (a pure forecast).
 * Display only (snow map): these numbers never feed a verdict.
 */
import { BULLETIN_LANGS, SLF_BULLETIN_URL, compactBulletin, type BulletinLang } from '@/lib/bulletin';
import type { BulletinSummary } from '@/lib/types';
import { fetchJson } from './http';
import { Memo } from './memo';

const TIMEOUT_MS = 15_000;

/** SLF's new snow (cm) at its heights for one region: `[elevationM, cm]`, ascending by elevation, unique heights. */
export type NewSnowAt = [elevationM: number, cm: number][];

/** One of SLF's new-snow windows (17:00–17:00 Europe/Zurich) with the numbers of every region that has them. */
export interface NewSnowWindow {
  start: string; // ISO (UTC, normalised)
  end: string;
  regions: Record<string, NewSnowAt>; // "CH-1243" → [[2000, 19], [3000, 43]]
}

/** The new-snow part of one bulletin issue (all bulletins of one fetch). */
export interface NewSnowIssue {
  /**
   * When the issue was published (ISO): the EARLIEST publicationTime of its bulletins, so an unscheduled update of a
   * few regions never makes the issue's forecast window count as past, and `activeAt` one minute earlier returns the
   * issue before it.
   */
  publicationTime: string;
  windows: NewSnowWindow[]; // ascending by start
  regionNames: Record<string, string>; // "CH-1243" → "Schreckhorn" (bulletin language)
}

interface LoadedBulletin {
  summary: BulletinSummary;
  newSnow: NewSnowIssue;
}

// 5 min fresh. If SLF is briefly unreachable, keep serving the last good bulletin for up to 2 h
// (the UI shows its validity window, so an outdated bulletin is visible as such).
const memo = new Memo<LoadedBulletin>({ ttlMs: 5 * 60_000, staleOnErrorMs: 2 * 3600_000, maxEntries: 8 });

/** SLF answered, but not with the issue before the current one (e.g. `activeAt` returns the current issue). */
export class PreviousIssueMissingError extends Error {
  constructor() {
    super('SLF did not return the previous bulletin');
    this.name = 'PreviousIssueMissingError';
  }
}

/** How long a failed previous-issue load is remembered: SLF's answer that it has none, 15 min; anything else, 2 min. */
export const PREVIOUS_MISSING_TTL_MS = 15 * 60_000;
export const PREVIOUS_ERROR_TTL_MS = 2 * 60_000;

// A superseded issue no longer changes: keep it for as long as it can be needed (the 17:00 issue's previous one is
// used until the next 08:00 issue, ~15 h). When SLF answers without the previous issue, that is remembered for 15 min,
// so a past72 rebuild (every 10 min) does not download the ≈2.2 MB again while SLF can't give it. A transient failure
// (timeout, network, HTTP 5xx, bad JSON) is remembered for 2 min only, so past72 comes back soon after SLF does.
const previousMemo = new Memo<NewSnowIssue>({
  ttlMs: 16 * 3600_000,
  staleOnErrorMs: 16 * 3600_000,
  errorTtlFor: (err) => (err instanceof PreviousIssueMissingError ? PREVIOUS_MISSING_TTL_MS : PREVIOUS_ERROR_TTL_MS),
  maxEntries: 4,
});

/** Query-string language → supported bulletin language (default English). */
export function parseBulletinLang(q: string | null | undefined): BulletinLang {
  const v = (q || 'en').trim().toLowerCase();
  return (BULLETIN_LANGS as readonly string[]).includes(v) ? (v as BulletinLang) : 'en';
}

function load(lang: BulletinLang): Promise<LoadedBulletin> {
  return memo.get(lang, async () => {
    const raw = await fetchJson<unknown>(SLF_BULLETIN_URL(lang), { timeoutMs: TIMEOUT_MS, cache: 'no-store' });
    const summary = compactBulletin(raw, lang, new Date().toISOString());
    if (Object.keys(summary.regionToBulletin).length === 0) throw new Error('SLF bulletin contained no regions');
    return { summary, newSnow: extractNewSnow(raw) };
  });
}

export async function loadBulletin(lang: BulletinLang): Promise<BulletinSummary> {
  return (await load(lang)).summary;
}

/** SLF's new-snow windows of the current issue (from the same fetch and memo as loadBulletin('en')). */
export async function loadNewSnowIssue(): Promise<NewSnowIssue> {
  return (await load('en')).newSnow;
}

/** URL of the issue that was valid at `at` (SLF's `activeAt`). */
export function slfBulletinAtUrl(lang: BulletinLang, at: Date): string {
  return `${SLF_BULLETIN_URL(lang)}?activeAt=${encodeURIComponent(at.toISOString())}`;
}

/**
 * The issue before `current` (SLF `?activeAt=` one minute before its publication), new-snow part only.
 * Memoized per activeAt time; fetched with `no-store` (≈2.2 MB). Throws PreviousIssueMissingError if SLF answers with
 * the same or a newer issue (remembered 15 min); other failures are remembered 2 min.
 */
export function loadPreviousNewSnowIssue(current: Pick<NewSnowIssue, 'publicationTime'>): Promise<NewSnowIssue> {
  const pub = Date.parse(current.publicationTime);
  if (!Number.isFinite(pub)) return Promise.reject(new Error('SLF bulletin has no publication time'));
  const at = new Date(pub - 60_000);
  return previousMemo.get(at.toISOString(), async () => {
    const raw = await fetchJson<unknown>(slfBulletinAtUrl('en', at), { timeoutMs: TIMEOUT_MS, cache: 'no-store' });
    const issue = extractNewSnow(raw);
    const prevPub = Date.parse(issue.publicationTime);
    if (!Number.isFinite(prevPub) || prevPub >= pub) throw new PreviousIssueMissingError();
    return issue;
  });
}

// ─────────────────────────── pure: raw CAAML → NewSnowIssue ───────────────────────────

/** `newSnow[]` → ascending unique `[elevationM, cm]`; entries without a finite height or amount ≥ 0 are dropped. */
export function parseNewSnow(v: unknown): NewSnowAt {
  if (!Array.isArray(v)) return [];
  const byHeight = new Map<number, number>();
  for (const n of v) {
    if (!n || typeof n !== 'object') continue;
    const z = Number((n as Record<string, unknown>).elevationM);
    const cmRaw = (n as Record<string, unknown>).snowCm;
    const cm = typeof cmRaw === 'number' || typeof cmRaw === 'string' ? Number(cmRaw) : NaN;
    if (!Number.isFinite(z) || !Number.isFinite(cm) || cm < 0) continue;
    const zr = Math.round(z);
    // The same height twice: keep the larger amount (more cautious).
    byHeight.set(zr, Math.max(cm, byHeight.get(zr) ?? -Infinity));
  }
  return [...byHeight.entries()].sort((a, b) => a[0] - b[0]);
}

function maxCm(at: NewSnowAt): number {
  return at.reduce((m, [, cm]) => Math.max(m, cm), -Infinity);
}

/**
 * Raw SLF CAAML JSON → the new-snow windows per region. Defensive: never throws; a payload without usable numbers
 * gives an issue without windows. Every region of a bulletin gets that bulletin's numbers; a region listed in two
 * bulletins keeps the one with more new snow.
 */
export function extractNewSnow(raw: any): NewSnowIssue {
  const list: any[] = Array.isArray(raw?.bulletins) ? raw.bulletins : Array.isArray(raw) ? raw : [];
  const windows = new Map<string, { s: number; e: number; regions: Record<string, NewSnowAt> }>();
  const regionNames: Record<string, string> = {};
  let pubMin = Infinity;

  for (const b of list) {
    if (!b || typeof b !== 'object') continue;
    const regions: any[] = Array.isArray(b.regions) ? b.regions : [];
    const ids: string[] = [];
    for (const r of regions) {
      const id = typeof r?.regionID === 'string' ? r.regionID.trim() : '';
      if (!id) continue;
      ids.push(id);
      if (typeof r.name === 'string' && r.name && !regionNames[id]) regionNames[id] = r.name;
    }
    if (ids.length === 0) continue;
    const pub = typeof b.publicationTime === 'string' ? Date.parse(b.publicationTime) : NaN;
    if (Number.isFinite(pub)) pubMin = Math.min(pubMin, pub);

    const ch = b.customData?.CH ?? b.customData?.ch;
    const weather: any[] = Array.isArray(ch?.weather) ? ch.weather : [];
    for (const w of weather) {
      const s = typeof w?.period?.start === 'string' ? Date.parse(w.period.start) : NaN;
      const e = typeof w?.period?.end === 'string' ? Date.parse(w.period.end) : NaN;
      if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
      const at = parseNewSnow(w.newSnow);
      if (at.length === 0) continue;
      const key = `${s}/${e}`;
      let win = windows.get(key);
      if (!win) windows.set(key, (win = { s, e, regions: {} }));
      for (const id of ids) {
        const prev = win.regions[id];
        if (!prev || maxCm(at) > maxCm(prev)) win.regions[id] = at;
      }
    }
  }

  return {
    publicationTime: Number.isFinite(pubMin) ? new Date(pubMin).toISOString() : '',
    windows: [...windows.values()]
      .sort((a, b) => a.s - b.s || a.e - b.e)
      .map((w) => ({ start: new Date(w.s).toISOString(), end: new Date(w.e).toISOString(), regions: w.regions })),
    regionNames,
  };
}
