/**
 * Small, dependency-free formatting helpers for the UI.
 * All "calendar" logic is done in Europe/Zurich because bulletins and forecasts are Swiss-local.
 */

export const ZURICH = 'Europe/Zurich';

/** 'YYYY-MM-DDTHH:mm' of `now` (ms) in Europe/Zurich, as Open-Meteo's local hourly times. */
export function zurichLocalTime(now: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ZURICH,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(now));
  const g = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour')}:${g('minute')}`;
}

/** YYYY-MM-DD of `d` in Europe/Zurich. */
export function zurichDate(d: Date = new Date()): string {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: ZURICH,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

/** Adds `n` calendar days to a YYYY-MM-DD string. */
export function addDays(ymd: string, n: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

export interface DayOption {
  offset: number; // 0 = today
  date: string; // YYYY-MM-DD (Zurich)
  label: string; // "Today", "Tomorrow", "Fri 12"
  long: string; // "Fri 12 Dec"
}

export function dayOptions(now: Date = new Date(), count = 7): DayOption[] {
  const today = zurichDate(now);
  return Array.from({ length: count }, (_, i) => {
    const date = addDays(today, i);
    const dt = new Date(`${date}T12:00:00Z`);
    const wd = dt.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
    const dm = dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
    const label = i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : `${wd} ${dt.getUTCDate()}`;
    return { offset: i, date, label, long: `${wd} ${dm}` };
  });
}

/** "17:00" in Zurich time. */
export function fmtClock(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: ZURICH });
}

/** Local ISO without offset (e.g. Open-Meteo "2026-12-09T07:58") → "07:58". */
export function fmtLocalClock(localIso: string | null | undefined): string {
  if (!localIso) return '';
  const m = /T(\d{2}:\d{2})/.exec(localIso);
  return m ? m[1] : '';
}

/** "today 17:00", "tomorrow 17:00", "Thu 17:00". */
export function fmtRelativeDayTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const day = zurichDate(d);
  const today = zurichDate(now);
  const clock = fmtClock(iso);
  if (day === today) return `today ${clock}`;
  if (day === addDays(today, 1)) return `tomorrow ${clock}`;
  if (day === addDays(today, -1)) return `yesterday ${clock}`;
  const wd = d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: ZURICH });
  return `${wd} ${clock}`;
}

/** "5 min ago", "2 h ago". */
export function fmtAge(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return '';
  const min = Math.max(0, Math.round((now.getTime() - t) / 60000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} days ago`;
}

export function fmtM(m: number | null | undefined): string {
  if (m == null || !Number.isFinite(m)) return '–';
  return `${Math.round(m)} m`;
}

export function fmtKm(km: number | null | undefined): string {
  if (km == null || !Number.isFinite(km)) return '–';
  return `${km >= 10 ? Math.round(km) : Math.round(km * 10) / 10} km`;
}

export function fmtTemp(t: number | null | undefined): string {
  if (t == null || !Number.isFinite(t)) return '–';
  const r = Math.round(t);
  return `${r === 0 ? 0 : r}°`;
}

export function fmtCm(cm: number | null | undefined): string {
  if (cm == null || !Number.isFinite(cm)) return '–';
  return `${Math.round(cm)} cm`;
}

export function fmtSignedCm(cm: number | null | undefined): string {
  if (cm == null || !Number.isFinite(cm)) return '–';
  const r = Math.round(cm);
  if (r === 0) return '±0 cm';
  return `${r > 0 ? '+' : '−'}${Math.abs(r)} cm`;
}

/** Great-circle distance in km. */
export function distanceKm(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const R = 6371;
  const toRad = Math.PI / 180;
  const dLat = (bLat - aLat) * toRad;
  const dLon = (bLon - aLon) * toRad;
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(aLat * toRad) * Math.cos(bLat * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

export type DifficultyBucket = 'L' | 'WS' | 'ZS' | 'S+';
export const DIFFICULTY_BUCKETS: DifficultyBucket[] = ['L', 'WS', 'ZS', 'S+'];

/** SAC ski scale → coarse bucket. "WS+" → "WS", "S-"/"SS"/"AS"/"EX" → "S+". "" → null. */
export function difficultyBucket(d: string | null | undefined): DifficultyBucket | null {
  if (!d) return null;
  const base = d.trim().toUpperCase().replace(/[+\-=]/g, '');
  if (!base) return null;
  if (base === 'L') return 'L';
  if (base === 'WS') return 'WS';
  if (base === 'ZS') return 'ZS';
  if (/^(S|SS|AS|EX)$/.test(base)) return 'S+';
  return null;
}

export type GainBucket = 'lt800' | '800to1200' | 'gt1200';
export const GAIN_BUCKETS: { id: GainBucket; label: string }[] = [
  { id: 'lt800', label: '< 800 m' },
  { id: '800to1200', label: '800–1200 m' },
  { id: 'gt1200', label: '> 1200 m' },
];

export function gainBucket(g: number): GainBucket {
  if (g < 800) return 'lt800';
  if (g <= 1200) return '800to1200';
  return 'gt1200';
}

/** Plain-language elevation band, e.g. "above 2400 m", "below 2200 m", "2000–2600 m", "above the treeline". */
export function fmtElevationBand(b: { lo?: number; hi?: number; treeline?: boolean }): string {
  const lo = b.lo;
  const hi = b.hi;
  if (b.treeline && lo != null && hi == null) return 'above the treeline';
  if (b.treeline && hi != null && lo == null) return 'below the treeline';
  if (lo != null && hi != null) return `${lo}–${hi} m`;
  if (lo != null) return `above ${lo} m`;
  if (hi != null) return `below ${hi} m`;
  return 'all elevations';
}
