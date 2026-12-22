/**
 * Session for "My tours" (my-tours-auth.ts).
 *   GET    → MyToursStatus
 *   POST   { password } → signs in (cookie, 30 days)
 *   DELETE → signs out
 * Guessing is limited per address and in total. The counters are per server instance, so the password's length is the
 * real protection.
 */
import type { NextRequest } from 'next/server';
import type { MyToursStatus } from '@/lib/types';
import {
  NO_STORE,
  RateLimiter,
  clientIp,
  isJsonContentType,
  isSameSiteRequest,
  jsonError,
  jsonResponse,
  readBodyCapped,
} from '@/lib/server/http';
import { clearedCookie, hasSession, isPassword, sessionCookie, setup } from '@/lib/server/my-tours-auth';

export const dynamic = 'force-dynamic';

const perIp = new RateLimiter({ limit: 5, windowMs: 15 * 60_000, maxKeys: 5000 });
const overall = new RateLimiter({ limit: 30, windowMs: 60 * 60_000 });

function withCookie(status: MyToursStatus, cookie: string): Response {
  const res = jsonResponse(status, NO_STORE);
  res.headers.set('Set-Cookie', cookie);
  return res;
}

export async function GET(request: NextRequest) {
  const status: MyToursStatus = { setup: setup(), signedIn: await hasSession(request.headers) };
  return jsonResponse(status, NO_STORE);
}

export async function POST(request: NextRequest) {
  if (setup() !== 'ready') return jsonError(503, 'My tours is not set up');
  if (!isSameSiteRequest(request.headers)) return jsonError(403, 'Cross-site requests are not allowed');
  if (!isJsonContentType(request.headers)) return jsonError(415, 'Send JSON');
  for (const limit of [perIp.take(clientIp(request.headers)), overall.take('all')])
    if (!limit.ok) return jsonError(429, 'Too many tries', { retryAfter: limit.retryAfterSec });
  const body = await readBodyCapped(request, 2048);
  if (!body.ok) return jsonError(body.status, 'Bad request');
  let password: unknown;
  try {
    password = (JSON.parse(body.text) as { password?: unknown } | null)?.password;
  } catch {
    /* handled below */
  }
  if (typeof password !== 'string' || !password) return jsonError(400, 'Password missing');
  if (!(await isPassword(password))) return jsonError(401, 'Wrong password');
  return withCookie({ setup: 'ready', signedIn: true }, await sessionCookie());
}

export async function DELETE(request: NextRequest) {
  if (!isSameSiteRequest(request.headers)) return jsonError(403, 'Cross-site requests are not allowed');
  return withCookie({ setup: setup(), signedIn: false }, clearedCookie());
}
