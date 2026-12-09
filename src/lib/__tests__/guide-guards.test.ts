import { describe, expect, it } from 'vitest';
import { DailyCap, RateLimiter, clientIp, isJsonContentType, isSameSiteRequest, readBodyCapped } from '@/lib/server/http';

const h = (o: Record<string, string>) => new Headers(o);

function chunkedRequest(chunks: string[]): Request {
  const enc = new TextEncoder();
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(c) {
      if (i < chunks.length) c.enqueue(enc.encode(chunks[i++]));
      else c.close();
    },
  });
  return new Request('http://localhost/api/guide', { method: 'POST', body, duplex: 'half' } as RequestInit);
}

describe('request guards', () => {
  it('accepts only JSON bodies', () => {
    expect(isJsonContentType(h({ 'content-type': 'application/json' }))).toBe(true);
    expect(isJsonContentType(h({ 'content-type': 'Application/JSON; charset=utf-8' }))).toBe(true);
    expect(isJsonContentType(h({ 'content-type': 'text/plain;charset=UTF-8' }))).toBe(false);
    expect(isJsonContentType(h({}))).toBe(false);
  });

  it('allows the app’s own origins only', () => {
    const host = { host: 'skitour-abc.vercel.app' };
    expect(isSameSiteRequest(h({ ...host, origin: 'https://skitour-abc.vercel.app' }))).toBe(true);
    expect(isSameSiteRequest(h({ host: 'example.ch', origin: 'https://example.ch' }))).toBe(true);
    expect(isSameSiteRequest(h({ host: 'x', origin: 'https://skimanly.com' }))).toBe(true);
    expect(isSameSiteRequest(h({ host: 'x', origin: 'https://www.skimanly.com' }))).toBe(true);
    expect(isSameSiteRequest(h({ host: 'x', origin: 'https://preview-1.vercel.app' }))).toBe(true);
    expect(isSameSiteRequest(h({ host: 'x', origin: 'http://localhost:3000' }))).toBe(true);
    expect(isSameSiteRequest(h({ host: 'x', referer: 'https://skimanly.com/?tour=1' }))).toBe(true);
    expect(isSameSiteRequest(h({ host: 'x', origin: 'https://evil.example' }))).toBe(false);
    expect(isSameSiteRequest(h({ host: 'x', origin: 'https://skimanly.com.evil.example' }))).toBe(false);
    expect(isSameSiteRequest(h({ host: 'x', origin: 'https://vercel.app.evil.example' }))).toBe(false);
    expect(isSameSiteRequest(h({ host: 'x', origin: 'null' }))).toBe(false);
    expect(isSameSiteRequest(h({ host: 'x' }))).toBe(false);
    // Origin wins over a matching Referer.
    expect(isSameSiteRequest(h({ host: 'x', origin: 'https://evil.example', referer: 'https://skimanly.com/' }))).toBe(false);
  });

  it('keys clients by IP, IPv6 by /64', () => {
    expect(clientIp(h({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }))).toBe('203.0.113.7');
    expect(clientIp(h({ 'x-real-ip': '203.0.113.8' }))).toBe('203.0.113.8');
    expect(clientIp(h({ 'x-forwarded-for': '::ffff:203.0.113.9' }))).toBe('203.0.113.9');
    expect(clientIp(h({ 'x-forwarded-for': '2001:db8:1:2:aaaa::1' }))).toBe('2001:db8:1:2::/64');
    expect(clientIp(h({ 'x-forwarded-for': '2001:0db8:0001:0002:bbbb:cccc:dddd:eeee' }))).toBe('2001:db8:1:2::/64');
    expect(clientIp(h({ 'x-forwarded-for': '2001:db8::5' }))).toBe('2001:db8:0:0::/64');
    expect(clientIp(h({}))).toBe('unknown');
  });

  it('limits per key over a sliding window, without a boundary burst', () => {
    const rl = new RateLimiter({ limit: 3, windowMs: 60_000 });
    const t0 = 1_000_000;
    expect(rl.take('a', t0).ok).toBe(true);
    expect(rl.take('a', t0 + 1).ok).toBe(true);
    expect(rl.take('a', t0 + 59_000).ok).toBe(true);
    const no = rl.take('a', t0 + 59_500);
    expect(no).toEqual({ ok: false, retryAfterSec: 1 });
    expect(rl.take('b', t0 + 59_500).ok).toBe(true);
    // The first two hits have left the window, the third has not.
    expect(rl.take('a', t0 + 60_002).ok).toBe(true);
    expect(rl.take('a', t0 + 60_003).ok).toBe(true);
    expect(rl.take('a', t0 + 60_004).ok).toBe(false);
  });

  it('keeps the key map bounded', () => {
    const rl = new RateLimiter({ limit: 2, windowMs: 60_000, maxKeys: 100 });
    for (let i = 0; i < 1000; i++) rl.take(`ip${i}`, 1_000 + i);
    expect(rl.size).toBeLessThanOrEqual(100);
  });

  it('caps calls per UTC day', () => {
    const cap = new DailyCap();
    const d = new Date('2026-12-09T23:00:00Z');
    expect(cap.take(2, d).ok).toBe(true);
    expect(cap.take(2, d).ok).toBe(true);
    expect(cap.take(2, d)).toEqual({ ok: false, retryAfterSec: 3600 });
    expect(cap.take(2, new Date('2026-12-10T00:00:01Z')).ok).toBe(true);
  });

  it('reads bodies up to the cap and stops beyond it, whatever Content-Length says', async () => {
    expect(await readBodyCapped(chunkedRequest(['{"a":', '1}']), 30)).toEqual({ ok: true, text: '{"a":1}' });
    expect(await readBodyCapped(chunkedRequest(['x'.repeat(20), 'y'.repeat(20), 'z'.repeat(1_000_000)]), 30)).toEqual({
      ok: false,
      status: 413,
    });
    const bad = new Request('http://localhost/', { method: 'POST', body: new Uint8Array([0xff, 0xfe]) });
    expect(await readBodyCapped(bad, 30)).toEqual({ ok: false, status: 400 });
  });
});
