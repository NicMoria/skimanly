/**
 * "My tours": the owner's Garmin ski tours behind a password (/api/my-tours). Garmin is replaced by a stand-in that
 * answers in the shape of Garmin's published API description.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import { matchSummit, toMyTour } from '@/lib/server/garmin';
import type { MyToursPage } from '@/lib/types';

const PASSWORD = 'correct horse battery';
const KEY = 'garmin-test-key';
const SITE = 'https://www.skimanly.com';

const jwt = (expSec: number, id = 'a') => `h.${Buffer.from(JSON.stringify({ exp: expSec, id })).toString('base64url')}.s`;
const inHours = (h: number) => Math.floor(Date.now() / 1000) + h * 3600;

const activity = (over: Record<string, unknown> = {}) => ({
  activityId: 111,
  activityName: 'Morgentour',
  startTimeLocal: '2026-12-12 08:05:00',
  activityType: { typeId: 1, typeKey: 'backcountry_skiing' },
  distance: 16250.4,
  duration: 18_000,
  elevationGain: 1140.6,
  maxElevation: 3244,
  startLatitude: 46.36958,
  startLongitude: 7.33904,
  ownerFullName: 'Private Person',
  averageHR: 140,
  ...over,
});

/** Stand-in for Garmin: records the calls; `activities` is the whole list, newest first. */
let calls: { url: URL; auth: string | null; method: string }[] = [];
let activities: unknown[] = [];
let tokenAnswer: () => Response;
let listAnswer: ((url: URL) => Response) | null;

beforeEach(() => {
  vi.resetModules();
  calls = [];
  activities = [activity()];
  tokenAnswer = () => new Response(jwt(inHours(24)));
  listAnswer = null;
  vi.stubEnv('GARMIN_PERSONAL_API_KEY', KEY);
  vi.stubEnv('MY_TOURS_PASSWORD', PASSWORD);
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    calls.push({ url, auth: new Headers(init.headers).get('authorization'), method: init.method ?? 'GET' });
    if (url.pathname.endsWith('/token')) return tokenAnswer();
    if (listAnswer) return listAnswer(url);
    const start = Number(url.searchParams.get('start'));
    return Response.json(activities.slice(start, start + Number(url.searchParams.get('limit'))));
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const session = () => import('@/app/api/my-tours/session/route');
const tours = () => import('@/app/api/my-tours/route');

function req(path: string, method: string, opts: { body?: unknown; cookie?: string; headers?: Record<string, string> } = {}): NextRequest {
  return new Request(`${SITE}${path}`, {
    method,
    headers: {
      host: 'www.skimanly.com',
      ...(method === 'GET' ? {} : { origin: SITE, 'content-type': 'application/json' }),
      'x-forwarded-for': '198.51.100.7',
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
      ...opts.headers,
    },
    ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
  }) as unknown as NextRequest;
}
const signIn = async (password: unknown = PASSWORD, headers?: Record<string, string>) =>
  (await session()).POST(req('/api/my-tours/session', 'POST', { body: { password }, headers }));
const cookieOf = (res: Response) => (res.headers.get('set-cookie') ?? '').split(';')[0];
const list = async (cookie?: string, query = '') => (await tours()).GET(req(`/api/my-tours${query}`, 'GET', { cookie }));
const status = async (cookie?: string) => (await (await session()).GET(req('/api/my-tours/session', 'GET', { cookie }))).json();

describe('off by default', () => {
  it.each<[string, Record<string, string>, string]>([
    ['no key', { GARMIN_PERSONAL_API_KEY: '' }, 'missing'],
    ['no password', { MY_TOURS_PASSWORD: '' }, 'missing'],
    ['a password under 12 characters', { MY_TOURS_PASSWORD: 'short-one' }, 'weak'],
  ])('with %s nobody gets in, and Garmin is never called', async (_, env, setup) => {
    const cookie = cookieOf(await signIn());
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
    expect(await status(cookie)).toEqual({ setup, signedIn: false });
    expect((await signIn(env.MY_TOURS_PASSWORD ?? PASSWORD)).status).toBe(503);
    expect((await list(cookie)).status).toBe(503);
    expect(calls).toEqual([]);
  });
});

describe('password', () => {
  it('lets the right password in, with a cookie scripts and other sites cannot use', async () => {
    const res = await signIn();
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toMatch(/^my-tours=[^;]+; Path=\/api\/my-tours; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict$/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await status(cookieOf(res))).toEqual({ setup: 'ready', signedIn: true });
  });

  it.each([['wrong'], [''], [PASSWORD + ' '], [null], [{ a: 1 }], ['x'.repeat(5000)]])('refuses %j', async (password) => {
    const res = await signIn(password);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.headers.get('set-cookie')).toBeNull();
  });

  it('stops guessing: after 5 tries even the right password has to wait', async () => {
    for (let i = 0; i < 5; i++) expect((await signIn('wrong password ' + i)).status).toBe(401);
    expect((await signIn()).status).toBe(429);
  });

  it('stops guessing from many addresses at once', async () => {
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await signIn('wrong password', { 'x-forwarded-for': `203.0.113.${i}` })).status;
    expect(last).toBe(429);
  });

  it('refuses other sites', async () => {
    expect((await signIn(PASSWORD, { origin: 'https://evil.example' })).status).toBe(403);
  });

  it('signs out', async () => {
    const res = await (await session()).DELETE(req('/api/my-tours/session', 'DELETE'));
    expect(res.headers.get('set-cookie')).toMatch(/^my-tours=; Path=\/api\/my-tours; Max-Age=0;/);
  });
});

describe('the list needs a valid session', () => {
  it('refuses a missing, changed or made-up cookie without calling Garmin', async () => {
    const good = cookieOf(await signIn());
    const [exp, mac] = good.slice('my-tours='.length).split('.');
    for (const bad of [undefined, 'my-tours=', 'my-tours=1.x', `my-tours=${Number(exp) + 1}.${mac}`, `my-tours=${exp}.`, `${good}0`])
      expect((await list(bad)).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it('ends after 30 days, and when the password changes', async () => {
    const cookie = cookieOf(await signIn());
    expect((await list(cookie)).status).toBe(200);
    vi.stubEnv('MY_TOURS_PASSWORD', 'another long password');
    expect((await list(cookie)).status).toBe(401);
    vi.stubEnv('MY_TOURS_PASSWORD', PASSWORD);
    vi.useFakeTimers({ now: Date.now() + 31 * 86_400_000, toFake: ['Date'] });
    expect((await list(cookie)).status).toBe(401);
  });
});

describe('the list', () => {
  const page = async (query = ''): Promise<MyToursPage> => (await list(cookieOf(await signIn()), query)).json();

  it('gives only what the page shows, and never the key or the owner’s name', async () => {
    const res = await list(cookieOf(await signIn()));
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      tours: [
        {
          id: '111', name: 'Morgentour', date: '2026-12-12', km: 16.3, gain: 1141, minutes: 300, top: 3244,
          match: { id: 'st-2979', name: 'Wildhorn' },
        },
      ],
      next: null,
    });
    for (const secret of [KEY, PASSWORD, 'Private Person']) expect(text).not.toContain(secret);
  });

  it('asks Garmin the way its documentation says: key → token, then the list with the token', async () => {
    await page();
    expect(calls.map((c) => `${c.method} ${c.url.origin}${c.url.pathname}`)).toEqual([
      'POST https://personal.connectapi.garmin.com/personalapitoken-service/personal-api/personal-api-key/token',
      'GET https://personal.connectapi.garmin.com/activitylist-service/activities/search/activities',
    ]);
    expect(calls[0].auth).toBe(`ApiKey ${KEY}`);
    expect(calls[1].auth).toMatch(/^Bearer h\./);
    expect(Object.fromEntries(calls[1].url.searchParams)).toEqual({ start: '0', limit: '50', minElevation: '200' });
  });

  it('reuses the token for a day and renews it in time', async () => {
    const cookie = cookieOf(await signIn());
    await list(cookie);
    await list(cookie);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    vi.useFakeTimers({ now: Date.now() + 23.5 * 3_600_000, toFake: ['Date'] });
    await list(cookie);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(2);
  });

  it('gets a new token once when Garmin no longer accepts the old one', async () => {
    const cookie = cookieOf(await signIn());
    let n = 0;
    listAnswer = () => (n++ === 0 ? new Response('', { status: 401 }) : Response.json([activity()]));
    expect((await list(cookie)).status).toBe(200);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(2);
  });

  it('keeps looking through other sports until it has ski tours, and says where to go on', async () => {
    const runs = Array.from({ length: 60 }, (_, i) => activity({ activityId: 1000 + i, activityType: { typeKey: 'trail_running' } }));
    activities = [...runs, activity()];
    const first = await page();
    expect(first.tours.map((t) => t.id)).toEqual(['111']);
    expect(first.next).toBeNull();
    activities = Array.from({ length: 120 }, (_, i) => activity({ activityId: i + 1 }));
    const a = await page();
    expect(a.tours).toHaveLength(50);
    expect(a.next).toBe(50);
    expect((await page('?start=100')).next).toBeNull();
  });

  it('stops after 4 requests when there is nothing to find', async () => {
    activities = Array.from({ length: 1000 }, (_, i) => activity({ activityId: i + 1, activityType: { typeKey: 'cycling' } }));
    expect(await page()).toEqual({ tours: [], next: 200 });
    expect(calls.filter((c) => c.method === 'GET')).toHaveLength(4);
  });

  it.each([['-50'], ['1.5'], ['abc'], ['99999999']])('refuses start=%s', async (start) => {
    expect((await list(cookieOf(await signIn()), `?start=${start}`)).status).toBe(400);
  });

  it.each([
    ['a refused key', 401, 'key'],
    ['too many requests', 429, 'busy'],
    ['a Garmin outage', 503, 'down'],
  ])('says what is wrong with %s', async (_, code, reason) => {
    tokenAnswer = () => new Response('', { status: code });
    const res = await list(cookieOf(await signIn()));
    expect(res.status).toBe(502);
    expect(await res.json()).toMatchObject({ reason });
  });

  it('treats an answer that is not a list as an outage', async () => {
    listAnswer = () => Response.json({ hello: 1 });
    expect(await (await list(cookieOf(await signIn()))).json()).toMatchObject({ reason: 'down' });
  });
});

describe('toMyTour', () => {
  const tour = (over: Record<string, unknown> = {}) => toMyTour(activity(over));

  it('takes every backcountry activity, whether or not it fits a tour in the app', () => {
    expect(tour({ activityType: { typeKey: 'backcountry_skiing_snowboarding_ws' }, startLatitude: 46.0 })).toMatchObject({ match: null });
  });

  it('takes other activities only in winter and only when they fit a tour', () => {
    const other = { activityType: { typeKey: 'other' } };
    expect(tour(other)).toMatchObject({ match: { id: 'st-2979' } });
    expect(tour({ ...other, startLatitude: 46.0 })).toBeNull();
    expect(tour({ ...other, startTimeLocal: '2026-07-12 08:05:00' })).toBeNull();
    for (const typeKey of ['running', 'trail_running', 'road_biking', 'cycling', 'resort_skiing', 'resort_skiing_snowboarding_ws'])
      expect(tour({ activityType: { typeKey } })).toBeNull();
  });

  it('leaves out numbers Garmin does not give, and skips broken entries', () => {
    expect(tour({ distance: null, elevationGain: undefined, duration: 'x', maxElevation: null, activityName: null })).toEqual({
      id: '111', name: 'Ski tour', date: '2026-12-12', km: null, gain: null, minutes: null, top: null, match: null,
    });
    for (const bad of [null, 5, {}, { activityId: 'x' }]) expect(toMyTour(bad)).toBeNull();
    expect(tour({ startTimeLocal: 'yesterday' })).toBeNull();
  });
});

describe('matchSummit', () => {
  it('names a summit only when exactly one fits the start and the highest point', () => {
    expect(matchSummit(46.36958, 7.33904, 3244)).toEqual({ id: 'st-2979', name: 'Wildhorn' });
    expect(matchSummit(46.36958, 7.33904, 2900)).toBeNull(); // turned around
    expect(matchSummit(46.6148, 7.69813, 1980)).toBeNull(); // Standflue or Wätterlatte
    expect(matchSummit(0, 0, 3244)).toBeNull();
  });
});
