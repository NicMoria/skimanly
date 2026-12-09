'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { useSafeAreaBottom, useViewportHeight } from './hooks';
import { cx } from './ui';

export type Snap = 'peek' | 'half' | 'full';
const ORDER: Snap[] = ['peek', 'half', 'full'];

export function sheetHeights(vh: number, safeBottom: number): Record<Snap, number> {
  const full = Math.round(vh * 0.92);
  const half = Math.min(full, Math.max(Math.round(vh * 0.55), 300));
  const peek = Math.min(half, 150 + safeBottom);
  return { peek, half, full };
}

/**
 * Lightweight bottom sheet with three detents (peek ~150 px, half ~55 %, full ~92 %).
 * - Touch: drag anywhere at peek/half; at full the content scrolls and pulling down from the top collapses.
 * - Mouse: drag the grabber, or wheel down to expand.
 * - Keyboard: the grabber is a button (Enter/Space cycles, ↑/↓ step).
 */
export function BottomSheet({
  snap,
  onSnapChange,
  onVisibleHeight,
  contentKey,
  label,
  children,
}: {
  snap: Snap;
  onSnapChange: (s: Snap) => void;
  /** Visible height in px after each settle (for map padding). */
  onVisibleHeight?: (px: number) => void;
  /** Changing it scrolls the content back to the top. */
  contentKey?: string;
  label: string;
  children: ReactNode;
}) {
  const vh = useViewportHeight();
  const safe = useSafeAreaBottom();
  const heights = useMemo(() => sheetHeights(vh, safe), [vh, safe]);
  const sheetRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const translateFor = useCallback((s: Snap) => heights.full - heights[s], [heights]);

  const snapRef = useRef(snap);
  snapRef.current = snap;
  const onSnapRef = useRef(onSnapChange);
  onSnapRef.current = onSnapChange;

  // Settle position whenever snap or geometry changes.
  useLayoutEffect(() => {
    const el = sheetRef.current;
    if (el) el.style.transform = `translate3d(0, ${translateFor(snap)}px, 0)`;
  }, [snap, translateFor]);

  useEffect(() => {
    onVisibleHeight?.(heights[snap]);
  }, [snap, heights, onVisibleHeight]);

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [contentKey]);

  // Leaving "full": scroll content back to top so the next drag behaves predictably.
  useEffect(() => {
    if (snap !== 'full' && scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [snap]);

  const settle = useCallback(
    (current: number, velocity: number) => {
      // velocity in px/ms (positive = downward). Project a little into the future, pick nearest detent.
      const projected = current + velocity * 200;
      let best: Snap = 'peek';
      let bestDist = Infinity;
      for (const s of ORDER) {
        const d = Math.abs(translateFor(s) - projected);
        if (d < bestDist) {
          bestDist = d;
          best = s;
        }
      }
      // A clear flick always moves at least one step.
      const cur = snapRef.current;
      if (best === cur && Math.abs(velocity) > 0.45) {
        const i = ORDER.indexOf(cur) + (velocity < 0 ? 1 : -1);
        best = ORDER[Math.max(0, Math.min(ORDER.length - 1, i))];
      }
      const el = sheetRef.current;
      if (el) {
        el.style.transition = '';
        el.style.transform = `translate3d(0, ${translateFor(best)}px, 0)`;
      }
      if (best !== cur) onSnapRef.current(best);
    },
    [translateFor],
  );

  // Touch gestures (native listeners so we can preventDefault on touchmove).
  useEffect(() => {
    const el = sheetRef.current;
    if (!el) return;
    let mode: 'idle' | 'undecided' | 'drag' | 'pass' = 'idle';
    let startX = 0;
    let startY = 0;
    let startT = 0;
    let curT = 0;
    let lastY = 0;
    let lastTime = 0;
    let vel = 0;
    let inScroll = false;

    const rubber = (t: number) => {
      const min = 0;
      const max = translateFor('peek');
      if (t < min) return min - Math.sqrt(min - t) * 4;
      if (t > max) return max + (t - max) * 0.35;
      return t;
    };

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        // A second finger mid-drag (pinch, palm): finish the drag at the nearest detent instead of freezing
        // the sheet half-way with transitions off.
        if (mode === 'drag') settle(curT, 0);
        mode = 'pass';
        return;
      }
      const target = e.target as Element | null;
      if (target?.closest('input, textarea, select, [data-sheet-nodrag]')) {
        mode = 'pass';
        return;
      }
      const t = e.touches[0];
      startX = t.clientX;
      startY = lastY = t.clientY;
      lastTime = e.timeStamp;
      vel = 0;
      startT = curT = translateFor(snapRef.current);
      inScroll = !!(scrollRef.current && target && scrollRef.current.contains(target));
      mode = 'undecided';
    };

    const onMove = (e: TouchEvent) => {
      if (mode === 'idle' || mode === 'pass') return;
      const t = e.touches[0];
      const dx = t.clientX - startX;
      const dy = t.clientY - startY;
      if (mode === 'undecided') {
        if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        if (Math.abs(dx) > Math.abs(dy)) {
          mode = 'pass'; // horizontal: chip rows, profile scrubbing
          return;
        }
        const sc = scrollRef.current;
        if (inScroll && snapRef.current === 'full' && sc) {
          if (sc.scrollTop <= 0 && dy > 0) mode = 'drag';
          else {
            mode = 'pass';
            return;
          }
        } else {
          mode = 'drag';
        }
        startY = t.clientY;
        el.style.transition = 'none';
      }
      if (mode === 'drag') {
        if (e.cancelable) e.preventDefault();
        curT = rubber(startT + (t.clientY - startY));
        el.style.transform = `translate3d(0, ${curT}px, 0)`;
        const dt = e.timeStamp - lastTime;
        if (dt > 0) vel = 0.8 * ((t.clientY - lastY) / dt) + 0.2 * vel;
        lastY = t.clientY;
        lastTime = e.timeStamp;
      }
    };

    const onEnd = () => {
      if (mode === 'drag') settle(curT, vel);
      mode = 'idle';
    };

    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, [translateFor, settle]);

  // Mouse drag on the grabber.
  const mouse = useRef<{ y: number; t: number; cur: number; lastY: number; lastTime: number; vel: number; moved: boolean } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const t = translateFor(snapRef.current);
    mouse.current = { y: e.clientY, t, cur: t, lastY: e.clientY, lastTime: e.timeStamp, vel: 0, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const m = mouse.current;
    const el = sheetRef.current;
    if (!m || !el) return;
    const dy = e.clientY - m.y;
    if (!m.moved && Math.abs(dy) < 4) return;
    m.moved = true;
    el.style.transition = 'none';
    m.cur = Math.max(0, Math.min(translateFor('peek'), m.t + dy));
    el.style.transform = `translate3d(0, ${m.cur}px, 0)`;
    const dt = e.timeStamp - m.lastTime;
    if (dt > 0) m.vel = (e.clientY - m.lastY) / dt;
    m.lastY = e.clientY;
    m.lastTime = e.timeStamp;
  };
  const suppressClick = useRef(false);
  const onPointerUp = () => {
    const m = mouse.current;
    mouse.current = null;
    if (m?.moved) {
      suppressClick.current = true;
      settle(m.cur, m.vel);
    }
  };

  const step = (dir: 1 | -1) => {
    const i = ORDER.indexOf(snap) + dir;
    if (i >= 0 && i < ORDER.length) onSnapChange(ORDER[i]);
  };
  const onGrabberClick = () => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    onSnapChange(snap === 'full' ? 'half' : snap === 'half' ? 'full' : 'half');
  };
  const onGrabberKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      step(1);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      step(-1);
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    if (snapRef.current !== 'full' && e.deltaY > 12) onSnapChange('full');
  };

  // Keyboard focus moving into hidden content expands the sheet.
  const onFocusCapture = (e: React.FocusEvent) => {
    if (snapRef.current === 'full') return;
    const r = (e.target as HTMLElement).getBoundingClientRect?.();
    if (r && r.bottom > window.innerHeight - 4) onSnapChange('full');
  };

  const scrollable = snap === 'full';

  return (
    <div
      ref={sheetRef}
      role="region"
      aria-label={label}
      onWheel={onWheel}
      onFocusCapture={onFocusCapture}
      className={cx(
        'glass-strong fixed inset-x-0 bottom-0 z-30 flex flex-col rounded-t-[28px] shadow-sheet',
        'transition-transform duration-[420ms] ease-sheet will-change-transform',
      )}
      style={{ height: heights.full, transform: `translate3d(0, ${translateFor(snap)}px, 0)` }}
    >
      <button
        type="button"
        onClick={onGrabberClick}
        onKeyDown={onGrabberKey}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        aria-label={snap === 'full' ? 'Shrink panel' : 'Expand panel'}
        aria-expanded={snap !== 'peek'}
        className="flex h-6 w-full shrink-0 cursor-grab touch-none items-center justify-center rounded-t-[28px] active:cursor-grabbing"
      >
        <span className="h-[5px] w-9 rounded-full bg-slate-300" aria-hidden />
      </button>
      <div
        ref={scrollRef}
        className={cx(
          'min-h-0 flex-1 overscroll-contain',
          scrollable ? 'overflow-y-auto' : 'overflow-hidden',
        )}
        style={{
          paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 12px)',
          // Below "full" the browser may only pan horizontally (chip rows); vertical moves drive the sheet.
          touchAction: scrollable ? 'pan-x pan-y pinch-zoom' : 'pan-x',
        }}
      >
        {children}
      </div>
    </div>
  );
}
