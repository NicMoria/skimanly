import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Memo } from '@/lib/server/memo';

const T0 = Date.parse('2026-12-12T14:00:00Z');
const MIN = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Memo', () => {
  it('caches for ttl and de-duplicates loads in flight', async () => {
    const m = new Memo<number>({ ttlMs: 10 * MIN });
    const load = vi.fn(async () => 1);
    await Promise.all([m.get('k', load), m.get('k', load)]);
    vi.setSystemTime(T0 + 9 * MIN);
    expect(await m.get('k', load)).toBe(1);
    expect(load).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T0 + 11 * MIN);
    await m.get('k', load);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('by default: a failure is not remembered, and a failed refresh is retried on the next call', async () => {
    const m = new Memo<number>({ ttlMs: MIN, staleOnErrorMs: 60 * MIN });
    const fail = vi.fn(async (): Promise<number> => {
      throw new Error('down');
    });
    await expect(m.get('a', fail)).rejects.toThrow('down');
    await expect(m.get('a', fail)).rejects.toThrow('down');
    expect(fail).toHaveBeenCalledTimes(2);

    await m.get('b', async () => 7);
    vi.setSystemTime(T0 + 2 * MIN);
    expect(await m.get('b', fail)).toBe(7);
    expect(await m.get('b', fail)).toBe(7);
    expect(fail).toHaveBeenCalledTimes(4);
  });

  it('retryAfterErrorMs: after a failed refresh the old value is served at once, without loading, for that long', async () => {
    const m = new Memo<number>({ ttlMs: 15 * MIN, staleOnErrorMs: 6 * 60 * MIN, retryAfterErrorMs: 5 * MIN });
    await m.get('k', async () => 1);
    vi.setSystemTime(T0 + 16 * MIN);
    const fail = vi.fn(async (): Promise<number> => {
      throw new Error('down');
    });
    expect(await m.get('k', fail)).toBe(1);
    vi.setSystemTime(T0 + 20 * MIN);
    expect(await m.get('k', fail)).toBe(1);
    expect(fail).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T0 + 21.5 * MIN);
    expect(await m.get('k', fail)).toBe(1);
    expect(fail).toHaveBeenCalledTimes(2);
    // never past the stale window
    vi.setSystemTime(T0 + 6 * 60 * MIN - MIN);
    expect(await m.get('k', fail)).toBe(1);
    vi.setSystemTime(T0 + 6 * 60 * MIN + MIN);
    await expect(m.get('k', fail)).rejects.toThrow('down');
  });

  it('errorTtlMs: a failure with nothing to fall back on is rethrown without loading, for that long', async () => {
    const m = new Memo<number>({ ttlMs: 15 * MIN, staleOnErrorMs: 60 * MIN, errorTtlMs: 2 * MIN });
    const fail = vi.fn(async (): Promise<number> => {
      throw new Error('down');
    });
    await expect(m.get('k', fail)).rejects.toThrow('down');
    vi.setSystemTime(T0 + 1.5 * MIN);
    await expect(m.get('k', fail)).rejects.toThrow('down');
    expect(fail).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T0 + 2.5 * MIN);
    expect(await m.get('k', async () => 3)).toBe(3);
    // a success clears it; a later failure past the stale window is remembered again
    vi.setSystemTime(T0 + 2.5 * MIN + 61 * MIN + 15 * MIN);
    await expect(m.get('k', fail)).rejects.toThrow('down');
    await expect(m.get('k', fail)).rejects.toThrow('down');
    expect(fail).toHaveBeenCalledTimes(2);
  });

  it('ttlFor: a value can be fresh for less (e.g. a degraded answer), the next one for the usual ttl', async () => {
    const m = new Memo<{ ok: boolean }>({ ttlMs: 15 * MIN, ttlFor: (v) => (v.ok ? 15 * MIN : 2 * MIN) });
    const load = vi.fn(async () => ({ ok: false }));
    await m.get('k', load);
    vi.setSystemTime(T0 + MIN);
    await m.get('k', load);
    expect(load).toHaveBeenCalledTimes(1);
    load.mockImplementation(async () => ({ ok: true }));
    vi.setSystemTime(T0 + 2 * MIN + 1);
    expect(await m.get('k', load)).toEqual({ ok: true });
    expect(load).toHaveBeenCalledTimes(2);
    vi.setSystemTime(T0 + 16 * MIN);
    await m.get('k', load);
    expect(load).toHaveBeenCalledTimes(2);
    vi.setSystemTime(T0 + 17 * MIN + 2);
    await m.get('k', load);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('errorTtlFor: each failure is remembered for its own time', async () => {
    class Definite extends Error {}
    const m = new Memo<number>({ ttlMs: MIN, errorTtlMs: 99 * MIN, errorTtlFor: (e) => (e instanceof Definite ? 15 * MIN : 2 * MIN) });
    const transient = vi.fn(async (): Promise<number> => {
      throw new Error('timed out');
    });
    await expect(m.get('a', transient)).rejects.toThrow('timed out');
    vi.setSystemTime(T0 + MIN);
    await expect(m.get('a', transient)).rejects.toThrow('timed out');
    expect(transient).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T0 + 2 * MIN + 1);
    await expect(m.get('a', transient)).rejects.toThrow('timed out');
    expect(transient).toHaveBeenCalledTimes(2); // 2 min, not errorTtlMs

    const definite = vi.fn(async (): Promise<number> => {
      throw new Definite('none');
    });
    await expect(m.get('b', definite)).rejects.toThrow('none');
    vi.setSystemTime(T0 + 16 * MIN);
    await expect(m.get('b', definite)).rejects.toThrow('none');
    expect(definite).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T0 + 17 * MIN + 2);
    await expect(m.get('b', definite)).rejects.toThrow('none');
    expect(definite).toHaveBeenCalledTimes(2);
  });

  it('clear() forgets values and remembered failures', async () => {
    const m = new Memo<number>({ ttlMs: MIN, errorTtlMs: 10 * MIN });
    await expect(
      m.get('k', async () => {
        throw new Error('down');
      }),
    ).rejects.toThrow('down');
    m.clear();
    expect(await m.get('k', async () => 5)).toBe(5);
  });
});
