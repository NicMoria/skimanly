'use client';

import { useCallback, useEffect, useMemo } from 'react';
import { STORAGE_KEYS, readStore, usePersistentState } from './storage';
import type { RouteCut } from './trim';

/** A favourite tour, with your own turnaround if you set one (metres along the track). */
export interface Favorite {
  id: string;
  b?: number;
}

const MAX_FAVORITES = 500;

function metres(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 200_000 ? Math.round(v) : undefined;
}

/**
 * Repairs a stored list: keeps well-formed entries, first one per id. Accepts the old saved list (ids) too.
 * A stored later start (`a`, from an earlier version) is dropped: the route is then rated from the tour's start,
 * which can only be more cautious.
 */
export function validateFavorites(v: unknown): Favorite[] {
  if (!Array.isArray(v)) return [];
  const out: Favorite[] = [];
  const seen = new Set<string>();
  for (const x of v) {
    const raw = typeof x === 'string' ? { id: x } : x && typeof x === 'object' ? (x as Record<string, unknown>) : null;
    if (!raw || typeof raw.id !== 'string' || !raw.id || raw.id.length > 64 || seen.has(raw.id)) continue;
    seen.add(raw.id);
    const f: Favorite = { id: raw.id };
    const b = metres(raw.b);
    if (b !== undefined && b > 0) f.b = b;
    out.push(f);
    if (out.length >= MAX_FAVORITES) break;
  }
  return out;
}

export function favoriteCut(f: Favorite | undefined): RouteCut | null {
  return f && f.b !== undefined ? { b: f.b } : null;
}

/** Favourites on this device (replaces the old "saved" list, which is carried over once). */
export function useFavorites() {
  const [list, setList, hydrated] = usePersistentState<Favorite[]>(STORAGE_KEYS.favorites, [], validateFavorites);

  // One-time carry-over from the old saved list (ids only).
  useEffect(() => {
    if (!hydrated) return;
    if (readStore<unknown>(STORAGE_KEYS.favorites, undefined) !== undefined) return;
    const old = validateFavorites(readStore<unknown>(STORAGE_KEYS.saved, []));
    if (old.length) setList(old);
  }, [hydrated, setList]);

  const byId = useMemo(() => new Map(list.map((f) => [f.id, f])), [list]);

  /** Adds (with the given cut) or removes a tour; returns true if it is a favourite now. */
  const toggle = useCallback(
    (id: string, cut: RouteCut | null): boolean => {
      const was = byId.has(id);
      setList((prev) =>
        was
          ? prev.filter((f) => f.id !== id)
          : [...prev.filter((f) => f.id !== id), cut?.b !== undefined ? { id, b: cut.b } : { id }],
      );
      return !was;
    },
    [byId, setList],
  );

  /** Stores your own turnaround on a favourite (no-op for other tours, or when nothing changes). */
  const setCut = useCallback(
    (id: string, cut: RouteCut | null) => {
      const b = cut?.b;
      setList((prev) => {
        const i = prev.findIndex((f) => f.id === id);
        if (i < 0 || prev[i].b === b) return prev;
        const next = prev.slice();
        next[i] = b === undefined ? { id } : { id, b };
        return next;
      });
    },
    [setList],
  );

  return { list, byId, toggle, setCut, hydrated };
}
