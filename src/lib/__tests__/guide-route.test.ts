import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';

// Every request here is rejected before the Anthropic call; GUIDE_ENABLED + the dummy key only switch the route on.
const prevKey = process.env.ANTHROPIC_API_KEY;
const prevEnabled = process.env.GUIDE_ENABLED;
const restore = (name: string, v: string | undefined) => {
  if (v === undefined) delete process.env[name];
  else process.env[name] = v;
};
beforeAll(() => {
  process.env.ANTHROPIC_API_KEY = 'test-key-not-used';
  process.env.GUIDE_ENABLED = '1';
});
afterAll(() => {
  restore('ANTHROPIC_API_KEY', prevKey);
  restore('GUIDE_ENABLED', prevEnabled);
});

const load = () => import('@/app/api/guide/route');

describe('AI guide off switch', () => {
  it('is off without GUIDE_ENABLED=1, even with a key: hidden in the app, POST refused', async () => {
    const { GET, POST } = await load();
    for (const off of [undefined, '', '0', 'true']) {
      restore('GUIDE_ENABLED', off);
      expect(await (await GET()).json()).toMatchObject({ available: false });
      const res = await POST(post({ headers: { 'x-forwarded-for': '198.51.100.250' } }));
      expect(res.status).toBe(503);
    }
    process.env.GUIDE_ENABLED = '1';
    expect(await (await GET()).json()).toMatchObject({ available: true });
  });
});

function post(init: { headers?: Record<string, string>; body?: BodyInit | null; duplex?: boolean } = {}): NextRequest {
  const r = new Request('https://skimanly.com/api/guide', {
    method: 'POST',
    headers: { host: 'skimanly.com', origin: 'https://skimanly.com', 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.1', ...init.headers },
    body: init.body === undefined ? '{}' : init.body,
    ...(init.duplex ? { duplex: 'half' } : {}),
  } as RequestInit);
  return r as unknown as NextRequest;
}

describe('POST /api/guide guards', () => {
  it('keeps GET working', async () => {
    const { GET } = await load();
    const res = await GET();
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ available: true });
  });

  it('rejects non-JSON bodies (no simple cross-site requests)', async () => {
    const { POST } = await load();
    const res = await POST(post({ headers: { 'content-type': 'text/plain;charset=UTF-8', 'x-forwarded-for': '198.51.100.2' } }));
    expect(res.status).toBe(415);
  });

  it('rejects other origins', async () => {
    const { POST } = await load();
    expect((await POST(post({ headers: { origin: 'https://evil.example', 'x-forwarded-for': '198.51.100.3' } }))).status).toBe(403);
    const noOrigin = post({ headers: { 'x-forwarded-for': '198.51.100.3' } });
    noOrigin.headers.delete('origin');
    expect((await POST(noOrigin)).status).toBe(403);
  });

  it('stops a chunked body over 30 KB without reading it all', async () => {
    const { POST } = await load();
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        c.enqueue(new Uint8Array(16 * 1024).fill(0x20));
        if (pulled > 10_000) c.close();
      },
    });
    const res = await POST(post({ body, duplex: true, headers: { 'x-forwarded-for': '198.51.100.4' } }));
    expect(res.status).toBe(413);
    expect(pulled).toBeLessThan(10);
  });

  it('rejects a declared Content-Length over the cap up front', async () => {
    const { POST } = await load();
    const res = await POST(post({ headers: { 'content-length': String(64 * 1024), 'x-forwarded-for': '198.51.100.5' } }));
    expect(res.status).toBe(413);
  });

  it('limits each IP and says when to come back', async () => {
    const { POST } = await load();
    const statuses: number[] = [];
    for (let i = 0; i < 9; i++) {
      const res = await POST(post({ body: 'not json', headers: { 'x-forwarded-for': '198.51.100.9' } }));
      statuses.push(res.status);
      if (res.status === 429) {
        expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
        expect((await res.json()).error).toMatch(/Try again in \d+ min/);
      }
    }
    expect(statuses.slice(0, 8)).toEqual(new Array(8).fill(400));
    expect(statuses[8]).toBe(429);
    // Another client is not affected.
    expect((await POST(post({ body: 'not json', headers: { 'x-forwarded-for': '198.51.100.10' } }))).status).toBe(400);
  });

  it('never reaches Claude for invalid bodies', async () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const { POST } = await load();
    expect((await POST(post({ body: '{"tour":{"name":"x"}}', headers: { 'x-forwarded-for': '198.51.100.11' } }))).status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
