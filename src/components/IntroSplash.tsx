'use client';

import { useEffect, useId, useState } from 'react';
import { INTRO_KEY, INTRO_TOTAL_MS } from '@/lib/intro';

/*
 * The alpine start, in under five seconds: stars fade as alpenglow hits the summit, a skin track zig-zags up the
 * shaded face, the summit flashes, one bold line carves down the lit face and runs on under the name.
 * Pure CSS (globals.css, `.intro*`), so it plays from the server HTML before the app has hydrated. This component
 * only lets a tap or a key skip it, remembers that it was seen, and removes it from the DOM afterwards.
 * The map loads underneath the whole time.
 */

// Skin track: switchbacks up the shaded (west) face to the summit at (205, 70).
const SKIN =
  'M96 294 L186 268 L118 246 L184 222 L154 200 L192 178 L172 162 L196 140 L194 124 L200 104 L205 74';
// Descent: S-turns down the lit face, opening up as it gets faster, then out of the frame towards the name.
const CARVE =
  'M205 72 C 220 86, 232 100, 226 112 S 204 132, 208 146 S 252 170, 250 184 S 210 206, 214 222 S 290 246, 286 262 S 246 290, 230 320';

const STARS: [number, number, number][] = [
  [34, 40, 1.2], [72, 92, 0.9], [118, 30, 1.1], [150, 74, 0.8], [262, 36, 1.3],
  [300, 84, 0.9], [338, 46, 1.1], [372, 110, 0.8], [52, 150, 0.8], [352, 160, 1],
];

export default function IntroSplash() {
  const [state, setState] = useState<'show' | 'skip' | 'gone'>('show');
  // Unique SVG ids: url(#…) resolves to the first match in the document, so never share them.
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const id = (name: string) => `intro-${name}-${uid}`;

  useEffect(() => {
    // The head script marks returning visitors (and reduced motion) before first paint; CSS already hides it.
    if (document.documentElement.classList.contains('intro-seen')) {
      setState('gone');
      return;
    }
    try {
      localStorage.setItem(INTRO_KEY, '1');
    } catch {
      /* private mode: it simply plays again next time */
    }
    const done = window.setTimeout(() => setState('gone'), INTRO_TOTAL_MS);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') setState((s) => (s === 'show' ? 'skip' : s));
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(done);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  useEffect(() => {
    if (state !== 'skip') return;
    const t = window.setTimeout(() => setState('gone'), 320);
    return () => window.clearTimeout(t);
  }, [state]);

  if (state === 'gone') return null;

  return (
    <div
      className={state === 'skip' ? 'intro is-skipping' : 'intro'}
      aria-hidden="true"
      onPointerDown={() => setState((s) => (s === 'show' ? 'skip' : s))}
    >
      <svg className="intro-art" viewBox="0 0 400 320" fill="none">
        <defs>
          <linearGradient id={id('lit')} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#FFB07A" />
            <stop offset="0.32" stopColor="#F07A6A" />
            <stop offset="0.68" stopColor="#6E4A6E" />
            <stop offset="1" stopColor="#23385A" />
          </linearGradient>
          <linearGradient id={id('shade')} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#2B4166" />
            <stop offset="1" stopColor="#15243B" />
          </linearGradient>
          {/* The snow field runs off the artwork to the screen edges and down behind the name. */}
          <linearGradient id={id('ground')} gradientUnits="userSpaceOnUse" x1="0" y1="290" x2="0" y2="760">
            <stop offset="0" stopColor="#21385A" />
            <stop offset="1" stopColor="#12223A" />
          </linearGradient>
          <mask id={id('skin')} maskUnits="userSpaceOnUse" x="0" y="0" width="400" height="320">
            <path className="intro-skin-reveal" d={SKIN} pathLength={1} stroke="#fff" strokeWidth={9} strokeLinecap="round" strokeLinejoin="round" />
          </mask>
        </defs>

        <g className="intro-stars" fill="#EEF3F8">
          {STARS.map(([x, y, r]) => (
            <circle key={`${x}-${y}`} cx={x} cy={y} r={r} />
          ))}
        </g>

        {/* far range (runs past the artwork to the screen edges) */}
        <path
          d="M-2000 320 L-2000 242 L-180 236 L-120 214 L-60 238 L0 246 L28 226 L50 238 L80 204 L106 222 L126 212 L160 246 L250 246 L300 198 L322 214 L346 190 L376 222 L400 208 L460 236 L520 214 L580 240 L640 226 L2400 240 L2400 320 Z"
          fill="#142740"
        />

        {/* the peak: shaded west face, east face that catches the first light */}
        <path d="M30 300 L100 228 L128 238 L168 150 L182 158 L205 70 L192 300 Z" fill={`url(#${id('shade')})`} />
        <path d="M205 70 L262 160 L280 150 L372 300 L192 300 Z" fill="#23385A" />
        <path className="intro-glow" d="M205 70 L262 160 L280 150 L372 300 L192 300 Z" fill={`url(#${id('lit')})`} />
        <path d="M205 70 L192 300" stroke="#EEF3F8" strokeOpacity={0.1} strokeWidth={1} />
        <path d="M168 150 L160 196 M128 238 L137 262 M182 158 L178 182" stroke="#EEF3F8" strokeOpacity={0.16} strokeWidth={1.5} strokeLinecap="round" />
        <path d="M205 70 L218 92 L212 90 L206 104 L199 94 L191 100 Z" fill="#E8EEF6" />

        {/* foreground snow, full-bleed */}
        <path d="M-2000 2400 L-2000 298 Q -1000 290 0 296 Q 90 284 200 296 T 400 290 Q 1000 296 2400 292 L2400 2400 Z" fill={`url(#${id('ground')})`} />
        <path d="M-2000 298 Q -1000 290 0 296 Q 90 284 200 296 T 400 290 Q 1000 296 2400 292" stroke="#EEF3F8" strokeOpacity={0.18} strokeWidth={1.2} />

        {/* up: the skin track, drawn like a swisstopo ski-route line */}
        <path
          d={SKIN}
          mask={`url(#${id('skin')})`}
          stroke="#EEF3F8"
          strokeWidth={2.2}
          strokeDasharray="4 4.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle className="intro-burst" cx={205} cy={70} r={10} stroke="#FFC48F" strokeWidth={2} />

        {/* down: one carve */}
        <path className="intro-carve intro-carve-glow" d={CARVE} pathLength={1} stroke="#FFD2B0" strokeOpacity={0.35} strokeWidth={9} strokeLinecap="round" />
        <path className="intro-carve" d={CARVE} pathLength={1} stroke="#FFFFFF" strokeWidth={3.5} strokeLinecap="round" />
      </svg>

      <div className="intro-word">
        <div className="intro-name">Skimanly</div>
        <svg className="intro-underline" viewBox="0 0 240 12" fill="none" preserveAspectRatio="none">
          <path d="M2 8 C 70 2, 150 2, 238 7" pathLength={1} stroke="#FFFFFF" strokeWidth={3} strokeLinecap="round" />
        </svg>
        <p className="intro-tag">Earn your turns.</p>
      </div>
    </div>
  );
}
