'use client';

import { ChevronLeft, ExternalLink, Mountain } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { STORAGE_KEYS, writeStore } from '@/lib/storage';
import type { GarminFailure, MyTour, MyToursPage, MyToursStatus } from '@/lib/types';
import { Quiet, RetryButton, SkeletonLine, Spinner } from './ui';

const BUTTON =
  'flex h-12 w-full items-center justify-center gap-2 rounded-full bg-slate-900 text-[16px] font-semibold text-white hover:bg-slate-800 disabled:opacity-40';

// ─────────────────────────── texts ───────────────────────────

export function fmtMinutes(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${String(m).padStart(2, '0')}` : `${h} h`;
}

const DAY = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const fmtDay = (date: string) => DAY.format(new Date(`${date}T00:00:00Z`)).replace(',', '');

export function signInError(status: number, retryAfterSec?: number): string {
  if (status === 401) return 'Wrong password.';
  if (status === 429) {
    const min = Math.max(1, Math.ceil((retryAfterSec ?? 900) / 60));
    return `Too many tries. Try again in ${min} ${min === 1 ? 'minute' : 'minutes'}.`;
  }
  return 'That didn’t work. Try again.';
}

export function listError(reason: GarminFailure | undefined): string {
  if (reason === 'key') return 'Garmin refused the key. It has probably expired: create a new one and replace it in Vercel.';
  if (reason === 'busy') return 'Garmin is limiting requests. Try again in a few minutes.';
  return 'Garmin didn’t answer.';
}

// ─────────────────────────── page ───────────────────────────

type View = 'loading' | 'offline' | 'signin' | 'list' | 'missing' | 'weak';

/** The owner's own ski tours from Garmin Connect, behind a password. Nobody else can see them. */
export default function MyTours() {
  const [view, setView] = useState<View>('loading');

  const check = useCallback(async () => {
    setView('loading');
    try {
      const res = await fetch('/api/my-tours/session', { cache: 'no-store' });
      const s = (await res.json()) as MyToursStatus;
      if (!res.ok) throw new Error();
      setView(s.setup !== 'ready' ? s.setup : s.signedIn ? 'list' : 'signin');
    } catch {
      setView('offline');
    }
  }, []);
  useEffect(() => void check(), [check]);

  // Tells the app to ask the server for the login when it starts. It opens nothing by itself.
  useEffect(() => {
    if (view === 'list') writeStore(STORAGE_KEYS.myTours, true);
  }, [view]);

  const signOut = async () => {
    const res = await fetch('/api/my-tours/session', { method: 'DELETE' }).catch(() => null);
    if (!res?.ok) return;
    writeStore(STORAGE_KEYS.myTours, false);
    setView('signin');
  };

  return (
    <main
      className="mx-auto min-h-full max-w-xl px-4"
      style={{ paddingTop: 'calc(var(--safe-top) + 8px)', paddingBottom: 'calc(var(--safe-bottom) + 24px)' }}
    >
      <div className="flex h-11 items-center justify-between">
        {/* A full page load on purpose: the map starts fresh, with its intro. */}
        <a href="/" className="-ml-2 inline-flex h-11 items-center gap-0.5 pr-3 text-[15px] font-medium text-sky-700">
          <ChevronLeft size={20} aria-hidden /> Map
        </a>
        {view === 'list' ? (
          <button type="button" onClick={signOut} className="h-11 px-2 text-[15px] font-medium text-slate-600">
            Log out
          </button>
        ) : null}
      </div>
      <h1 className="mb-4 mt-2 text-[28px] font-semibold tracking-[-0.02em]">My tours</h1>
      {view === 'loading' ? <Loading /> : null}
      {view === 'offline' ? <Quiet action={<RetryButton onClick={check} />}>The page didn’t load.</Quiet> : null}
      {view === 'signin' ? <SignIn onDone={() => setView('list')} /> : null}
      {view === 'list' ? <List onSignedOut={() => setView('signin')} /> : null}
      {view === 'missing' || view === 'weak' ? <SetupSteps setup={view} /> : null}
    </main>
  );
}

function Loading() {
  return (
    <div className="space-y-3" role="status" aria-label="Loading">
      {[0, 1, 2].map((i) => (
        <SkeletonLine key={i} className="h-[112px] w-full rounded-3xl" />
      ))}
    </div>
  );
}

function SignIn({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/my-tours/session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (res.ok) return onDone();
      const body = (await res.json().catch(() => ({}))) as { retryAfter?: number };
      setError(signInError(res.status, body.retryAfter));
    } catch {
      setError(signInError(0));
    }
    setBusy(false);
  };

  return (
    <form onSubmit={submit} className="space-y-3 rounded-3xl bg-white p-5 ring-1 ring-slate-900/[0.06]">
      <p className="text-[15px] text-slate-600">Log in to see your Garmin tours and to send routes to your watch.</p>
      {/* For password managers: they save a password together with a user name. */}
      <input type="text" name="username" autoComplete="username" value="my-tours" readOnly hidden />
      <label className="block">
        <span className="mb-1.5 block text-[14px] font-medium text-slate-700">Password</span>
        <input
          type="password"
          name="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-invalid={!!error}
          aria-describedby="signin-error"
          className="h-12 w-full rounded-2xl bg-slate-900/[0.05] px-4 text-[16px] outline-none focus:bg-white focus:ring-2 focus:ring-sky-600/40"
        />
      </label>
      <p id="signin-error" role="alert" className="text-[14px] text-rose-700 empty:hidden">
        {error}
      </p>
      <button type="submit" disabled={busy || !password} className={BUTTON}>
        {busy ? <Spinner size={18} /> : null} Log in
      </button>
    </form>
  );
}

function List({ onSignedOut }: { onSignedOut: () => void }) {
  const [tours, setTours] = useState<MyTour[]>([]);
  const [next, setNext] = useState<number | null>(0);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');

  const load = useCallback(
    async (start: number) => {
      setState('loading');
      try {
        const res = await fetch(`/api/my-tours?start=${start}`, { cache: 'no-store' });
        if (res.status === 401) return onSignedOut();
        const body = await res.json();
        if (!res.ok) {
          setError(listError((body as { reason?: GarminFailure }).reason));
          return setState('error');
        }
        const page = body as MyToursPage;
        // A tour recorded in the meantime shifts Garmin's list: the same one can come twice.
        setTours((prev) => (start === 0 ? page.tours : [...prev, ...page.tours.filter((t) => !prev.some((p) => p.id === t.id))]));
        setNext(page.next);
        setState('ready');
      } catch {
        setError(listError(undefined));
        setState('error');
      }
    },
    [onSignedOut],
  );
  // Once per visit; `onSignedOut` is a new function on every render of the page.
  useEffect(() => void load(0), []);

  return (
    <div className="space-y-3">
      <ul className="space-y-3">
        {tours.map((t) => (
          <li key={t.id}>
            <MyTourRow tour={t} />
          </li>
        ))}
      </ul>
      {state === 'loading' ? <Loading /> : null}
      {state === 'error' ? <Quiet action={<RetryButton onClick={() => load(next ?? 0)} />}>{error}</Quiet> : null}
      {state === 'ready' && !tours.length ? (
        <Quiet>{next === null ? 'No ski tours in Garmin Connect yet.' : 'No ski tours among your latest activities.'}</Quiet>
      ) : null}
      {state === 'ready' && next !== null ? (
        <button type="button" onClick={() => load(next)} className="h-12 w-full rounded-full bg-white text-[15px] font-medium text-slate-800 ring-1 ring-slate-900/[0.08]">
          Show older
        </button>
      ) : null}
      {state === 'ready' && tours.length ? <p className="px-1 pt-1 text-[13px] text-slate-500">From Garmin Connect. Only you can see this page.</p> : null}
    </div>
  );
}

export function MyTourRow({ tour: t }: { tour: MyTour }) {
  const facts = [
    t.gain !== null && `${t.gain} m up`,
    t.km !== null && `${t.km} km`,
    t.minutes !== null && fmtMinutes(t.minutes),
    t.top !== null && `top ${t.top} m`,
  ].filter(Boolean);
  return (
    <article className="rounded-3xl bg-white px-5 pb-2 pt-4 ring-1 ring-slate-900/[0.06]">
      <p className="text-[13px] text-slate-500">{fmtDay(t.date)}</p>
      <h2 className="mt-0.5 break-words text-[17px] font-semibold tracking-[-0.01em] text-slate-900">{t.name}</h2>
      {facts.length ? <p className="tabular mt-1 text-[14px] text-slate-600">{facts.join(' · ')}</p> : null}
      <div className="mt-1 flex flex-wrap items-center gap-x-5">
        {t.match ? (
          <a href={`/?tour=${encodeURIComponent(t.match.id)}`} className="inline-flex h-11 items-center gap-1.5 text-[14px] font-medium text-sky-700">
            <Mountain size={16} aria-hidden /> Probably {t.match.name}
          </a>
        ) : null}
        <a
          href={`https://connect.garmin.com/app/activity/${encodeURIComponent(t.id)}`}
          target="_blank"
          rel="noreferrer"
          className="inline-flex h-11 items-center gap-1.5 text-[14px] font-medium text-sky-700"
        >
          Garmin <ExternalLink size={14} aria-hidden />
        </a>
      </div>
    </article>
  );
}

export function SetupSteps({ setup }: { setup: 'missing' | 'weak' }) {
  const code = 'inline-block whitespace-nowrap rounded-md bg-slate-900/[0.06] px-1.5 py-0.5 font-mono text-[13px] text-slate-900';
  return (
    <div className="space-y-3 rounded-3xl bg-white p-5 text-[15px] leading-relaxed text-slate-700 ring-1 ring-slate-900/[0.06]">
      {setup === 'weak' ? (
        <p>
          The password is too short. Set <code className={code}>MY_TOURS_PASSWORD</code> in Vercel to at least 12 characters and
          redeploy.
        </p>
      ) : (
        <>
          <p>This page isn’t set up yet. For the owner of this site:</p>
          <ol className="list-decimal space-y-2 pl-5">
            <li>
              Create a key in{' '}
              <a href="https://connect.garmin.com/app/settings/personalApiToken" target="_blank" rel="noreferrer" className="font-medium text-sky-700">
                Garmin Connect
              </a>
              . It is shown only once.
            </li>
            <li>
              In Vercel, open Settings, Environment Variables. Add the key as <code className={code}>GARMIN_PERSONAL_API_KEY</code>.
            </li>
            <li>
              Add a password of at least 12 characters as <code className={code}>MY_TOURS_PASSWORD</code>. Not your Garmin password.
            </li>
            <li>Redeploy, then open this page again.</li>
          </ol>
        </>
      )}
    </div>
  );
}
