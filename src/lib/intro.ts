/**
 * The intro (src/components/IntroSplash.tsx) plays on every load of the app; a tap or a key skips it. Kept outside
 * the client component so the server layout can inline the head script: it runs before first paint, so anyone who
 * asked for reduced motion never sees even one frame of the splash.
 */

/** When the CSS sequence has fully finished (exit included), in ms. Keep in sync with the timings in globals.css. */
export const INTRO_TOTAL_MS = 4700;

export const INTRO_HEAD_SCRIPT = `try{if(matchMedia('(prefers-reduced-motion: reduce)').matches)document.documentElement.classList.add('intro-off')}catch(e){}`;
