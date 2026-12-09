import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => vi.restoreAllMocks());

describe('GET /api/geocode', () => {
  const get = async (q: string, ip = '198.51.100.70') => {
    const { GET } = await import('@/app/api/geocode/route');
    const url = new URL(`https://skimanly.com/api/geocode?q=${encodeURIComponent(q)}`);
    const req = Object.assign(new Request(url, { headers: { 'x-forwarded-for': ip } }), { nextUrl: url });
    return GET(req as never);
  };

  it('limits GeoAdmin calls per IP; memo hits and other clients are not affected', async () => {
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => new Response(JSON.stringify({ results: [] }), { status: 200 }));
    expect((await get('x')).status).toBe(400);
    expect(spy).not.toHaveBeenCalled();

    expect((await get('place 0')).status).toBe(200);
    // The same query again is a memo hit and does not count.
    for (let i = 0; i < 5; i++) expect((await get('place 0')).status).toBe(200);
    expect(spy).toHaveBeenCalledTimes(1);

    const statuses: number[] = [];
    for (let i = 1; i <= 120; i++) statuses.push((await get(`place ${i}`)).status);
    expect(statuses.slice(0, 119).every((s) => s === 200)).toBe(true);
    const refused = await get('place 121');
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect(await refused.json()).toMatchObject({ results: [] });
    expect(spy).toHaveBeenCalledTimes(120);

    expect((await get('place 122', '198.51.100.71')).status).toBe(200);
  });
});
