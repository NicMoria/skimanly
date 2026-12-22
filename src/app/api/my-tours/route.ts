/**
 * GET /api/my-tours?start=0 → MyToursPage: the owner's Garmin ski tours. Needs the session cookie from
 * /api/my-tours/session. Private: never cached, and off unless a key and a password are set (my-tours-auth.ts).
 */
import type { NextRequest } from 'next/server';
import { GarminError, myTours } from '@/lib/server/garmin';
import { NO_STORE, jsonError, jsonResponse } from '@/lib/server/http';
import { garminKey, hasSession, setup } from '@/lib/server/my-tours-auth';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  if (setup() !== 'ready') return jsonError(503, 'My tours is not set up');
  if (!(await hasSession(request.headers))) return jsonError(401, 'Sign in first');
  const start = new URL(request.url).searchParams.get('start') ?? '0';
  if (!/^\d{1,6}$/.test(start)) return jsonError(400, 'start must be a whole number');
  try {
    return jsonResponse(await myTours(garminKey(), Number(start)), NO_STORE);
  } catch (err) {
    if (err instanceof GarminError) return jsonError(502, err.message, { reason: err.reason });
    throw err;
  }
}
