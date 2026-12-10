/** Test fixtures for the "turn around before the red part" suggestion (src/lib/trim.ts suggestTurn). */
import type { SlopeClass, TourDetail } from '@/lib/types';

/**
 * A straight N-facing climb, `n` samples `step` m apart, from `el0` rising `rise` m per sample. `steep` gives each
 * sample's slope class (on and next to the track); ri: region index per sample (default all 0 = REGION).
 */
export function climbTrack(opts: {
  n?: number;
  step?: number;
  el0?: number;
  rise?: number;
  steep: (i: number) => SlopeClass;
  ri?: (i: number) => number;
  id?: string;
}): TourDetail {
  const { n = 80, step = 30, el0 = 1800, rise = 15, steep, ri = () => 0, id = 'st-synth' } = opts;
  const idx = Array.from({ length: n }, (_, i) => i);
  const lat = idx.map((i) => 46.5 + i * 0.0003);
  const lon = idx.map(() => 8);
  const el = idx.map((i) => el0 + i * rise);
  return {
    id,
    name: 'Synthetic',
    route: '',
    difficulty: '', // no grade cap
    time: '',
    km: ((n - 1) * step) / 1000,
    gain: (n - 1) * rise,
    sacUrl: '',
    start: { lat: lat[0], lon: lon[0], label: 'Start', el: el[0] },
    summit: { lat: lat[n - 1], lon: lon[n - 1], label: 'Summit', el: el[n - 1] },
    lat,
    lon,
    el,
    d: idx.map((i) => i * step),
    asp: idx.map(() => 0), // N
    sc: idx.map(steep),
    nc: idx.map(steep),
    ri: idx.map(ri),
    wz: [],
    stations: [],
  };
}

