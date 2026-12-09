import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { loadFixture } from './helpers';
import type { TourIndexFile, TourRatings } from '@/lib/types';

async function freshRoute() {
  vi.resetModules(); // the bulletin loader keeps a short in-memory cache per module instance
  return import('@/app/api/ratings/route');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const full = JSON.parse(readFileSync('src/data/tours-index.full.json', 'utf8')) as TourIndexFile;

describe('GET /api/ratings', () => {
  it('rates every tour of the full index against the live bulletin and sets CDN caching', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(loadFixture('slf-2026-12-09-en.json'))));
    vi.stubGlobal('fetch', fetchMock);
    const { GET } = await freshRoute();
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, s-maxage=900, stale-while-revalidate=3600');
    const body = (await res.json()) as TourRatings;
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('https://aws.slf.ch/api/bulletin/caaml/en/json');
    expect(body.indexGeneratedAt).toBe(full.generatedAt);
    expect(body.validTo).toBeTruthy();
    expect(Object.keys(body.ratings)).toHaveLength(full.tours.length);
    const counts: Record<string, number> = {};
    for (const v of Object.values(body.ratings)) counts[v] = (counts[v] ?? 0) + 1;
    expect(Object.keys(counts).every((k) => ['green', 'orange', 'red', 'unknown'].includes(k))).toBe(true);
    // The fixture covers only part of Switzerland, but the tours it covers must get real verdicts.
    expect((counts.green ?? 0) + (counts.orange ?? 0) + (counts.red ?? 0)).toBeGreaterThan(0);
    // Second call: no new upstream fetch.
    await GET();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns 502 { error } when SLF fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 503 })));
    const { GET } = await freshRoute();
    const res = await GET();
    expect(res.status).toBe(502);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: expect.stringMatching(/SLF/) });
  });
});
