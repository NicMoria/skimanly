import { describe, expect, it } from 'vitest';
import { DEFAULT_TITLE, MAX_TITLE_RESTORES, holdTitle, titleText, tourTitle } from '@/lib/doc-title';

/** A fake MutationObserver: `fire()` calls every connected observer, as a <head> change would. */
function fakeObserver() {
  const live = new Set<() => void>();
  class Obs {
    constructor(private cb: () => void) {}
    observe() {
      live.add(this.cb);
    }
    disconnect() {
      live.delete(this.cb);
    }
  }
  return { Obs, fire: () => [...live].forEach((cb) => cb()), count: () => live.size };
}

describe('tab title', () => {
  it('names the tour, or the default without one', () => {
    expect(tourTitle('Conterser Schwendi')).toBe('Conterser Schwendi — Shredtopia');
    expect(tourTitle(null)).toBe(DEFAULT_TITLE);
    expect(tourTitle('  ')).toBe(DEFAULT_TITLE);
  });

  it('puts the tour title back when streamed metadata writes the default over it', () => {
    const doc = { title: DEFAULT_TITLE, head: {} };
    const o = fakeObserver();
    const stop = holdTitle('Conterser Schwendi — Shredtopia', doc, o.Obs);
    expect(doc.title).toBe('Conterser Schwendi — Shredtopia');
    doc.title = DEFAULT_TITLE; // Next's metadata <title> arrives
    o.fire();
    expect(doc.title).toBe('Conterser Schwendi — Shredtopia');
    stop();
    expect(o.count()).toBe(0);
    doc.title = DEFAULT_TITLE;
    o.fire();
    expect(doc.title).toBe(DEFAULT_TITLE); // released: closing the tour can set the default
  });

  it('the next title replaces the held one (one observer at a time)', () => {
    const doc = { title: '', head: {} };
    const o = fakeObserver();
    const stopA = holdTitle('A — Shredtopia', doc, o.Obs);
    stopA();
    const stopB = holdTitle(DEFAULT_TITLE, doc, o.Obs);
    expect(doc.title).toBe(DEFAULT_TITLE);
    expect(o.count()).toBe(1);
    stopB();
  });

  it('without MutationObserver it only sets the title', () => {
    const doc = { title: '', head: {} };
    const stop = holdTitle('A — Shredtopia', doc, undefined);
    expect(doc.title).toBe('A — Shredtopia');
    stop();
  });
});

/**
 * A document that follows the HTML spec for document.title: the getter strips and collapses ASCII whitespace; the
 * setter replaces the <title>'s text, a mutation in <head>, so every connected observer gets a callback in a microtask.
 */
function specDom(initial = DEFAULT_TITLE) {
  let text = initial;
  const live = new Set<() => void>();
  let pending = false;
  let callbacks = 0;
  const notify = () => {
    if (pending) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      for (const cb of [...live]) {
        callbacks++;
        if (callbacks > 500) throw new Error('observer loop');
        cb();
      }
    });
  };
  const doc = {
    head: {},
    get title() {
      return text.replace(/[\t\n\f\r ]+/g, ' ').trim();
    },
    set title(v: string) {
      text = v;
      notify();
    },
  };
  class Obs {
    constructor(private cb: () => void) {}
    observe() {
      live.add(this.cb);
    }
    disconnect() {
      live.delete(this.cb);
    }
  }
  /** Something else writes the title (Next's metadata, an extension). */
  const write = (v: string) => {
    text = v;
    notify();
  };
  return { doc, Obs, write, callbacks: () => callbacks, observers: () => live.size };
}

const flush = async (n = 200) => {
  for (let i = 0; i < n; i++) await Promise.resolve();
};

describe('tab title against a spec-like document.title', () => {
  it('collapses whitespace in the name', () => {
    expect(tourTitle('Piz  Buin')).toBe('Piz Buin — Shredtopia');
    expect(tourTitle('Piz\tBuin\n')).toBe('Piz Buin — Shredtopia');
    expect(titleText('  A \t B  ')).toBe('A B');
  });

  it('settles with a run of spaces, tabs or newlines in the title (it used to loop forever)', async () => {
    for (const raw of ['Piz  Buin — Shredtopia', 'Piz\tBuin — Shredtopia', ' Piz Buin\n— Shredtopia ']) {
      const d = specDom();
      const stop = holdTitle(raw, d.doc, d.Obs);
      await flush();
      expect(d.doc.title).toBe(titleText(raw));
      const settled = d.callbacks();
      expect(settled).toBeLessThanOrEqual(2);
      d.write(DEFAULT_TITLE); // Next's metadata arrives
      await flush();
      expect(d.doc.title).toBe(titleText(raw));
      expect(d.callbacks() - settled).toBeLessThanOrEqual(2);
      stop();
    }
  });

  it('gives up after a few put-backs when something keeps rewriting the title', async () => {
    const d = specDom();
    holdTitle('Piz Buin — Shredtopia', d.doc, d.Obs);
    await flush();
    for (let i = 0; i < 20; i++) {
      d.write(`Other ${i}`);
      await flush(5);
    }
    expect(d.callbacks()).toBeLessThanOrEqual(2 * (MAX_TITLE_RESTORES + 2));
    expect(d.observers()).toBe(0);
    expect(d.doc.title).toBe('Other 19');
  });
});
