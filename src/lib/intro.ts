/**
 * First-visit intro (src/components/IntroSplash.tsx). Kept outside the client component so the server layout can
 * inline the head script: it runs before first paint, so a returning visitor (or anyone who asked for reduced
 * motion) never sees even one frame of the splash.
 */
export const INTRO_KEY = 'skimanly-intro-v1';

/** When the CSS sequence has fully finished (exit included), in ms. Keep in sync with the timings in globals.css. */
export const INTRO_TOTAL_MS = 4700;

export const INTRO_HEAD_SCRIPT = `try{if(localStorage.getItem('${INTRO_KEY}')||matchMedia('(prefers-reduced-motion: reduce)').matches)document.documentElement.classList.add('intro-seen')}catch(e){}`;
