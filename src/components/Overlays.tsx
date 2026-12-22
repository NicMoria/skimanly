'use client';

import { Mountain, X } from 'lucide-react';
import { Component, useEffect, useState, type ReactNode } from 'react';
import type { RiskClass } from '@/lib/types';
import { RetryButton, RiskMark, riskLabel } from './ui';

/** Shown behind/instead of the map while the MapLibre bundle loads. */
export function MapPlaceholder() {
  return (
    <div className="map-placeholder absolute inset-0 flex items-center justify-center" aria-hidden>
      <svg width="220" height="90" viewBox="0 0 220 90" className="opacity-60">
        <path d="M0 80 L48 34 L70 52 L104 14 L140 50 L160 36 L220 80" fill="none" stroke="#94a3b8" strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M92 26 L104 14 L116 26 L109 24 L104 29 L99 24 Z" fill="#fff" stroke="#94a3b8" strokeWidth="1.2" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

/** Shown in place of the map when it cannot run (no WebGL) or crashed; the list and tour sheet keep working. */
export function MapUnavailable({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div className="absolute inset-0">
      <MapPlaceholder />
      <div className="absolute inset-x-0 top-[40%] flex justify-center px-6">
        <div className="glass flex max-w-[340px] items-center gap-2 rounded-2xl py-3 pl-4 pr-2 text-[14px] leading-snug text-slate-700" role="status">
          <span className="py-0.5">{text}</span>
          {onRetry ? <RetryButton onClick={onRetry} /> : null}
        </div>
      </div>
    </div>
  );
}

/** Contains map crashes: without it any error in the map takes the whole app down with it. */
export class MapErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('[map] crashed', error);
  }

  render() {
    if (this.state.failed) {
      return <MapUnavailable text="The map stopped working. The tour list still works." onRetry={() => this.setState({ failed: false })} />;
    }
    return this.props.children;
  }
}

const LEGEND: RiskClass[] = ['green', 'orange', 'red'];

/** First-run hint, dismissible. Spells out the verdict marks (✓ ! ✕) so the map never relies on colour alone. */
export function FirstRunHint({ onDismiss, bottom }: { onDismiss: () => void; bottom: number | string }) {
  return (
    <div
      className="pointer-events-none fixed inset-x-0 z-20 flex justify-center md:inset-x-auto md:right-4"
      style={{
        bottom,
        paddingLeft: 'calc(env(safe-area-inset-left, 0px) + 12px)',
        paddingRight: 'calc(env(safe-area-inset-right, 0px) + 12px)',
      }}
      role="status"
    >
      <div className="glass pointer-events-auto flex w-full max-w-[360px] animate-fade-up items-center gap-3 rounded-3xl py-3 pl-4 pr-1.5">
      <span className="min-w-0 flex-1">
        <span className="block text-[15px] font-semibold text-slate-900">Tap a peak to see today’s risk</span>
        <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[13px] leading-snug text-slate-600">
          {LEGEND.map((cls) => (
            <span key={cls} className="inline-flex items-center gap-1">
              <span aria-hidden className="inline-flex">
                <RiskMark cls={cls} size={16} />
              </span>
              {riskLabel(cls)}
            </span>
          ))}
        </span>
      </span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss hint"
        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-slate-500 hover:bg-slate-900/5"
      >
        <X size={18} strokeWidth={2.4} />
      </button>
      </div>
    </div>
  );
}

export interface ToastMsg {
  text: string;
  key: number;
}

export function Toast({ toast }: { toast: ToastMsg | null }) {
  const [visible, setVisible] = useState<ToastMsg | null>(null);
  useEffect(() => {
    if (!toast) return;
    setVisible(toast);
    const t = setTimeout(() => setVisible(null), 2600);
    return () => clearTimeout(t);
  }, [toast]);
  return (
    <div
      className="pointer-events-none fixed inset-x-0 z-[60] flex justify-center px-4"
      style={{ top: 'calc(env(safe-area-inset-top, 0px) + 72px)' }}
      aria-live="polite"
    >
      {visible ? (
        <div key={visible.key} className="animate-pop-in rounded-full bg-slate-900/90 px-4 py-2.5 text-[14px] font-medium text-white shadow-float backdrop-blur">
          {visible.text}
        </div>
      ) : null}
    </div>
  );
}

/** Tiny brand mark for the desktop panel header. */
export function BrandMark() {
  return (
    <span className="inline-flex items-center gap-1.5 text-[15px] font-semibold tracking-[-0.01em] text-slate-900">
      <Mountain size={18} strokeWidth={2.2} aria-hidden /> Shredtopia
    </span>
  );
}
