'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/** localStorage keys used by the app (versioned so a format change can't break old installs). */
export const STORAGE_KEYS = {
  saved: 'skitour.saved.v1', // old saved list (ids), carried over into favorites once
  favorites: 'skitour.favorites.v2',
  layers: 'skitour.layers.v1',
  hint: 'skitour.hint.v1',
  myTours: 'skitour.mytours.v1', // true after a login at /my-tours: the app then asks the server for it (no access by itself)
} as const;

export function readStore<T>(key: string, fallback: T): T {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw == null) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function writeStore<T>(key: string, value: T): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode / quota — ignore */
  }
}

/**
 * useState that persists to localStorage. Renders `initial` on the server and the first client render
 * (no hydration mismatch), then switches to the stored value. `validate` may repair partial/old values.
 */
export function usePersistentState<T>(
  key: string,
  initial: T,
  validate?: (stored: unknown) => T,
): [T, (next: T | ((prev: T) => T)) => void, boolean] {
  const [value, setValue] = useState<T>(initial);
  const [hydrated, setHydrated] = useState(false);
  const validateRef = useRef(validate);
  validateRef.current = validate;

  useEffect(() => {
    const stored = readStore<unknown>(key, undefined);
    if (stored !== undefined) {
      setValue(validateRef.current ? validateRef.current(stored) : (stored as T));
    }
    setHydrated(true);
  }, [key]);

  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const v = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
        if (v !== prev) writeStore(key, v);
        return v;
      });
    },
    [key],
  );

  return [value, set, hydrated];
}
