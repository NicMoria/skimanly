import { RISK_COLORS, SHADOW } from './colors';

/**
 * Canvas-drawn map images, registered lazily via MapLibre's `styleimagemissing` event.
 * Everything is drawn at PIXEL_RATIO and handed to MapLibre with { pixelRatio } so it stays crisp.
 */

export const PIXEL_RATIO = 2;

/** Cluster donut diameters (CSS px) per size bucket used in the icon-image expression. */
const DONUT_SIZES: Record<string, number> = { s: 32, m: 38, l: 44, x: 52 };
export const DONUT_PREFIX = 'donut-';
export const PEAK_ICON = 'summit-peak';

/** Twelfths: shares are quantised to 12 slices so only a few hundred distinct images can ever exist. */
const SLICES = 12;

function canvas(w: number, h: number): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = Math.ceil(w);
  c.height = Math.ceil(h);
  return c.getContext('2d');
}

/**
 * Cluster donut: white disc with a soft shadow, ringed by verdict shares
 * (red first, clockwise from 12 o'clock, then orange, green, unknown).
 * id = "donut-{s|m|l|x}-{green}-{orange}-{red}" with shares in twelfths.
 */
export function drawDonut(id: string): ImageData | null {
  const m = /^donut-([smlx])-(\d+)-(\d+)-(\d+)$/.exec(id);
  if (!m) return null;
  const d = DONUT_SIZES[m[1]] ?? 38;
  let g = Number(m[2]);
  let o = Number(m[3]);
  const r = Math.min(SLICES, Number(m[4]));
  // Rounding can overshoot 12 — trim green, then orange; red is never trimmed.
  let excess = g + o + r - SLICES;
  if (excess > 0) {
    const dg = Math.min(g, excess);
    g -= dg;
    excess -= dg;
    o = Math.max(0, o - excess);
  }
  const u = Math.max(0, SLICES - g - o - r);

  const pr = PIXEL_RATIO;
  const margin = 6;
  const size = (d + margin * 2) * pr;
  const ctx = canvas(size, size);
  if (!ctx) return null;
  const c = size / 2;
  const R = (d / 2) * pr;
  const ring = Math.max(4, d * 0.15) * pr;

  // disc + shadow
  ctx.save();
  ctx.shadowColor = SHADOW;
  ctx.shadowBlur = 6 * pr;
  ctx.shadowOffsetY = 1.5 * pr;
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(c, c, R, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // ring segments
  const segs: [number, string][] = [
    [r, RISK_COLORS.red],
    [o, RISK_COLORS.orange],
    [g, RISK_COLORS.green],
    [u, RISK_COLORS.unknown],
  ];
  const parts = segs.filter(([n]) => n > 0);
  const gap = parts.length > 1 ? 0.06 : 0;
  const rr = R - 1.5 * pr - ring / 2;
  let a = -Math.PI / 2;
  ctx.lineWidth = ring;
  ctx.lineCap = 'butt';
  for (const [n, color] of parts) {
    const span = (n / SLICES) * Math.PI * 2;
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.arc(c, c, rr, a + gap / 2, a + span - gap / 2);
    ctx.stroke();
    a += span;
  }
  return ctx.getImageData(0, 0, size, size);
}

/** White two-peak mountain glyph, drawn inside the selected (summit) marker. */
export function drawPeak(): ImageData | null {
  const pr = PIXEL_RATIO;
  const w = 14 * pr;
  const h = 12 * pr;
  const ctx = canvas(w, h);
  if (!ctx) return null;
  const p = (x: number, y: number): [number, number] => [x * pr, y * pr];
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.moveTo(...p(0.5, 11));
  ctx.lineTo(...p(5.4, 2.2));
  ctx.lineTo(...p(8.2, 7));
  ctx.lineTo(...p(9.8, 4.6));
  ctx.lineTo(...p(13.5, 11));
  ctx.closePath();
  ctx.fill();
  return ctx.getImageData(0, 0, w, h);
}
