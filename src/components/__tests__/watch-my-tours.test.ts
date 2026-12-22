/** Send a route to the watch (WatchSheet), and the owner's "My tours" page. */
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// Modal portals into document.body (null on the server): render its content inline.
vi.mock('../Modal', () => ({
  default: ({ children, footer }: { children?: ReactNode; footer?: ReactNode }) => createElement('div', null, children, footer),
}));

import { loadGarminStatus, mayUseGarmin } from '@/lib/garmin-session';
import type { MyTour, MyToursStatus } from '@/lib/types';
import { canShareFile, shareFile } from '@/lib/share-file';
import { GarminEntry } from '../AboutSheet';
import { TourActions } from '../TourDetailPanel';
import { MyTourRow, SetupSteps, fmtMinutes, listError, signInError } from '../MyTours';
import { WatchSteps } from '../WatchSheet';

const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const file = () => new File(['<gpx/>'], 'wildhorn.gpx', { type: 'application/gpx+xml' });

describe('sharing the route file', () => {
  it('is offered only where the browser can share this file', () => {
    expect(canShareFile(file(), {})).toBe(false); // no Web Share
    expect(canShareFile(file(), { canShare: () => false })).toBe(false); // Android Chrome: no GPX
    expect(canShareFile(file(), { canShare: (d?: ShareData) => d?.files?.length === 1 })).toBe(true);
  });

  it('closing the share sheet is not an error, a refusal is', async () => {
    const nav = (err: Error | null) => ({ share: async () => { if (err) throw err; } });
    expect(await shareFile(file(), nav(null))).toBe('shared');
    expect(await shareFile(file(), nav(new DOMException('x', 'AbortError')))).toBe('cancelled');
    expect(await shareFile(file(), nav(new DOMException('x', 'NotAllowedError')))).toBe('failed');
  });
});

describe('steps to the watch', () => {
  const steps = (canShare: boolean) => text(renderToStaticMarkup(createElement(WatchSteps, { canShare })));

  it('iPhone: share to Garmin Connect; elsewhere: download, then open with it', () => {
    expect(steps(true)).toMatch(/Share the route.*Garmin Connect/);
    expect(steps(true)).not.toMatch(/Download/);
    expect(steps(false)).toMatch(/Download the route.*Garmin Connect/);
  });

  it('both end with "Send to Device" and say how exact the line is', () => {
    for (const s of [steps(true), steps(false)]) {
      expect(s).toMatch(/Send to Device/);
      expect(s).toMatch(/10–20 m/);
    }
  });
});

describe('My tours', () => {
  const tour = (over: Partial<MyTour> = {}): MyTour => ({
    id: '111', name: 'Morgentour', date: '2026-12-12', km: 16.3, gain: 1141, minutes: 300, top: 3244,
    match: { id: 'st-2979', name: 'Wildhorn' }, ...over,
  });
  const row = (t: MyTour) => renderToStaticMarkup(createElement(MyTourRow, { tour: t }));

  it('shows date, name and numbers, and opens the matching route in the app', () => {
    const html = row(tour());
    expect(text(html)).toMatch(/Sat 12 Dec 2026.*Morgentour.*1141 m up · 16\.3 km · 5 h · top 3244 m/);
    expect(html).toContain('href="/?tour=st-2979"');
    expect(text(html)).toMatch(/Probably Wildhorn/);
    expect(html).toContain('href="https://connect.garmin.com/app/activity/111"');
  });

  it('leaves out what is unknown', () => {
    const html = row(tour({ km: null, gain: null, minutes: null, top: null, match: null }));
    expect(html).not.toMatch(/null|NaN|Probably| · /);
  });

  it('escapes names from Garmin', () => {
    expect(row(tour({ name: '<img src=x onerror=alert(1)>' }))).not.toContain('<img');
  });

  it('writes times the way people say them', () => {
    expect([45, 60, 275, 305].map(fmtMinutes)).toEqual(['45 min', '1 h', '4 h 35', '5 h 05']);
  });

  it('says what went wrong and what to do', () => {
    expect(signInError(401)).toBe('Wrong password.');
    expect(signInError(429, 840)).toBe('Too many tries. Try again in 14 minutes.');
    expect(signInError(500)).toBe('That didn’t work. Try again.');
    expect(listError('key')).toMatch(/refused the key.*expired/);
    expect(listError('busy')).toMatch(/few minutes/);
    expect(listError(undefined)).toMatch(/didn’t answer/);
  });

  it('tells the owner how to switch it on, and when the password is too short', () => {
    const steps = (setup: 'missing' | 'weak') => text(renderToStaticMarkup(createElement(SetupSteps, { setup })));
    for (const name of ['GARMIN_PERSONAL_API_KEY', 'MY_TOURS_PASSWORD', 'at least 12 characters']) expect(steps('missing')).toContain(name);
    expect(steps('weak')).toMatch(/too short.*12 characters/);
  });
});

describe('the login wall', () => {
  const OUT: MyToursStatus = { setup: 'ready', signedIn: false };
  const IN: MyToursStatus = { setup: 'ready', signedIn: true };
  const answer = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status });

  it('opens only with a login the server confirms', () => {
    expect(mayUseGarmin(IN)).toBe(true);
    for (const s of [null, OUT, { setup: 'missing', signedIn: true }, { setup: 'weak', signedIn: true }] as const) expect(mayUseGarmin(s)).toBe(false);
  });

  it('stays closed when the server fails, is unreachable or answers nonsense', async () => {
    expect(await loadGarminStatus(answer(200, IN))).toEqual(IN);
    expect(await loadGarminStatus(answer(500, IN))).toBeNull();
    expect(await loadGarminStatus(answer(200, { signedIn: 'yes' }))).toBeNull();
    expect(await loadGarminStatus(async () => { throw new TypeError('offline'); })).toBeNull();
  });

  it('shows the Watch button only to someone logged in; the other buttons stay', () => {
    const actions = (onWatch?: () => void) =>
      text(renderToStaticMarkup(createElement(TourActions, { saved: false, onToggleSave() {}, onShare() {}, onGpx() {}, onWatch, sacUrl: 'https://example.org' })));
    expect(actions()).toBe('Favorite Share GPX SAC');
    expect(actions(() => {})).toBe('Favorite Share GPX Watch SAC');
  });

  it('About: login link once set up, "My tours" when logged in, nothing before', () => {
    const entry = (status: MyToursStatus | null) => renderToStaticMarkup(createElement(GarminEntry, { status }));
    expect(entry(null)).toBe('');
    expect(entry({ setup: 'missing', signedIn: false })).toBe('');
    expect(entry(OUT)).toContain('href="/my-tours"');
    expect(text(entry(OUT))).toMatch(/^Log in/);
    expect(text(entry(IN))).toMatch(/^My tours/);
  });
});
