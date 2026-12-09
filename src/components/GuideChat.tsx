'use client';

import { ArrowUp, Sparkles } from 'lucide-react';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { streamGuide } from '@/lib/data';
import type { GuideRequest } from '@/lib/types';
import Modal from './Modal';
import { Spinner, cx } from './ui';

// ─────────────────────────── markdown-lite ───────────────────────────

function inline(text: string): ReactNode[] {
  // **bold** only; everything else stays literal text (no HTML injection possible).
  const out: ReactNode[] = [];
  const re = /\*\*([^*]+)\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(
      <strong key={k++} className="font-semibold text-slate-900">
        {m[1]}
      </strong>,
    );
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function MarkdownLite({ text }: { text: string }) {
  const lines = text.replace(/\r/g, '').split('\n');
  const blocks: ReactNode[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let para: string[] = [];
  let key = 0;

  const flushPara = () => {
    if (para.length) {
      blocks.push(
        <p key={key++} className="leading-relaxed">
          {inline(para.join(' '))}
        </p>,
      );
      para = [];
    }
  };
  const flushList = () => {
    if (list) {
      const Tag = list.ordered ? 'ol' : 'ul';
      blocks.push(
        <Tag key={key++} className={cx('space-y-1 pl-5', list.ordered ? 'list-decimal' : 'list-disc')}>
          {list.items.map((it, i) => (
            <li key={i} className="pl-0.5 leading-relaxed marker:text-slate-400">
              {inline(it)}
            </li>
          ))}
        </Tag>,
      );
      list = null;
    }
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    const heading = /^\s*#{1,6}\s+(.*)$/.exec(line);
    if (!line.trim()) {
      flushPara();
      flushList();
    } else if (heading) {
      flushPara();
      flushList();
      blocks.push(
        <p key={key++} className="pt-1 font-semibold text-slate-900">
          {inline(heading[1].replace(/\*\*/g, ''))}
        </p>,
      );
    } else if (bullet || numbered) {
      flushPara();
      const ordered = !!numbered;
      const item = (bullet ?? numbered)![1];
      if (!list || list.ordered !== ordered) {
        flushList();
        list = { ordered, items: [] };
      }
      list.items.push(item);
    } else {
      flushList();
      para.push(line.trim());
    }
  }
  flushPara();
  flushList();
  return <div className="space-y-2.5">{blocks.map((b, i) => <Fragment key={i}>{b}</Fragment>)}</div>;
}

// ─────────────────────────── context ───────────────────────────

/**
 * Identifies the data a briefing is based on: tour, verdict, planned day, bulletin, and whether the
 * track and weather have arrived. When it changes, the old conversation no longer fits and is redone.
 */
export function guideContextKey(req: GuideRequest | null): string {
  if (!req) return '';
  const r = req.risk;
  const fd = req.forecastDay;
  return [
    req.tour.id,
    `${r.cls}:${r.level}${r.sub ?? ''}`,
    r.reasons.length ? 'track' : '-',
    req.day?.date ?? '-',
    fd ? `${fd.date}:${fd.coveredByBulletin ? 'in' : 'out'}` : '-',
    req.bulletin?.validFrom ?? '-',
  ].join('|');
}

/** False while the app still sends its placeholder verdict (route or bulletin not loaded yet). */
export function isGuideContextReady(req: GuideRequest | null): req is GuideRequest {
  return !!req && !(req.risk.cls === 'unknown' && req.risk.reasons.length === 0);
}

/** Turn a failed request into one short line (the server sends JSON errors; fetch errors are cryptic). */
export function friendlyGuideError(e: unknown): string {
  const fallback = 'The guide could not answer. Try again in a moment.';
  if ((e as Error)?.name === 'TypeError') return 'The guide could not be reached. Check your connection and try again.';
  const msg = ((e as Error)?.message ?? '').trim();
  if (!msg) return fallback;
  if (msg.startsWith('{')) {
    try {
      const j = JSON.parse(msg) as { error?: unknown };
      return typeof j.error === 'string' && j.error ? j.error : fallback;
    } catch {
      return fallback;
    }
  }
  return msg;
}

// ─────────────────────────── chat ───────────────────────────

interface Msg {
  role: 'user' | 'assistant';
  text: string;
  error?: boolean;
}

const SUGGESTIONS = ['Where are the key sections?', 'What time should we start?', 'Is there a safer alternative nearby?'];

export default function GuideChat({
  open,
  onClose,
  tourId,
  tourName,
  buildRequest,
}: {
  open: boolean;
  onClose: () => void;
  tourId: string;
  tourName: string;
  buildRequest: (question?: string) => GuideRequest | null;
}) {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [busy, setBusy] = useState(false);
  const [input, setInput] = useState('');
  // Finished answers only: screen readers should not read every streamed fragment.
  const [announcement, setAnnouncement] = useState('');
  const [refreshed, setRefreshed] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const convKey = useRef<string | null>(null); // context the current conversation was started for
  const convTour = useRef<string | null>(null);
  const buildRef = useRef(buildRequest);
  buildRef.current = buildRequest;

  // buildRequest is a memoised callback: a new identity means its data changed.
  const probe = useMemo(() => buildRequest(), [buildRequest]);
  const ready = isGuideContextReady(probe);
  const contextKey = guideContextKey(probe);
  const provisional = !!probe?.forecastDay && !probe.forecastDay.coveredByBulletin;
  // If the avalanche data does not come (e.g. the bulletin failed), stop the spinner and say so.
  const [waitedLong, setWaitedLong] = useState(false);
  useEffect(() => {
    setWaitedLong(false);
    if (!open || ready) return;
    const t = setTimeout(() => setWaitedLong(true), 10_000);
    return () => clearTimeout(t);
  }, [open, ready]);

  const ask = useCallback(async (question?: string) => {
    const body = buildRef.current(question);
    if (!body) return;
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setBusy(true);
    setAnnouncement('');
    setMessages((m) => [
      ...m,
      ...(question ? [{ role: 'user' as const, text: question }] : []),
      { role: 'assistant' as const, text: '' },
    ]);
    let full = '';
    const append = (chunk: string) => {
      if (ctrl.signal.aborted) return; // a late chunk must not land in the next conversation
      full += chunk;
      setMessages((m) => {
        const copy = m.slice();
        const last = copy[copy.length - 1];
        copy[copy.length - 1] = { ...last, text: last.text + chunk };
        return copy;
      });
    };
    try {
      await streamGuide(body, append, ctrl.signal);
      if (!ctrl.signal.aborted) setAnnouncement(full.replace(/\*\*/g, ''));
    } catch (e) {
      if (ctrl.signal.aborted || (e as Error)?.name === 'AbortError') return;
      const text = full ? `${full}\n\n(The answer was cut off. Try again.)` : friendlyGuideError(e);
      setMessages((m) => {
        const copy = m.slice();
        copy[copy.length - 1] = { role: 'assistant', error: true, text };
        return copy;
      });
      setAnnouncement(text.replace(/\*\*/g, ''));
    } finally {
      if (abortRef.current === ctrl) {
        abortRef.current = null;
        setBusy(false);
      }
    }
  }, []);

  // Other tour, other day or new data → the conversation no longer fits: drop it (and redo it below).
  useEffect(() => {
    if (convKey.current == null || convKey.current === contextKey) return;
    abortRef.current?.abort();
    abortRef.current = null;
    setMessages([]);
    setBusy(false);
    setAnnouncement('');
    setRefreshed(convTour.current === tourId);
    convKey.current = null;
  }, [contextKey, tourId]);

  // Open with the full context and no briefing for it yet → ask for one. Never on placeholder data.
  useEffect(() => {
    if (open && ready && convKey.current !== contextKey) {
      convKey.current = contextKey;
      convTour.current = tourId;
      void ask();
    }
  }, [open, ready, contextKey, tourId, ask]);

  useEffect(() => {
    setRefreshed(false);
  }, [tourId]);

  useEffect(() => () => abortRef.current?.abort(), []);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const submit = (q: string) => {
    const question = q.trim().slice(0, 500);
    if (!question || busy || !ready) return;
    setInput('');
    void ask(question);
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="AI guide"
      wide
      fullHeight
      footer={
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit(input);
          }}
          className="flex items-center gap-2"
        >
          <input
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder={`Ask about ${tourName}`}
            maxLength={500}
            aria-label="Ask the guide a question"
            className="h-11 min-w-0 flex-1 rounded-full bg-slate-900/[0.05] px-4 text-[16px] text-slate-900 outline-none placeholder:text-slate-400 focus:bg-white focus:ring-2 focus:ring-sky-600/40 focus-visible:outline-none"
          />
          <button
            type="submit"
            disabled={busy || !ready || !input.trim()}
            aria-label="Send question"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-slate-900 text-white transition-opacity disabled:opacity-30"
          >
            <ArrowUp size={20} strokeWidth={2.4} />
          </button>
        </form>
      }
    >
      <div ref={scrollRef} className="-mx-5 h-full overflow-y-auto px-5">
        <p className="mb-4 flex items-start gap-2 text-[13px] leading-snug text-slate-500">
          <Sparkles size={15} className="mt-[1px] shrink-0 text-slate-400" aria-hidden />
          A briefing written by Claude from the same bulletin, terrain and weather data you see here. It
          can be wrong; the official bulletin decides.
        </p>
        {provisional && ready ? (
          <p className="mb-3 text-[13px] leading-snug text-amber-700">
            {probe.forecastDay?.note || 'The bulletin doesn’t cover this day yet.'} This briefing is provisional.
          </p>
        ) : null}
        {refreshed && messages.length > 0 ? (
          <p className="mb-3 text-[13px] text-slate-500">Updated for the latest data.</p>
        ) : null}
        <div className="space-y-4 pb-2 text-[15px] text-slate-700" aria-busy={busy}>
          {!ready && messages.length === 0 ? (
            waitedLong ? (
              <p className="text-slate-500">
                The avalanche data hasn’t loaded, so the guide can’t write a briefing. Check the official SLF
                bulletin.
              </p>
            ) : (
              <span className="inline-flex items-center gap-2 text-slate-500">
                <Spinner /> Waiting for the route and avalanche data…
              </span>
            )
          ) : null}
          {messages.map((m, i) =>
            m.role === 'user' ? (
              <div key={i} className="flex justify-end">
                <div className="max-w-[85%] rounded-[20px] rounded-br-md bg-slate-900 px-4 py-2.5 text-white">{m.text}</div>
              </div>
            ) : (
              <div key={i} className={cx(m.error && 'text-rose-700')}>
                {m.text ? (
                  <MarkdownLite text={m.text} />
                ) : (
                  <span className="inline-flex items-center gap-2 text-slate-500">
                    <Spinner /> Reading the bulletin…
                  </span>
                )}
              </div>
            ),
          )}
        </div>
        <div className="sr-only" aria-live="polite" aria-atomic="true">
          {announcement}
        </div>
        {!busy && ready && messages.length > 0 && messages.length < 3 ? (
          <div className="mt-3 flex flex-wrap gap-2 pb-2">
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => submit(s)}
                className="rounded-full bg-slate-900/[0.05] px-3.5 py-2 text-[14px] text-slate-700 hover:bg-slate-900/[0.08]"
              >
                {s}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
