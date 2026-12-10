/**
 * Snow-quality estimate ("is it still powder?") from SLF new snow (TourSnow) and the weather model's recent hours at
 * the summit (WeatherForecast.past + hourly). Pure and isomorphic.
 *
 * SLF's daily new snow (HN_1D) for date D covers the 24 h to ≈07:00 on D, so it is anchored first: the window "since
 * it snowed" starts no later than 07:00 of SLF's last snow day, and model snow after 07:00 of SLF's newest day (which
 * can be yesterday until SLF publishes today's figure) is treated as not covered yet.
 *
 * This is about snow QUALITY only. It must never feed the risk engine or a verdict: the best powder often comes with
 * the highest avalanche danger (new snow, cold, wind).
 */
import { zurichDate, zurichLocalTime } from './format';
import { dailyMeans, LAST_SNOW_MIN_CM, type TourSnow } from './routes';
import type { WeatherForecast } from './types';

// ─────────────────────────── thresholds ───────────────────────────

/** Model hour counts as snowing from this snowfall (cm). */
export const SNOW_HOUR_MIN_CM = 0.2;
/** Snowy hours this close (h without snow in between) belong to the same snowfall. */
export const SNOW_EVENT_GAP_H = 6;
/**
 * Model snowfalls smaller than this (cm) are ignored when picking the snowfall the window starts from. With SLF data
 * the snowfall that overlaps SLF's storm is used instead, so a later flurry of any size can't move the window.
 */
export const SNOW_EVENT_MIN_CM = 1;
/**
 * Rain, warmth and sun count when less than this much model snow (cm, ≈ 15–40 cm measured) fell after them: a crust
 * or moist layer under less new snow than that still spoils the powder. With SLF data only model snow up to the end of
 * SLF's storm counts (later model snow isn't confirmed by SLF), so a later flurry never hides them.
 */
export const BURY_CM = 10;
/** A crust from before the snowfall (rain or warmth) no longer matters under this much SLF new snow (cm). */
export const POWDER_CRUST_COVER_CM = 20;
/** The model history must reach this close to now (h), else it is incomplete. */
export const HISTORY_MAX_GAP_H = 2;
/** Model hours this long before SLF's storm day still belong to the storm (the model's timing is rough). */
export const STORM_SLACK_H = 6;
/** Open-Meteo's fixed snow ratio: cm of snow per mm of water. */
export const MODEL_CM_PER_MM = 0.7;
/** Hours colder than this count no rain. */
export const RAIN_TEMP_C = -1;
/** SLF's new-snow day ends at about this local time. */
export const SLF_DAY_END_H = 7;

export const POWDER_RAIN_MM = 1;
export const POWDER_WARM_C = 1;
/** Snow-surface temperature from which the surface counts as moist (sensor ±1 °C). */
export const POWDER_TSS_C = -0.5;
/** A station this far below the summit or higher speaks for the upper route. */
export const POWDER_TSS_BELOW_TOP_M = 300;
export const POWDER_GUST_UNLIKELY_KMH = 70;
export const POWDER_GUST_MAYBE_KMH = 45;
/** Gusts at a flat, sheltered station (ridge wind is stronger). */
export const POWDER_STATION_GUST_KMH = 50;
/** Sun since the snowfall: Nov–Jan and Feb need sunH and tMax; Mar and later sunH only. */
export const POWDER_SUN_H_WINTER = 3;
export const POWDER_SUN_TMAX_NOV_JAN_C = -4;
export const POWDER_SUN_TMAX_FEB_C = -10;
export const POWDER_SUN_H_SPRING = 2;
export const POWDER_OLD_DAYS = 3;
/** No fresh snow when the last day with ≥ 5 cm is older than this. */
export const POWDER_NONE_DAYS = 6;
export const POWDER_MIN_STORM_CM = 10;
/** Days with at least this mean new snow belong to the same storm. */
export const STORM_DAY_MIN_CM = 2;
/** Model snowfall (cm) after SLF's newest day ended (not in its figures yet): no "No fresh snow" claim. */
export const LATE_SNOW_CM = 2;
/** SLF daily snow older than this (days before today) is out of date. */
export const DAILY_MAX_LAG_DAYS = 1;

// ─────────────────────────── recent weather ───────────────────────────

/**
 * The model's recent hours at the summit. The snowfall is the model's snowfall that overlaps SLF's storm (when SLF data
 * is given and one does), else its last snowfall ≥ SNOW_EVENT_MIN_CM. "Since the snowfall" starts at the earlier of its
 * end + 1 h and 07:00 of SLF's last snow day, clamped to the available hours.
 */
export interface RecentWindow {
  from: string; // first hour of the window (local 'YYYY-MM-DDTHH:mm')
  to: string; // last hour ≤ now
  snowStart: string | null; // the snowfall (see above), null if none
  snowEnd: string | null;
  /** First hour "since the snowfall" (null while the model is still snowing and SLF data doesn't start it earlier). */
  sinceFrom: string | null;
  sinceHours: number; // hours from sinceFrom to `to` (whole window without a snowfall, 0 while still snowing)
  /**
   * °C at the summit over the hours from windFrom with less than BURY_CM of model snow after them (the snowfall's
   * last hours and everything since; a later flurry doesn't hide them).
   */
  tMax: number;
  fzlMax: number; // freezing level (m), same hours as tMax
  /** First hour of the gusts: the earlier of the snowfall's start and the start of SLF's storm (its first day's 24 h). */
  windFrom: string;
  gustMax: number; // km/h at the summit, from windFrom
  sunH: number; // sunshine (h), same hours as tMax
  rainMm: number; // rain (mm), same hours as tMax
  /** Rain (mm) and max °C before the snowfall started (windFrom) in hours not buried by BURY_CM: a crust under it. */
  underRainMm: number;
  underTMax: number | null;
  /**
   * The hours reach back to the start of SLF's last snow day (07:00 the day before) and up to within
   * HISTORY_MAX_GAP_H of now. Without that the window can't see everything since it snowed.
   */
  complete: boolean;
  /** The hours reach up to within HISTORY_MAX_GAP_H of now. */
  upToNow: boolean;
  /** Start of the hours SLF's daily figures don't cover yet: 07:00 of SLF's newest day (`snow.lastDate`), else today. */
  lateFrom: string;
  /** Model snowfall (cm, 0.7 cm/mm) after lateFrom. */
  lateSnowCm: number;
}

interface Hour {
  t: string;
  ms: number;
  temp: number;
  gust: number;
  fzl: number;
  snow: number;
  precip: number;
  sun: number;
}

const H = 3600_000;
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const num0 = (v: unknown) => (fin(v) ? v : 0);
const r1 = (v: number) => Math.round(v * 10) / 10;

export { zurichLocalTime };

const dayEnd = (ymd: string) => `${ymd}T${String(SLF_DAY_END_H).padStart(2, '0')}:00`;
const addDays = (ymd: string, k: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + k * 86400_000).toISOString().slice(0, 10);

/**
 * SLF's last storm: consecutive days with a mean ≥ STORM_DAY_MIN_CM ending at the last day with ≥ LAST_SNOW_MIN_CM.
 * `first`/`last` are its dates (hnDays end at snow.lastDate), null without lastDate. null without such a day.
 */
function slfStorm(snow: TourSnow): { cm: number; days: number; first: string | null; last: string | null } | null {
  const hnDays =
    snow.hnDays ?? dailyMeans(snow.stations.slice(0, 2), Math.max(0, ...snow.stations.map((s) => s.hn?.length ?? 0)));
  const n = hnDays.length;
  const dateAt = (i: number) => (snow.lastDate ? addDays(snow.lastDate, i - (n - 1)) : null);
  for (let i = n - 1; i >= 0; i--) {
    const v = hnDays[i];
    if (v == null || v < LAST_SNOW_MIN_CM) continue;
    let cm = 0;
    let j = i;
    for (; j >= 0; j--) {
      const w = hnDays[j];
      if (w == null || w < STORM_DAY_MIN_CM) break;
      cm += w;
    }
    return { cm, days: i - j, first: dateAt(j + 1), last: dateAt(i) };
  }
  return null;
}

function maxOf(hours: readonly Hour[], key: 'temp' | 'gust' | 'fzl'): number {
  let m = -Infinity;
  for (const h of hours) if (fin(h[key]) && h[key] > m) m = h[key];
  return m;
}

/**
 * The model's hours up to now (the 3 past days + today so far) at the summit, summarised since the snowfall.
 * With `snow` (the tour's SLF estimate) the window is anchored to SLF: the snowfall is the one that overlaps SLF's
 * storm, "since" starts no later than 07:00 of SLF's last snow day, gusts count from the start of SLF's storm, and the
 * snow SLF doesn't cover yet is counted after 07:00 of SLF's newest day. Rain, warmth and sun count wherever less than
 * BURY_CM of model snow fell after them, so a small later flurry can't hide them.
 * null without `past` (older responses) or without usable hours.
 */
export function recentWeather(
  f: WeatherForecast | null | undefined,
  now: number,
  snow?: TourSnow | null,
): RecentWindow | null {
  const past = f?.past;
  if (!past || !Array.isArray(past.time)) return null;
  const nowLocal = zurichLocalTime(now);
  // Precipitation, snowfall and sun are sums over the hour before their label, so the hour in progress is the next
  // label: it is read too (its forecast), so rain falling now isn't missed.
  const nowCeil = new Date(Math.ceil(Date.parse(`${nowLocal}:00Z`) / H) * H).toISOString().slice(0, 16);
  const hours: Hour[] = [];
  const push = (t: unknown, temp: unknown, gust: unknown, fzl: unknown, snow: unknown, precip: unknown, sun: unknown) => {
    if (typeof t !== 'string' || t.length < 16) return;
    const key = t.slice(0, 16);
    if (key > nowCeil) return;
    if (hours.length && key <= hours[hours.length - 1].t) return; // overlap or out of order
    const ms = Date.parse(`${key}:00Z`); // local clock read as UTC: only differences are used
    if (!Number.isFinite(ms)) return;
    hours.push({
      t: key,
      ms,
      temp: fin(temp) ? temp : NaN,
      gust: fin(gust) ? gust : NaN,
      fzl: fin(fzl) ? fzl : NaN,
      snow: Math.max(0, num0(snow)),
      precip: Math.max(0, num0(precip)),
      sun: Math.max(0, num0(sun)),
    });
  };
  for (let i = 0; i < past.time.length; i++) {
    push(past.time[i], past.temp?.[i], past.gust?.[i], past.freezingLevel?.[i], past.snowfall?.[i], past.precip?.[i], past.sun?.[i]);
  }
  const hr = f.hourly;
  if (hr && Array.isArray(hr.time)) {
    for (let i = 0; i < hr.time.length; i++) {
      push(hr.time[i], hr.temp?.[i], hr.gust?.[i], hr.freezingLevel?.[i], hr.snowfall?.[i], hr.precip?.[i], hr.sun?.[i]);
    }
  }
  if (!hours.length) return null;

  // Snowfalls: runs of snowy hours, gaps ≤ 6 h merged.
  const events: { start: number; end: number }[] = [];
  for (let i = 0; i < hours.length; i++) {
    if (hours[i].snow < SNOW_HOUR_MIN_CM) continue;
    const cur = events[events.length - 1];
    if (cur && (hours[i].ms - hours[cur.end].ms) / H - 1 <= SNOW_EVENT_GAP_H) cur.end = i;
    else events.push({ start: i, end: i });
  }
  const cm = (e: { start: number; end: number }) => hours.slice(e.start, e.end + 1).reduce((s, h) => s + h.snow, 0);

  // SLF's storm: it ended at 07:00 of its last day and began at 07:00 the day before its first day.
  let stormTo: string | null = null;
  let stormFrom: string | null = null;
  let stormSlack: string | null = null;
  if (snow) {
    const storm = slfStorm(snow);
    const lastDay = storm?.last ?? snow.lastSnowDate;
    const firstDay = storm?.first ?? lastDay;
    if (lastDay && firstDay) {
      stormTo = dayEnd(lastDay);
      stormFrom = dayEnd(addDays(firstDay, -1));
      stormSlack = new Date(Date.parse(`${stormFrom}:00Z`) - STORM_SLACK_H * H).toISOString().slice(0, 16);
    }
  }

  // The snowfall: the model's snowfalls that overlap SLF's storm (a little slack before it), else its last one
  // ≥ SNOW_EVENT_MIN_CM. A later flurry never replaces the storm's snowfall.
  let ev: { start: number; end: number } | null = null;
  if (stormSlack != null && stormTo != null) {
    const lo = stormSlack;
    const hi = stormTo;
    const overlap = events.filter((e) => hours[e.end].t >= lo && hours[e.start].t <= hi && cm(e) >= SNOW_EVENT_MIN_CM);
    if (overlap.length) ev = { start: overlap[0].start, end: overlap[overlap.length - 1].end };
  }
  if (!ev) {
    for (let k = events.length - 1; k >= 0; k--) {
      if (cm(events[k]) >= SNOW_EVENT_MIN_CM) {
        ev = events[k];
        break;
      }
    }
  }
  /** Index of the first hour at or after `key` (0 when every hour is later, hours.length when none is). */
  const at = (key: string) => {
    const i = hours.findIndex((h) => h.t >= key);
    return i < 0 ? hours.length : i;
  };

  const last = hours.length - 1;
  let sinceStart = ev ? ev.end + 1 : 0;
  if (stormTo != null) sinceStart = Math.min(sinceStart, at(stormTo));
  let windStart = ev ? ev.start : 0;
  if (stormFrom != null) windStart = Math.min(windStart, at(stormFrom));
  windStart = Math.min(windStart, last);
  const since = hours.slice(sinceStart);
  // Rain, warmth, freezing level and sun count wherever less than BURY_CM fell after the hour. With SLF data only model
  // snow up to SLF's storm end buries (SLF saw less than 5 cm a day after it). From the storm's start they are "since
  // it snowed"; before it, a crust under the new snow.
  const buries = (h: Hour) => stormTo == null || h.t <= stormTo;
  const after: number[] = new Array(hours.length).fill(0);
  for (let i = last - 1; i >= 0; i--) after[i] = after[i + 1] + (buries(hours[i + 1]) ? hours[i + 1].snow : 0);
  const exposed = hours.filter((_, i) => i >= windStart && after[i] < BURY_CM); // never empty: the last hour
  const under = hours.filter((_, i) => i < windStart && after[i] < BURY_CM);
  const rainOf = (h: Hour) => (h.temp <= RAIN_TEMP_C ? 0 : Math.max(0, h.precip - h.snow / MODEL_CM_PER_MM)); // no temperature: counts
  const underTMax = maxOf(under, 'temp');
  const underRainMm = under.reduce((s, h) => s + rainOf(h), 0);
  const tMax = maxOf(exposed, 'temp');
  const fzlMax = maxOf(exposed, 'fzl');
  const gustMax = maxOf(hours.slice(windStart), 'gust');
  if (!fin(tMax) || !fin(fzlMax) || !fin(gustMax)) return null;

  let sunH = 0;
  let rainMm = 0;
  for (const h of exposed) {
    sunH += h.sun;
    rainMm += rainOf(h);
  }
  // Complete: the hours reach back to the start of SLF's last snow day and up to (nearly) now.
  const lastSnowDay = stormTo ? stormTo.slice(0, 10) : null;
  const reachesStorm = !lastSnowDay || hours[0].t <= dayEnd(addDays(lastSnowDay, -1));
  const upToNow = (Date.parse(`${nowLocal}:00Z`) - hours[last].ms) / H <= HISTORY_MAX_GAP_H;
  // Snow SLF's daily figures don't cover yet: after 07:00 of its newest day (never later than 07:00 today).
  const today = nowLocal.slice(0, 10);
  const lateDay = snow?.lastDate && snow.lastDate < today ? snow.lastDate : today;
  const lateFrom = dayEnd(lateDay);
  const lateSnowCm = hours.filter((h) => h.t > lateFrom).reduce((s, h) => s + h.snow, 0);

  return {
    from: hours[0].t,
    to: hours[last].t,
    snowStart: ev ? hours[ev.start].t : null,
    snowEnd: ev ? hours[ev.end].t : null,
    sinceFrom: since.length ? since[0].t : null,
    sinceHours: since.length,
    tMax: r1(tMax),
    fzlMax: Math.round(fzlMax),
    windFrom: hours[windStart].t,
    gustMax: Math.round(gustMax),
    sunH: r1(sunH),
    rainMm: r1(rainMm),
    underRainMm: r1(underRainMm),
    underTMax: fin(underTMax) ? r1(underTMax) : null,
    complete: reachesStorm && upToNow,
    upToNow,
    lateFrom,
    lateSnowCm: r1(lateSnowCm),
  };
}

// ─────────────────────────── powder estimate ───────────────────────────

export type PowderState = 'likely' | 'maybe' | 'unlikely' | 'none' | 'unknown';

export interface PowderEstimate {
  state: PowderState;
  label: string;
  reason: string;
}

const LABEL: Record<PowderState, string> = {
  likely: 'Powder likely',
  maybe: 'Maybe powder',
  unlikely: 'Probably no powder',
  none: 'No fresh snow',
  unknown: 'Powder: not enough data',
};

const r50 = (v: number) => Math.round(v / 50) * 50;
const dayMs = (ymd: string) => Date.parse(`${ymd}T00:00:00Z`);
const daysBetween = (from: string, to: string) => Math.round((dayMs(to) - dayMs(from)) / 86400_000);

/**
 * Why "No fresh snow" can't be claimed, or null: snow may have fallen that SLF's daily figures (24 h to ≈07:00 of
 * `snow.lastDate`) don't show yet. That is the case when the model has ≥ LATE_SNOW_CM after SLF's newest day ended,
 * when a station's depth rose ≥ LAST_SNOW_MIN_CM in 24 h, or when SLF's newest day is before today and no model
 * history covers the hours since (no `recent`, or one not counted from 07:00 of that day).
 */
function lateSnow(snow: TourSnow, recent: RecentWindow | null, today: string) {
  const behind = !!snow.lastDate && snow.lastDate < today;
  const slfEnd = dayEnd(behind ? (snow.lastDate as string) : today);
  const covered =
    !!recent && fin(recent.lateSnowCm) && recent.from <= slfEnd && recent.lateFrom <= slfEnd && recent.upToNow !== false;
  return {
    behind,
    model: !!recent && fin(recent.lateSnowCm) && recent.lateSnowCm >= LATE_SNOW_CM,
    rise: snow.stations.some((s) => fin(s.hs24) && s.hs24 >= LAST_SNOW_MIN_CM),
    uncovered: !covered,
  };
}

function lateSnowDoubt(snow: TourSnow, recent: RecentWindow | null, today: string, now: number): string | null {
  const l = lateSnow(snow, recent, today);
  // Without a model history up to now even today's hours since 07:00 are unseen.
  if (!(l.model || l.rise || l.uncovered)) return null;
  const behind = l.behind;
  const beforeDayEnd = Number(zurichLocalTime(now).slice(11, 13)) < SLF_DAY_END_H;
  return behind && beforeDayEnd
    ? 'Snow may have fallen since SLF’s last daily figure; check again after 07:00.'
    : 'Snow may have fallen since SLF’s last daily figure; it isn’t in the data yet.';
}

/**
 * Powder estimate for a tour (lo/hi = track min/max, el = summit). `recent` is the model at the summit, best from
 * `recentWeather(forecast, now, snow)` with the same `snow`. 'likely' needs every input and no doubt; any missing input
 * or doubt caps it at 'maybe'. 'none' only when nothing suggests snow SLF's figures don't show yet (else 'unknown').
 */
export function powderEstimate(input: {
  snow: TourSnow | null;
  recent: RecentWindow | null;
  tour: { lo: number; hi: number; el: number };
  now: number;
}): PowderEstimate {
  const { snow, recent, tour, now } = input;
  const out = (state: PowderState, reason: string): PowderEstimate => ({ state, label: LABEL[state], reason });
  const today = zurichDate(new Date(now));
  const month = Number(today.slice(5, 7));

  // 0 not enough data
  if (!snow || snow.hn7 == null) return out('unknown', 'No SLF station near this tour reports new snow.');
  if (!snow.lastDate || daysBetween(snow.lastDate, today) > DAILY_MAX_LAG_DAYS) {
    return out('unknown', 'The SLF new-snow data is out of date.');
  }

  // 1 no fresh snow (unless snow may have fallen that SLF's daily figures don't show yet)
  const days = snow.lastSnowDate ? Math.max(0, daysBetween(snow.lastSnowDate, today)) : null;
  if (days == null || days > POWDER_NONE_DAYS) {
    const doubt = lateSnowDoubt(snow, recent, today, now);
    if (doubt) return out('unknown', doubt);
    // A few small days still add up to fresh snow.
    if (fin(snow.hn3) && snow.hn3 >= LAST_SNOW_MIN_CM) {
      return out('maybe', `Only ≈${Math.round(snow.hn3)} cm of new snow in the last 3 days: you may feel the old surface.`);
    }
    return out('none', 'Less than 5 cm of new snow on any day this week.');
  }

  // Storm: consecutive days with ≥ 2 cm, ending at the last day with ≥ 5 cm (the same one recentWeather anchors to).
  const slf = slfStorm(snow);
  const storm: number | null = slf ? slf.cm : null;
  const stormDays = slf ? slf.days : 0;

  const caps: { state: 'unlikely' | 'maybe'; reason: string }[] = [];
  const station = (s: TourSnow['stations'][number]) => `${s.label || s.code} (${Math.round(s.elevation)} m)`;

  // 2 warmth and rain
  if (recent) {
    if (recent.rainMm >= POWDER_RAIN_MM) {
      caps.push({ state: 'unlikely', reason: 'Rain since it snowed: expect crust or wet snow.' });
    }
    if (recent.tMax >= POWDER_WARM_C) {
      caps.push({
        state: 'unlikely',
        reason: `Warm since it snowed (up to +${Math.round(recent.tMax)} °C at the top): expect crust or wet snow.`,
      });
    }
    if (recent.fzlMax > tour.lo && recent.fzlMax < tour.hi) {
      caps.push({ state: 'maybe', reason: `Crust likely below ≈${r50(recent.fzlMax)} m (it got above freezing there).` });
    } else if (recent.fzlMax >= tour.hi) {
      caps.push({ state: 'maybe', reason: 'It got above freezing up to the top since it snowed: crust likely in places.' });
    }
  }
  const moist = snow.stations.filter((s) => fin(s.tssMax) && s.tssMax >= POWDER_TSS_C);
  const moistHigh = moist.find((s) => s.elevation >= tour.el - POWDER_TSS_BELOW_TOP_M);
  if (moistHigh) {
    caps.push({
      state: 'unlikely',
      reason: `The snow surface reached 0 °C at ${station(moistHigh)} in the last 24 h: expect moist snow or crust.`,
    });
  } else if (moist.length) {
    caps.push({
      state: 'maybe',
      reason: `The snow surface reached 0 °C at ${station(moist[0])} in the last 24 h: expect moist snow or crust lower down.`,
    });
  }

  // 3 wind
  if (recent && recent.gustMax >= POWDER_GUST_UNLIKELY_KMH) {
    caps.push({
      state: 'unlikely',
      reason: `Strong wind since it snowed (gusts ${Math.round(recent.gustMax)} km/h at the top): wind-packed snow and drifts.`,
    });
  } else if (recent && recent.gustMax >= POWDER_GUST_MAYBE_KMH) {
    caps.push({ state: 'maybe', reason: 'Windy since it snowed: wind-packed in places, powder in sheltered spots.' });
  }
  let windy: { s: TourSnow['stations'][number]; g: number } | null = null;
  for (const s of snow.stations) {
    const g = Math.max(fin(s.gustMax) ? s.gustMax : -Infinity, fin(s.vwMax) ? s.vwMax : -Infinity);
    if (g >= POWDER_STATION_GUST_KMH && (!windy || g > windy.g)) windy = { s, g };
  }
  if (windy) {
    caps.push({
      state: 'maybe',
      reason: `Windy in the last 24 h (gusts ${Math.round(windy.g)} km/h measured at ${station(windy.s)}): wind-packed in places, powder in sheltered spots.`,
    });
  }

  // 4 sun
  if (recent) {
    const sunny = recent.sunH;
    if (month >= 4 && month <= 10) {
      if (sunny >= POWDER_SUN_H_SPRING) {
        caps.push({ state: 'unlikely', reason: 'Spring sun: crust or wet snow on sunny slopes; shady slopes may hold powder.' });
      }
    } else if (
      (month === 3 && sunny >= POWDER_SUN_H_SPRING) ||
      (month === 2 && sunny >= POWDER_SUN_H_WINTER && recent.tMax >= POWDER_SUN_TMAX_FEB_C) ||
      ((month >= 11 || month === 1) && sunny >= POWDER_SUN_H_WINTER && recent.tMax >= POWDER_SUN_TMAX_NOV_JAN_C)
    ) {
      caps.push({ state: 'maybe', reason: 'Sunny slopes may have a crust; shady slopes are more likely still powder.' });
    }
  }

  // 5 snow SLF's figures don't show yet: the amount and age below may be out of date. A measured rise only counts
  // while SLF is a day behind (once today's figure is out, the rise overlaps the snow it already counts).
  const late = lateSnow(snow, recent, today);
  if (late.model || (late.behind && (late.rise || late.uncovered))) {
    caps.push({ state: 'maybe', reason: 'More snow may have fallen since SLF’s last daily figure, so this may be out of date.' });
  }

  // 5b a crust from before the snowfall, under little new snow
  if (
    recent &&
    (storm == null || storm < POWDER_CRUST_COVER_CM) &&
    (recent.underRainMm >= POWDER_RAIN_MM || (recent.underTMax != null && recent.underTMax >= POWDER_WARM_C))
  ) {
    caps.push({ state: 'maybe', reason: 'Rain or warmth just before it snowed: you may feel a crust under the new snow.' });
  }

  // 6 age
  if (days >= POWDER_OLD_DAYS) {
    caps.push({ state: 'maybe', reason: `The new snow is ${days} days old: settled, and wind or sun may have changed it.` });
  }

  // 7 amount
  if (storm == null) {
    caps.push({ state: 'maybe', reason: 'Not enough data on how much snow fell.' });
  } else if (storm < POWDER_MIN_STORM_CM) {
    caps.push({ state: 'maybe', reason: `Only ≈${Math.round(storm)} cm of new snow: you may feel the old surface.` });
  }

  // 8 no weather history
  if (!recent) {
    caps.push({ state: 'maybe', reason: 'No temperature and wind history since it snowed, so this can’t say more.' });
  }

  // 8b a weather history that doesn't cover everything since it snowed
  if (recent && recent.complete === false) {
    caps.push({ state: 'maybe', reason: 'The weather history doesn’t cover all the time since it snowed, so this can’t say more.' });
  }

  const cap = caps.find((c) => c.state === 'unlikely') ?? caps.find((c) => c.state === 'maybe');
  if (cap) return out(cap.state, cap.reason);

  // 9 powder likely (recent present, no doubt)
  const span = days + stormDays;
  const when = span <= 1 ? 'since yesterday morning' : `in the last ${span} days`;
  return out('likely', `≈${Math.round(storm as number)} cm of new snow ${when}, cold and little wind since.`);
}
