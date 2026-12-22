/**
 * Password for "My tours" (one owner, one password, no accounts). Off unless GARMIN_PERSONAL_API_KEY and a
 * MY_TOURS_PASSWORD of at least 12 characters are set. Garmin's terms: the key is for its owner only, so nothing from
 * Garmin may be reachable without this.
 *
 * The session is a signed expiry time in an HttpOnly cookie. The signing key is derived from the password, so changing
 * the password signs every device out.
 */
import { createHmac, scrypt, timingSafeEqual } from 'node:crypto';
import type { MyToursStatus } from '@/lib/types';

export const COOKIE = 'my-tours';
const COOKIE_PATH = '/api/my-tours';
const SESSION_SEC = 30 * 86_400;
const MIN_PASSWORD = 12;

const password = () => process.env.MY_TOURS_PASSWORD?.trim() ?? '';
export const garminKey = () => process.env.GARMIN_PERSONAL_API_KEY?.trim() ?? '';

export function setup(): MyToursStatus['setup'] {
  if (!garminKey() || !password()) return 'missing';
  return password().length < MIN_PASSWORD ? 'weak' : 'ready';
}

const derive = (text: string) =>
  new Promise<Buffer>((resolve, reject) => scrypt(text, 'shredtopia-my-tours', 32, (err, key) => (err ? reject(err) : resolve(key))));

let secret: { password: string; key: Promise<Buffer> } | null = null;
function signingKey(): Promise<Buffer> {
  if (secret?.password !== password()) secret = { password: password(), key: derive(password()) };
  return secret.key;
}

export async function isPassword(candidate: string): Promise<boolean> {
  return setup() === 'ready' && timingSafeEqual(await derive(candidate), await signingKey());
}

const sign = async (exp: number) => createHmac('sha256', await signingKey()).update(String(exp)).digest('base64url');

const cookie = (value: string, maxAge: number) =>
  `${COOKIE}=${value}; Path=${COOKIE_PATH}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;

/** Set-Cookie value for a new session. */
export async function sessionCookie(now = Date.now()): Promise<string> {
  const exp = Math.floor(now / 1000) + SESSION_SEC;
  return cookie(`${exp}.${await sign(exp)}`, SESSION_SEC);
}

export const clearedCookie = () => cookie('', 0);

export async function hasSession(headers: Headers, now = Date.now()): Promise<boolean> {
  if (setup() !== 'ready') return false;
  const m = /(?:^|;\s*)my-tours=(\d{1,12})\.([\w-]+)(?:;|$)/.exec(headers.get('cookie') ?? '');
  if (!m || Number(m[1]) * 1000 <= now) return false;
  const given = Buffer.from(m[2]);
  const expected = Buffer.from(await sign(Number(m[1])));
  return given.length === expected.length && timingSafeEqual(given, expected);
}
