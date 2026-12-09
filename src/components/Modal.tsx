'use client';

import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cx } from './ui';

/**
 * Small modal sheet: slides up from the bottom on phones, centred card on wider screens.
 * Escape / backdrop tap closes, focus moves in and returns to the opener on close.
 */
export default function Modal({
  open,
  onClose,
  title,
  children,
  footer,
  wide,
  fullHeight,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
  fullHeight?: boolean;
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    // Focus the dialog itself: announces it to screen readers without popping up the phone keyboard.
    panel?.focus({ preventScroll: true });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      } else if (e.key === 'Tab' && panel) {
        const list = Array.from(
          panel.querySelectorAll<HTMLElement>('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'),
        ).filter((el) => !el.hasAttribute('disabled'));
        if (!list.length) return;
        const first = list[0];
        const last = list[list.length - 1];
        const active = document.activeElement;
        // Focus can sit on the panel itself (it gets focus on open) or have escaped it: wrap from there too.
        const onPanelOrOutside = active === panel || !panel.contains(active);
        if (e.shiftKey && (active === first || onPanelOrOutside)) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && (active === last || !panel.contains(active))) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      opener?.focus?.({ preventScroll: true });
    };
  }, [open]);

  if (!open || typeof document === 'undefined') return null;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center md:p-6">
      <div className="absolute inset-0 animate-fade-in bg-slate-900/25" onClick={onClose} aria-hidden />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cx(
          'glass-strong relative flex w-full flex-col overflow-hidden rounded-t-[28px] shadow-sheet outline-none focus-visible:outline-none md:rounded-[28px] md:shadow-float',
          'animate-slide-up md:animate-pop-in',
          wide ? 'md:max-w-xl' : 'md:max-w-md',
          fullHeight ? 'h-[88dvh] md:h-[80dvh]' : 'max-h-[88dvh] md:max-h-[80dvh]',
        )}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 px-5 pb-2 pt-4">
          <h2 id={titleId} className="text-[20px] font-semibold tracking-[-0.015em]">
            {title}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="-mr-2 inline-flex h-11 w-11 items-center justify-center rounded-full text-slate-500 hover:bg-slate-900/5"
          >
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-slate-900/[0.06]">
              <X size={18} strokeWidth={2.4} />
            </span>
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pb-5">{children}</div>
        {footer ? (
          <div
            className="shrink-0 border-t border-slate-900/[0.06] px-4 pt-3"
            style={{ paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 12px)' }}
          >
            {footer}
          </div>
        ) : (
          <div className="shrink-0" style={{ height: 'env(safe-area-inset-bottom, 0px)' }} />
        )}
      </div>
    </div>,
    document.body,
  );
}
