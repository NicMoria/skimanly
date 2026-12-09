'use client';

import { ASPECTS, type Aspect } from '@/lib/types';

/**
 * 8-sector aspect rose.
 *  - Filled wedge: where the route has ≥30° terrain, radius ∝ √(metres) — "where the steep bits face".
 *  - Outlined wedge: aspects named by today's bulletin problems — "where the snowpack is critical".
 * Overlap = steep terrain on a critical aspect, which is exactly what to look for.
 */
export default function AspectRose({
  weights,
  critical,
  size = 148,
}: {
  weights: number[]; // 8 values (metres), index = ASPECTS order
  critical: boolean[]; // 8 flags
  size?: number;
}) {
  const c = size / 2;
  const R = c - 18; // room for N/E/S/W labels
  const max = Math.max(0, ...weights);
  const toXY = (deg: number, r: number) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return [c + r * Math.cos(a), c + r * Math.sin(a)] as const;
  };
  const wedge = (i: number, r: number) => {
    const a0 = i * 45 - 22.5;
    const a1 = i * 45 + 22.5;
    const [x0, y0] = toXY(a0, r);
    const [x1, y1] = toXY(a1, r);
    return `M ${c} ${c} L ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)} Z`;
  };

  const steep = ASPECTS.filter((_, i) => weights[i] > 0);
  const crit = ASPECTS.filter((_, i) => critical[i]);
  const describe = (list: Aspect[]) => (list.length ? list.join(', ') : 'none');
  const label = `Aspect rose. Route's slopes of 30° or more face: ${describe(steep)}. Critical aspects in today's bulletin: ${crit.length === 8 ? 'all aspects' : describe(crit)}.`;

  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} className="shrink-0">
      {/* base sectors */}
      {ASPECTS.map((a, i) => (
        <path key={`bg${a}`} d={wedge(i, R)} fill="#f1f5f9" stroke="#fff" strokeWidth={1.5} />
      ))}
      {/* rings */}
      <circle cx={c} cy={c} r={R * 0.5} fill="none" stroke="#0f172a" strokeOpacity={0.06} />
      {/* route steepness (filled) */}
      {ASPECTS.map((a, i) => {
        const w = weights[i];
        if (!(w > 0) || max <= 0) return null;
        const r = R * (0.28 + 0.72 * Math.sqrt(w / max));
        return <path key={`w${a}`} d={wedge(i, r)} fill="#334155" fillOpacity={0.82} stroke="#fff" strokeWidth={1.5} />;
      })}
      {/* bulletin critical aspects (outlined); all eight → one ring */}
      {critical.every(Boolean) ? (
        <circle cx={c} cy={c} r={R - 1.5} fill="none" stroke="#e11d48" strokeWidth={2.5} />
      ) : null}
      {ASPECTS.map((a, i) =>
        critical[i] && !critical.every(Boolean) ? (
          <path
            key={`c${a}`}
            d={wedge(i, R - 1.5)}
            fill="none"
            stroke="#e11d48"
            strokeWidth={2.5}
            strokeLinejoin="round"
          />
        ) : null,
      )}
      {/* labels */}
      {(['N', 'E', 'S', 'W'] as const).map((a, k) => {
        const [x, y] = toXY(k * 90, R + 10);
        return (
          <text key={a} x={x} y={y + 4} textAnchor="middle" fontSize={11} fontWeight={600} fill="#64748b">
            {a}
          </text>
        );
      })}
    </svg>
  );
}
