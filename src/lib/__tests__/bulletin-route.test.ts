import { afterEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import { loadFixture } from './helpers';

const req = (qs = '') => ({ nextUrl: new URL(`http://localhost/api/bulletin${qs}`) }) as unknown as NextRequest;

async function freshRoute() {
  vi.resetModules(); // the route keeps a short in-memory cache per module instance
  return import('@/app/api/bulletin/route');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GET /api/bulletin', () => {
  it('fetches the requested language, compacts and sets CDN caching', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(loadFixture('slf-2026-12-09-en.json')), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const { GET } = await freshRoute();
    const res = await GET(req('?lang=de'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, s-maxage=900, stale-while-revalidate=3600');
    const body = await res.json();
    expect(body.source).toBe('SLF');
    expect(body.lang).toBe('de');
    expect(Object.keys(body.regionToBulletin)).toHaveLength(8);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://aws.slf.ch/api/bulletin/caaml/de/json');
    expect(init.cache).toBe('no-store');
    expect(init.signal).toBeDefined();
    // second call is served from the in-process cache
    await GET(req('?lang=de'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('defaults to English for missing / unsupported languages', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(loadFixture('slf-2026-12-09-en.json'))));
    vi.stubGlobal('fetch', fetchMock);
    const { GET } = await freshRoute();
    await GET(req('?lang=xx'));
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('https://aws.slf.ch/api/bulletin/caaml/en/json');
  });

  it('returns 502 { error } when SLF fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 503 })));
    const { GET } = await freshRoute();
    const res = await GET(req());
    expect(res.status).toBe(502);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(await res.json()).toEqual({ error: expect.stringMatching(/SLF/) });
  });

  it('returns 502 when the payload has no bulletins', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ bulletins: [] }))));
    const { GET } = await freshRoute();
    expect((await GET(req())).status).toBe(502);
  });
});
