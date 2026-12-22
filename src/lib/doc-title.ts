/**
 * The browser tab title, kept while it applies.
 *
 * On a direct link (?tour=…) the tour's title is set as soon as its name is known, but Next streams the page's
 * metadata <title> in afterwards and React writes the default title over it. So the title is set and then held:
 * an observer on <head> puts it back whenever something else changes it, until the next title is set (or none).
 */

export const DEFAULT_TITLE = 'Shredtopia — Swiss ski tours & avalanche risk';

/**
 * What `document.title` reads back for `s`: the HTML spec's getter strips and collapses ASCII whitespace. Comparing
 * against anything else would never match, and the observer would write the title forever.
 */
export function titleText(s: string): string {
  return s.replace(/[\t\n\f\r ]+/g, ' ').trim();
}

/** "Conterser Schwendi — Shredtopia", or the default without a tour. Whitespace in the name is collapsed. */
export function tourTitle(name: string | null | undefined): string {
  const n = (name ?? '').replace(/\s+/g, ' ').trim();
  return n ? `${n} — Shredtopia` : DEFAULT_TITLE;
}

/** The bits of `document` this needs (a fake in tests). */
export interface TitleDoc {
  title: string;
  head: object | null;
}

type ObserverCtor = new (cb: () => void) => {
  observe(target: object, opts: { subtree: boolean; childList: boolean; characterData: boolean }): void;
  disconnect(): void;
};

/**
 * At most this many put-backs per title. Next's metadata overwrites it once, around hydration; anything that keeps
 * rewriting it (an extension, a translator) wins after that instead of ping-ponging with the observer.
 */
export const MAX_TITLE_RESTORES = 5;

/**
 * Sets `doc.title` to `title` and keeps it there until the returned cleanup runs (or after MAX_TITLE_RESTORES
 * put-backs). Without a MutationObserver (or a <head>) it only sets it once.
 */
export function holdTitle(
  title: string,
  doc: TitleDoc = document,
  Observer: ObserverCtor | undefined = typeof MutationObserver === 'undefined' ? undefined : MutationObserver,
): () => void {
  const want = titleText(title);
  if (doc.title !== want) doc.title = want;
  if (!Observer || !doc.head) return () => {};
  let restores = 0;
  const obs = new Observer(() => {
    // Setting it fires the observer once more; it then matches and stops.
    if (doc.title === want) return;
    if (++restores > MAX_TITLE_RESTORES) {
      obs.disconnect();
      return;
    }
    doc.title = want;
  });
  obs.observe(doc.head, { subtree: true, childList: true, characterData: true });
  return () => obs.disconnect();
}
