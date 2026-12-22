'use client';

import { useCallback, useEffect, useState } from 'react';
import { STORAGE_KEYS, readStore } from './storage';
import type { MyToursStatus } from './types';

/** Everything Garmin (the Watch button, My tours) is for someone the server says is logged in. */
export function mayUseGarmin(status: MyToursStatus | null): boolean {
  return status?.setup === 'ready' && status.signedIn;
}

/** Null when the server can't confirm anything: no access then. */
export async function loadGarminStatus(
  load: () => Promise<Response> = () => fetch('/api/my-tours/session', { cache: 'no-store' }),
): Promise<MyToursStatus | null> {
  try {
    const res = await load();
    const s = res.ok ? ((await res.json()) as Partial<MyToursStatus> | null) : null;
    return s && typeof s.setup === 'string' && typeof s.signedIn === 'boolean' ? { setup: s.setup, signedIn: s.signedIn } : null;
  } catch {
    return null;
  }
}

/**
 * The login on this device. Asked for at the start only where someone has logged in before (other visitors cost no
 * request), and whenever About, which holds the login link, opens.
 */
export function useGarminStatus(aboutOpen: boolean): MyToursStatus | null {
  const [status, setStatus] = useState<MyToursStatus | null>(null);
  const refresh = useCallback(() => void loadGarminStatus().then(setStatus), []);

  useEffect(() => {
    if (readStore<boolean>(STORAGE_KEYS.myTours, false)) refresh();
    // Back from /my-tours through the browser's page cache, or logged in or out in another tab.
    const onShow = (e: PageTransitionEvent) => e.persisted && refresh();
    const onStorage = (e: StorageEvent) => e.key === STORAGE_KEYS.myTours && refresh();
    window.addEventListener('pageshow', onShow);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('pageshow', onShow);
      window.removeEventListener('storage', onStorage);
    };
  }, [refresh]);

  useEffect(() => {
    if (aboutOpen) refresh();
  }, [aboutOpen, refresh]);

  return status;
}
