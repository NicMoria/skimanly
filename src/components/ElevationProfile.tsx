'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { SLOPE_CLASS_LABEL, type RiskClass, type SlopeClass, type TourDetail } from '@/lib/types';
import { clampTurn } from '@/lib/trim';
import { riskColor, riskLabel } from './ui';

/** Colours of the swisstopo slope-class layer (≥30°), lightly tuned for a thin strip on white. */
export const SLOPE_STRIP_COLORS: Record<SlopeClass, string> = {
  0: '#e2e8f0',
  1: '#facc15',
  2: '#fb923c',
  3: '#ef4444',
  4: '#a855f7',
  5: '#6b21a8',
};

export interface ProfileBand {
  el: number; // metres
  label: string; // e.g. "Wind slab above 2400 m"
}

const M = { top: 10, right: 10, bottom: 34, left: 40 };
/** How far (px, horizontally) from the turnaround handle a press still picks it up: about a fingertip. */
const HANDLE_REACH = 24;
const STRIP_H = 6;

function niceStep(range: number): number {
  for (const s of [50, 100, 200, 250, 500, 1000]) if (range / s <= 4) return s;
  return 1000;
}

/**
 * Responsive elevation profile: area coloured per sample by the track risk, a slope-class strip below,
 * dashed lines at bulletin core-zone elevation bounds, scrub (tap / drag / arrow keys) for details.
 * With `range` (your route up to your turnaround) the part above it is veiled; while `editing`, a drag that starts
 * on the turnaround handle moves it (anywhere else still scrubs, and a vertical swipe still scrolls the sheet).
 */
export default function ElevationProfile({
  detail,
  samples,
  bands = [],
  height = 168,
  range = null,
  editing = false,
  onTurn,
}: {
  detail: TourDetail;
  samples: RiskClass[] | null;
  bands?: ProfileBand[];
  height?: number;
  range?: [number, number] | null;
  editing?: boolean;
  /** new turnaround sample (null = the top) */
  onTurn?: (turn: number | null) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(320);
  const [idx, setIdx] = useState<number | null>(null);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0].contentRect.width);
      if (w > 0) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const n = detail.el.length;
  const dMax = Math.max(1, detail.d[n - 1] ?? 1);

  const geo = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const e of detail.el) {
      if (e < lo) lo = e;
      if (e > hi) hi = e;
    }
    if (!Number.isFinite(lo)) {
      lo = 0;
      hi = 1;
    }
    const step = niceStep(Math.max(100, hi - lo));
    const yMin = Math.floor((lo - 20) / step) * step;
    const yMax = Math.ceil((hi + 20) / step) * step;
    const plotW = Math.max(10, width - M.left - M.right);
    const plotH = Math.max(10, height - M.top - M.bottom);
    const x = (d: number) => M.left + (d / dMax) * plotW;
    const y = (e: number) => M.top + (1 - (e - yMin) / (yMax - yMin)) * plotH;
    const base = M.top + plotH;
    const yTicks: number[] = [];
    for (let v = yMin; v <= yMax + 0.1; v += step) yTicks.push(v);
    const kmTotal = dMax / 1000;
    const kmStep = kmTotal <= 3 ? 1 : kmTotal <= 8 ? 2 : kmTotal <= 16 ? 4 : 5;
    const xTicks: number[] = [];
    for (let k = 0; k <= kmTotal + 0.001; k += kmStep) xTicks.push(k);
    return { yMin, yMax, x, y, base, plotW, plotH, yTicks, xTicks };
  }, [detail.el, dMax, width, height]);

  // One area + one line, coloured by a hard-stop horizontal gradient (no seams between runs).
  const shape = useMemo(() => {
    if (n < 2) return null;
    const { x, y, base } = geo;
    let line = '';
    for (let k = 0; k < n; k++) line += `${k ? 'L' : 'M'}${x(detail.d[k]).toFixed(1)},${y(detail.el[k]).toFixed(1)}`;
    const area = `${line}L${x(detail.d[n - 1]).toFixed(1)},${base}L${x(detail.d[0]).toFixed(1)},${base}Z`;
    const stops: { offset: number; color: string }[] = [];
    if (samples) {
      let start = 0;
      for (let i = 1; i <= n; i++) {
        if (i === n || samples[i] !== samples[start]) {
          const end = Math.min(i, n - 1);
          const color = riskColor(samples[start] ?? 'unknown');
          stops.push({ offset: detail.d[start] / dMax, color }, { offset: detail.d[end] / dMax, color });
          start = i;
        }
      }
    }
    return { line, area, stops };
  }, [geo, n, detail.d, detail.el, samples, dMax]);
  const gid = useId().replace(/:/g, '');

  const slopeRuns = useMemo(() => {
    const out: { sc: SlopeClass; x0: number; x1: number }[] = [];
    if (n < 2) return out;
    let start = 0;
    for (let i = 1; i <= n; i++) {
      if (i === n || detail.sc[i] !== detail.sc[start]) {
        const end = Math.min(i, n - 1);
        out.push({ sc: detail.sc[start] ?? 0, x0: geo.x(detail.d[start]), x1: geo.x(detail.d[end]) });
        start = i;
      }
    }
    return out;
  }, [geo, n, detail.d, detail.sc]);

  const visibleBands = useMemo(() => {
    const seen = new Set<number>();
    return bands
      .filter((b) => b.el > geo.yMin && b.el < geo.yMax)
      .filter((b) => (seen.has(b.el) ? false : (seen.add(b.el), true)));
  }, [bands, geo.yMin, geo.yMax]);

  const pickIndex = (clientX: number, rect: DOMRect) => {
    const px = clientX - rect.left;
    const d = ((px - M.left) / geo.plotW) * dMax;
    // binary search on cumulative distance
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (detail.d[mid] < d) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(detail.d[lo - 1] - d) < Math.abs(detail.d[lo] - d)) lo -= 1;
    return Math.max(0, Math.min(n - 1, lo));
  };

  const r1 = range ? range[1] : n - 1;
  const dragging = useRef(false);
  // true while a drag that started on the turnaround handle is moving it
  const holding = useRef(false);
  const moveTurn = (i: number) => {
    if (!onTurn) return;
    const next = clampTurn(detail.d, i);
    setIdx(next);
    if (next !== r1) onTurn(next >= n - 1 ? null : next);
  };
  const onPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    dragging.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const rect = e.currentTarget.getBoundingClientRect();
    const i = pickIndex(e.clientX, rect);
    // Only a press on the handle's grab area picks it up (the same area the sheet leaves alone): a tap or swipe
    // anywhere else never moves your turnaround.
    holding.current = editing && !!onTurn && !!(e.target as Element | null)?.closest?.('[data-sheet-nodrag]');
    if (holding.current) return;
    setIdx(i);
  };
  const onPointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!dragging.current && e.pointerType !== 'mouse') return;
    const i = pickIndex(e.clientX, e.currentTarget.getBoundingClientRect());
    if (holding.current) {
      moveTurn(i);
      return;
    }
    setIdx(i);
  };
  const onPointerUp = () => {
    dragging.current = false;
    holding.current = false;
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const stepN = Math.max(1, Math.round(n / 40));
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      setIdx((i) => Math.min(n - 1, (i ?? -stepN) + stepN));
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setIdx((i) => Math.max(0, (i ?? n - 1 + stepN) - stepN));
    } else if (e.key === 'Escape' && idx != null) {
      // Clears the cursor only; with no cursor, Escape goes on to close the tour.
      e.preventDefault();
      setIdx(null);
    }
  };

  const minEl = Math.min(...detail.el);
  const maxEl = Math.max(...detail.el);
  const summary = `Elevation profile: ${Math.round(minEl)} m to ${Math.round(maxEl)} m over ${(dMax / 1000).toFixed(1)} km. Use the arrow keys to inspect points.`;

  const sel = idx != null && idx < n ? idx : null;
  const selCls: RiskClass | null = sel != null ? samples?.[sel] ?? 'unknown' : null;
  const stripY = geo.base + 4;

  const cutR = r1 < n - 1 ? geo.x(detail.d[r1]) : null;

  return (
    <div ref={wrapRef} className="relative w-full select-none">
      <div className="pointer-events-none flex h-6 items-center gap-3 text-[13px] text-slate-500 tabular" aria-live="polite">
        {sel != null ? (
          <>
            <span className="font-semibold text-slate-900">{detail.el[sel]} m</span>
            <span>{SLOPE_CLASS_LABEL[detail.sc[sel] ?? 0]}</span>
            <span>{(detail.d[sel] / 1000).toFixed(1)} km</span>
            {selCls && samples ? (
              <span className="ml-auto font-medium" style={{ color: riskColor(selCls) }}>
                {riskLabel(selCls)}
              </span>
            ) : null}
          </>
        ) : (
          <span>{editing ? 'Drag the handle to where you turn around' : 'Drag along the profile for details'}</span>
        )}
      </div>
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={summary}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={(e) => {
          if (e.pointerType === 'mouse') setIdx(null);
        }}
        onKeyDown={onKeyDown}
        onBlur={() => setIdx(null)}
        className="block cursor-crosshair rounded-lg"
        style={{ touchAction: 'pan-y' }}
      >
        {/* grid + y labels */}
        {geo.yTicks.map((v) => (
          <g key={`y${v}`}>
            <line x1={M.left} x2={width - M.right} y1={geo.y(v)} y2={geo.y(v)} stroke="#0f172a" strokeOpacity={0.06} />
            <text x={M.left - 6} y={geo.y(v) + 4} textAnchor="end" fontSize={11} fill="#64748b" className="tabular">
              {v}
            </text>
          </g>
        ))}

        {/* risk-coloured area + line */}
        {shape ? (
          <>
            {shape.stops.length ? (
              <defs>
                <linearGradient id={`rg${gid}`} gradientUnits="userSpaceOnUse" x1={M.left} x2={M.left + geo.plotW} y1={0} y2={0}>
                  {shape.stops.map((st, i) => (
                    <stop key={i} offset={Math.max(0, Math.min(1, st.offset))} stopColor={st.color} />
                  ))}
                </linearGradient>
              </defs>
            ) : null}
            <path d={shape.area} fill={shape.stops.length ? `url(#rg${gid})` : '#64748b'} fillOpacity={shape.stops.length ? 0.26 : 0.12} />
            <path
              d={shape.line}
              fill="none"
              stroke={shape.stops.length ? `url(#rg${gid})` : '#64748b'}
              strokeWidth={2.25}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          </>
        ) : null}

        {/* bulletin core-zone elevation bounds */}
        {visibleBands.map((b) => (
          <g key={`b${b.el}`}>
            <line
              x1={M.left}
              x2={width - M.right}
              y1={geo.y(b.el)}
              y2={geo.y(b.el)}
              stroke="#0f172a"
              strokeOpacity={0.55}
              strokeDasharray="4 4"
              strokeWidth={1}
            >
              <title>{b.label}</title>
            </line>
            <text
              x={width - M.right - 2}
              y={geo.y(b.el) - 4}
              textAnchor="end"
              fontSize={10.5}
              fill="#334155"
              stroke="#fff"
              strokeWidth={3}
              paintOrder="stroke"
              className="tabular"
            >
              {b.el} m
            </text>
          </g>
        ))}

        {/* slope-class strip */}
        <rect x={M.left} y={stripY} width={geo.plotW} height={STRIP_H} rx={2} fill="#f1f5f9" />
        {slopeRuns
          .filter((r) => r.sc > 0)
          .map((r, i) => (
            <rect
              key={`s${i}`}
              x={r.x0}
              y={stripY}
              width={Math.max(1, r.x1 - r.x0)}
              height={STRIP_H}
              fill={SLOPE_STRIP_COLORS[r.sc]}
            />
          ))}

        {/* x labels */}
        {geo.xTicks.map((k) => (
          <text
            key={`x${k}`}
            x={geo.x(k * 1000)}
            y={height - 6}
            textAnchor={k === 0 ? 'start' : 'middle'}
            fontSize={11}
            fill="#64748b"
            className="tabular"
          >
            {k === 0 ? '0 km' : `${k}`}
          </text>
        ))}

        {/* your route: the part above your turnaround veiled, a line where you turn around */}
        {cutR != null ? (
          <rect x={cutR} y={M.top} width={Math.max(0, M.left + geo.plotW - cutR)} height={geo.plotH} fill="#fff" fillOpacity={0.62} pointerEvents="none" />
        ) : null}
        {editing || cutR != null ? (
          <g pointerEvents="none">
            <line x1={geo.x(detail.d[r1])} x2={geo.x(detail.d[r1])} y1={M.top} y2={geo.base} stroke="#0f172a" strokeWidth={1.5} strokeOpacity={0.75} />
            {editing ? (
              <>
                {/* finger-sized grab area: a drag starting here moves the handle, not the sheet */}
                <rect
                  x={geo.x(detail.d[r1]) - HANDLE_REACH}
                  y={M.top}
                  width={HANDLE_REACH * 2}
                  height={geo.plotH}
                  fill="transparent"
                  pointerEvents="all"
                  data-sheet-nodrag=""
                />
                <circle cx={geo.x(detail.d[r1])} cy={geo.y(detail.el[r1])} r={11} fill="#0f172a" stroke="#fff" strokeWidth={2.5} />
                <path
                  d={`M${geo.x(detail.d[r1]) - 3.5},${geo.y(detail.el[r1]) - 3.5}l-3,3.5l3,3.5M${geo.x(detail.d[r1]) + 3.5},${geo.y(detail.el[r1]) - 3.5}l3,3.5l-3,3.5`}
                  stroke="#fff"
                  strokeWidth={1.7}
                  fill="none"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </>
            ) : (
              <circle cx={geo.x(detail.d[r1])} cy={geo.y(detail.el[r1])} r={4.5} fill="#fff" stroke="#0f172a" strokeWidth={2.5} />
            )}
          </g>
        ) : null}

        {/* scrub cursor */}
        {sel != null ? (
          <g pointerEvents="none">
            <line
              x1={geo.x(detail.d[sel])}
              x2={geo.x(detail.d[sel])}
              y1={M.top}
              y2={stripY + STRIP_H}
              stroke="#0f172a"
              strokeOpacity={0.5}
              strokeWidth={1}
            />
            {editing ? null : (
              <circle
                cx={geo.x(detail.d[sel])}
                cy={geo.y(detail.el[sel])}
                r={5}
                fill="#fff"
                stroke={selCls && samples ? riskColor(selCls) : '#0f172a'}
                strokeWidth={2.5}
              />
            )}
          </g>
        ) : null}
      </svg>
    </div>
  );
}
