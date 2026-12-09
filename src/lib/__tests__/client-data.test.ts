import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type DataModule = typeof import('../data');

const json = (body: unknown, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }));

let fetchMock: ReturnType<typeof vi.fn>;
let data: DataModule;

beforeEach(async () => {
  // data.ts keeps module-level caches: load a fresh copy per test.
  vi.resetModules();
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  data = await import('../data');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('loadGuideStatus', () => {
  it('does not cache a failed check, so the next tour checks again', async () => {
    fetchMock.mockImplementationOnce(() => Promise.reject(new TypeError('offline')));
    await expect(data.loadGuideStatus()).rejects.toThrow();
    fetchMock.mockImplementationOnce(() => json({ available: true }));
    await expect(data.loadGuideStatus()).resolves.toEqual({ available: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not cache an HTTP error either', async () => {
    fetchMock.mockImplementationOnce(() => json({ error: 'x' }, 503));
    await expect(data.loadGuideStatus()).rejects.toThrow();
    fetchMock.mockImplementationOnce(() => json({ available: false }));
    await expect(data.loadGuideStatus()).resolves.toEqual({ available: false });
  });

  it('caches a successful check', async () => {
    fetchMock.mockImplementation(() => json({ available: true }));
    await data.loadGuideStatus();
    await data.loadGuideStatus();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('forced refresh of live data', () => {
  it('refreshRatings goes past the client cache and the CDN copy, and becomes the cached value', async () => {
    fetchMock.mockImplementationOnce(() => json({ publicationTime: 'old', ratings: { a: 'green' } }));
    await data.loadRatings();
    fetchMock.mockImplementationOnce(() => json({ publicationTime: 'new', ratings: { a: 'red' } }));
    const fresh = await data.refreshRatings('new');
    expect(fresh.ratings.a).toBe('red');
    const url = String(fetchMock.mock.calls[1][0]);
    expect(url.startsWith('/api/ratings?fresh=')).toBe(true);
    expect(decodeURIComponent(url)).toContain('new~');
    // Within the TTL the hook's plain loader now gets the refreshed value, without another request.
    expect((await data.loadRatings()).publicationTime).toBe('new');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('refreshBulletin keeps the language and adds the cache-busting query', async () => {
    fetchMock.mockImplementation(() => json({ publicationTime: 'p' }));
    await data.refreshBulletin('en', 'p');
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toMatch(/^\/api\/bulletin\?lang=en&fresh=/);
  });

  it('a failed forced refresh is not cached and does not leave an unhandled rejection', async () => {
    fetchMock.mockImplementationOnce(() => json({}, 502));
    const p = data.refreshRatings('x');
    await expect(p).rejects.toThrow();
    fetchMock.mockImplementationOnce(() => json({ publicationTime: 'y', ratings: {} }));
    expect((await data.loadRatings()).publicationTime).toBe('y');
  });

  it('freshQuery changes once a minute so clients refreshing together share one CDN copy', () => {
    const t = Date.UTC(2026, 11, 9, 16, 1, 5);
    expect(data.freshQuery('p', t)).toBe(data.freshQuery('p', t + 30_000));
    expect(data.freshQuery('p', t)).not.toBe(data.freshQuery('p', t + 60_000));
  });
});

describe('liveMismatch', () => {
  it('is null when ratings and bulletin come from the same publication or one is missing', () => {
    expect(data.liveMismatch('2026-12-09T16:00:00Z', '2026-12-09T16:00:00Z')).toBeNull();
    expect(data.liveMismatch(null, '2026-12-09T16:00:00Z')).toBeNull();
    expect(data.liveMismatch('2026-12-09T16:00:00Z', undefined)).toBeNull();
  });

  it('names the side that is behind', () => {
    expect(data.liveMismatch('2026-12-09T16:00:00Z', '2026-12-09T07:00:00Z')).toBe('ratings');
    expect(data.liveMismatch('2026-12-09T07:00:00Z', '2026-12-09T16:00:00Z')).toBe('bulletin');
  });

  it('treats unparseable times as ratings behind (the bulletin is what the user reads)', () => {
    expect(data.liveMismatch('garbage', '2026-12-09T16:00:00Z')).toBe('ratings');
  });
});

describe('geocode (place search)', () => {
  it('tells "busy" and "unavailable" apart from "nothing matched"', async () => {
    const place = { label: 'Zermatt', lat: 46.02, lon: 7.75, kind: 'place' };
    fetchMock.mockImplementationOnce(() => json({ results: [place] }));
    await expect(data.geocode('Zermatt')).resolves.toEqual({ results: [place], failed: null });
    fetchMock.mockImplementationOnce(() => json({ results: [] }));
    await expect(data.geocode('Nowhere')).resolves.toEqual({ results: [], failed: null });
    fetchMock.mockImplementationOnce(() => json({ error: 'Too many place searches', results: [] }, 429));
    await expect(data.geocode('Zermatt')).resolves.toEqual({ results: [], failed: 'busy' });
    fetchMock.mockImplementationOnce(() => json({ error: 'Place search unavailable', results: [] }, 502));
    await expect(data.geocode('Zermatt')).resolves.toEqual({ results: [], failed: 'unavailable' });
    fetchMock.mockImplementationOnce(() => Promise.reject(new TypeError('offline')));
    await expect(data.geocode('Zermatt')).resolves.toEqual({ results: [], failed: 'unavailable' });
    fetchMock.mockImplementationOnce(() => json({ error: 'q too long', results: [] }, 400));
    await expect(data.geocode('x'.repeat(90))).resolves.toEqual({ results: [], failed: null });
    await expect(data.geocode('x')).resolves.toEqual({ results: [], failed: null });
    expect(fetchMock).toHaveBeenCalledTimes(6);
  });
});
