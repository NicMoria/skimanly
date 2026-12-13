'use client';

import {
  ChevronDown,
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  RefreshCw,
  Snowflake,
  Sun,
  type LucideIcon,
} from 'lucide-react';
import { useId, useMemo, useState } from 'react';
import { STATION_NEW_SNOW_RED_CM, forecastNewSnowCm, snowFlags, weatherFlags, weatherLabel } from '@/lib/conditions';
import type { AsyncState } from '@/lib/data';
import {
  addDays,
  fmtAge,
  fmtCm,
  fmtLocalClock,
  fmtM,
  fmtSignedCm,
  fmtTemp,
  zurichDate,
  type DayOption,
} from '@/lib/format';
import type { PowderEstimate } from '@/lib/powder';
import type { TourSnow } from '@/lib/routes';
import type { ConditionFlag, DayWeather, SnowReport, SnowStation, WeatherForecast } from '@/lib/types';
import { FlagLine, Quiet, Section, SkeletonLine, cx } from './ui';

export function weatherIcon(code: number): LucideIcon {
  if (code === 0) return Sun;
  if (code === 1 || code === 2) return CloudSun;
  if (code === 3) return Cloud;
  if (code === 45 || code === 48) return CloudFog;
  if (code >= 51 && code <= 57) return CloudDrizzle;
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return CloudRain;
  if (code === 71 || code === 73 || code === 75 || code === 77) return Snowflake;
  if (code === 85 || code === 86) return CloudSnow;
  if (code >= 95) return CloudLightning;
  return Cloud;
}

function RetryButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="-my-1 inline-flex h-11 shrink-0 items-center gap-1.5 rounded-full px-3 text-[14px] font-medium text-sky-700 hover:bg-sky-50"
    >
      <RefreshCw size={14} aria-hidden /> Retry
    </button>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="min-w-0">
      <div className="text-[13px] text-slate-500">{label}</div>
      <div className="tabular truncate text-[17px] font-semibold tracking-[-0.01em] text-slate-900">
        {value}
        {sub ? <span className="ml-1 text-[13px] font-normal text-slate-500">{sub}</span> : null}
      </div>
    </div>
  );
}

/** Forecast new snow of a day, cold-snow corrected (see forecastNewSnowCm): "≈ 12 cm", "0 cm". */
export function fmtForecastSnow(day: DayWeather): string {
  const cm = Math.round(forecastNewSnowCm(day));
  return cm >= 1 ? `≈ ${cm} cm` : '0 cm';
}

/** Find the forecast day for `date`, plus the flags for it. */
export function useDayWeather(
  forecast: WeatherForecast | null,
  date: string,
  tour: { el: number; lo: number; hi: number } | null,
): { day: DayWeather | null; flags: ConditionFlag[] } {
  return useMemo(() => {
    const day = forecast?.days?.find((d) => d.date === date) ?? null;
    if (!day || !tour) return { day, flags: [] };
    try {
      return { day, flags: weatherFlags(day, tour, forecast?.hourly) };
    } catch {
      return { day, flags: [] };
    }
  }, [forecast, date, tour]);
}

export function WeatherSection({
  state,
  day,
  dayOption,
  flags,
  elevation,
  where = 'At the summit',
}: {
  state: AsyncState<WeatherForecast>;
  day: DayWeather | null;
  dayOption: DayOption;
  flags: ConditionFlag[];
  elevation: number;
  /**
   * Where the forecast is for, before its height: "At the summit" (tours), "At the upper end of this section" (the end
   * the forecast point is at, which need not be the section's highest point).
   */
  where?: string;
}) {
  const title = `Weather ${dayOption.offset === 0 ? 'today' : dayOption.offset === 1 ? 'tomorrow' : `on ${dayOption.long}`}`;
  let body: React.ReactNode;
  if (state.loading) {
    body = (
      <div className="space-y-3" aria-label="Loading weather">
        <SkeletonLine className="h-5 w-48" />
        <div className="grid grid-cols-2 gap-3">
          <SkeletonLine className="h-9" />
          <SkeletonLine className="h-9" />
          <SkeletonLine className="h-9" />
          <SkeletonLine className="h-9" />
        </div>
      </div>
    );
  } else if (!state.data) {
    body = <Quiet action={<RetryButton onClick={state.reload} />}>Weather unavailable right now.</Quiet>;
  } else if (!day) {
    body = <Quiet>No forecast for this day yet.</Quiet>;
  } else {
    const Icon = weatherIcon(day.weatherCode);
    body = (
      <>
        <div className="mb-4 flex items-center gap-3">
          <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-sky-50 text-sky-700">
            <Icon size={26} strokeWidth={1.9} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[17px] font-semibold text-slate-900">{weatherLabel(day.weatherCode)}</div>
            <div className="text-[13px] text-slate-500">
              {where}, {fmtM(elevation)}
            </div>
          </div>
          <div className="tabular text-right text-[22px] font-semibold tracking-[-0.02em] text-slate-900">
            {fmtTemp(day.tMin)}
            <span className="mx-1 font-normal text-slate-300">/</span>
            {fmtTemp(day.tMax)}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
          <Stat label="Wind" value={`${Math.round(day.windMax)} km/h`} sub={`gusts ${Math.round(day.gustMax)}`} />
          <Stat label="Freezing level" value={fmtM(Math.round(day.freezingLevelMax / 50) * 50)} />
          <Stat label="New snow" value={fmtForecastSnow(day)} />
          <Stat label="Sunrise" value={fmtLocalClock(day.sunrise) || '–'} sub={day.sunset ? `sunset ${fmtLocalClock(day.sunset)}` : undefined} />
        </div>
        {flags.length ? (
          <ul className="mt-4 space-y-2">
            {flags.map((f, i) => (
              <FlagLine key={i} severity={f.severity} text={f.text} />
            ))}
          </ul>
        ) : null}
      </>
    );
  }
  return (
    <Section title={title} aside={state.data ? `Open-Meteo, ${fmtAge(state.data.fetchedAt)}` : undefined}>
      {body}
    </Section>
  );
}

export function useNearbyStations(report: SnowReport | null, codes: string[] | undefined): SnowStation[] {
  return useMemo(() => {
    if (!report || !codes?.length) return [];
    const byCode = new Map(report.stations.map((s) => [s.code, s]));
    return codes.map((c) => byCode.get(c)).filter((s): s is SnowStation => !!s);
  }, [report, codes]);
}


/** Stations of `a`, then those of `b` not in `a` (same code = same station). */
export function mergeStations(a: readonly SnowStation[], b: readonly SnowStation[]): SnowStation[] {
  const seen = new Set<string>();
  const out: SnowStation[] = [];
  for (const s of [...a, ...b]) {
    if (!s || seen.has(s.code)) continue;
    seen.add(s.code);
    out.push(s);
  }
  return out;
}

// ─────────────────────────── snow on this tour ───────────────────────────

const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** New snow stat: "+12 cm", "0 cm", "–" when unknown. */
export function fmtNewSnow(cm: number | null | undefined): string {
  if (!fin(cm)) return '–';
  const r = Math.round(Math.max(0, cm));
  return r === 0 ? '0 cm' : `+${r} cm`;
}

/** Where the depth comes from: "From a station at 2070 m", "From stations at 2070–2730 m". */
export function stationsElevationText(snow: Pick<TourSnow, 'stations' | 'elMin' | 'elMax'>): string {
  if (snow.stations.length < 2) return `From a station at ${fmtM(snow.elMin)}`;
  const lo = Math.round(snow.elMin);
  const hi = Math.round(snow.elMax);
  return lo === hi ? `From stations at ${fmtM(lo)}` : `From stations at ${lo}–${fmtM(hi)}`;
}

/** Caption of the new-snow row: SLF's day ends at ≈07:00 of `lastDate`. */
export function newSnowCaption(lastDate: string | null, today: string): string {
  if (!lastDate) return 'No new-snow data from SLF right now.';
  if (lastDate === today) return 'SLF snow model, to 07:00 today';
  const wd = new Date(`${lastDate}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'UTC' });
  return `SLF snow model, to 07:00 ${wd}`;
}

/**
 * Forecast new snow at the top for the 3 days after today (Open-Meteo, cold-snow corrected):
 * "+15 cm tomorrow · +22 cm in the next 3 days". null when the forecast doesn't cover those days.
 */
export function forecastSnowLine(days: readonly DayWeather[] | null | undefined, today: string): string | null {
  if (!days?.length) return null;
  const next = [1, 2, 3].map((i) => days.find((d) => d.date === addDays(today, i)));
  if (next.some((d) => !d)) return null;
  const cm = next.map((d) => forecastNewSnowCm(d as DayWeather));
  const tomorrow = Math.round(cm[0]);
  const sum = Math.round(cm.reduce((a, b) => a + b, 0));
  if (sum < 1) return 'No snow forecast for the next 3 days.';
  return `${tomorrow >= 1 ? `+${tomorrow} cm` : 'No snow'} tomorrow · +${sum} cm in the next 3 days`;
}

export interface PowderView {
  tone: 'sky' | 'slate';
  label: string;
  reason: string;
}

/**
 * Whether the snow-quality row must speak as on a "Not today" tour (`red` of powderView): the verdict is Not today or
 * missing (`verdictRed`), or the tour's own data is red — any red flag on screen (station or weather) or ≥ 40 cm of new
 * snow in the estimate (`hn1`, `hn3` or `hnMax3`). null while the verdict is still being worked out.
 */
export function powderCaution(
  verdictRed: boolean | null,
  flags: readonly (ConditionFlag | null | undefined)[],
  snow: Pick<TourSnow, 'hn1' | 'hn3' | 'hnMax3'> | null,
): boolean | null {
  if (verdictRed == null) return null;
  if (verdictRed) return true;
  if (flags.some((f) => f?.severity === 'red')) return true;
  return !!snow && [snow.hn1, snow.hn3, snow.hnMax3].some((v) => fin(v) && v >= STATION_NEW_SNOW_RED_CM);
}

/**
 * What the snow-quality row shows. Never the verdict palette: sky for likely, slate otherwise. On a "Not today"
 * tour (or one whose own data is red, see powderCaution) the word powder is never used: fresh snow there is a
 * warning, not an invitation.
 */
export function powderView(p: PowderEstimate | null, snow: TourSnow | null, red: boolean): PowderView | null {
  if (!p || !snow) return null;
  if (red) {
    if (p.state === 'likely' || p.state === 'maybe') {
      const n = fin(snow.hn3) && snow.hn3 >= 1 ? snow.hn3 : snow.hn7;
      const amount = fin(n) && n >= 1 ? `≈${Math.round(n)} cm` : 'New snow';
      return { tone: 'slate', label: 'New snow', reason: `${amount} in the last days raises avalanche danger today.` };
    }
    if (/powder/i.test(p.label) || /powder/i.test(p.reason)) return null;
  }
  return { tone: p.state === 'likely' ? 'sky' : 'slate', label: p.label, reason: p.reason };
}

/**
 * A station's new snow for its row, as the station flags count it: the higher of the measured depth change (`hs24`)
 * and SLF's last daily value (to ≈07:00), so a model value never hides a larger measured rise; "snow depth" without
 * either.
 */
export function stationNewSnowText(s: SnowStation): string {
  const hn = Array.isArray(s.hn) && s.hn.length ? s.hn[s.hn.length - 1] : null;
  const vals = [s.hs24, hn].filter(fin);
  if (!vals.length) return 'snow depth';
  const r = Math.round(Math.max(...vals));
  if (r < 0) return `${fmtSignedCm(r)} in 24 h`; // settling, no new snow
  return `${r === 0 ? '0' : `+${r}`} cm in 24 h`;
}

/** Newest measurement time of `stations` (ISO), else null. */
function newestTime(stations: readonly SnowStation[]): string | null {
  let best: string | null = null;
  let bestMs = -Infinity;
  for (const s of stations) {
    const t = s.time ? Date.parse(s.time) : NaN;
    if (Number.isFinite(t) && t > bestMs) {
      bestMs = t;
      best = s.time;
    }
  }
  return best;
}

/** Build-time station list of the route file: loading, none, some, or unknown (the file didn't load). */
export type BuildStations = 'loading' | 'none' | 'some' | 'unknown';

function StationList({ stations }: { stations: SnowStation[] }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={listId}
        className="-mx-2 inline-flex h-11 items-center gap-1 rounded-full px-2 text-[14px] font-medium text-slate-700 hover:bg-slate-900/[0.04]"
      >
        Stations ({stations.length})
        <ChevronDown size={16} strokeWidth={2.4} className={cx('transition-transform duration-150', open && 'rotate-180')} aria-hidden />
      </button>
      {open ? (
        <ul id={listId} className="divide-y divide-slate-900/[0.06]">
          {stations.map((s) => (
            <li key={s.code} className="flex items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-medium text-slate-900">{s.label || s.code}</div>
                <div className="text-[13px] text-slate-500 tabular">
                  {fmtM(s.elevation)}
                  {s.time ? `, measured ${fmtAge(s.time)}` : ''}
                </div>
              </div>
              <div className="tabular text-right">
                <div className="text-[17px] font-semibold text-slate-900">{fmtCm(s.hs)}</div>
                <div className="text-[13px] text-slate-500">{stationNewSnowText(s)}</div>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * "Snow on this tour": the estimate from the nearest SLF flat-field stations (estimateSnow, the same as the list and
 * its filters), a snow-quality estimate that never feeds the verdict, the forecast at the top, the station flags and
 * the stations themselves. Measured values are for now, whatever day is picked.
 */
export function TourSnowSection({
  state,
  snow,
  stations,
  buildStations,
  powder,
  verdictRed,
  weatherFlags: dayFlags,
  forecastDays,
  dayOption,
  section,
}: {
  state: AsyncState<SnowReport>;
  /** The estimate (null = no usable station within reach). */
  snow: TourSnow | null;
  /** The route file's nearby stations (nearest first) plus the estimate's, for the flags and the list. */
  stations: SnowStation[];
  buildStations: BuildStations;
  powder: PowderEstimate | null;
  /** The verdict is "Not today" or there is none: no word about powder. null = the verdict is still being worked out. */
  verdictRed: boolean | null;
  /** The day's weather flags (shown above): a red one also keeps the word powder away. */
  weatherFlags: readonly ConditionFlag[];
  forecastDays: DayWeather[] | null;
  dayOption: DayOption;
  section: boolean;
}) {
  const flags = useMemo(() => {
    try {
      // With the depth estimate on screen, the green "Snow depth … at X" line would only repeat it.
      return snowFlags(stations).filter((f) => !snow || f.severity !== 'green');
    } catch {
      return [];
    }
  }, [stations, snow]);
  const today = zurichDate();
  const forecast = useMemo(() => forecastSnowLine(forecastDays, today), [forecastDays, today]);
  // No snow-quality line until the verdict is known: it must never read "powder" on a tour that turns out Not today,
  // nor under a red station or weather flag.
  const red = powderCaution(verdictRed, [...flags, ...(dayFlags ?? [])], snow);
  const view = red == null ? null : powderView(powder, snow, red);

  const forecastRow = forecast ? (
    <p className="mt-4 flex gap-2.5 text-[14px] leading-snug text-slate-700">
      <CloudSnow size={16} strokeWidth={2.2} className="mt-[2px] shrink-0 text-slate-500" aria-hidden />
      <span>
        <span className="text-slate-500">Forecast at the top: </span>
        {forecast}
      </span>
    </p>
  ) : null;
  const flagList = flags.length ? (
    <ul className="mt-4 space-y-2">
      {flags.map((f, i) => (
        <FlagLine key={i} severity={f.severity} text={f.text} />
      ))}
    </ul>
  ) : null;

  let body: React.ReactNode;
  if (state.loading || (!snow && !stations.length && buildStations === 'loading' && state.data)) {
    body = (
      <div className="space-y-3" aria-label="Loading snow data">
        <div className="flex items-center gap-3">
          <SkeletonLine className="h-12 w-12 rounded-2xl" />
          <div className="flex-1 space-y-2">
            <SkeletonLine className="h-4 w-32" />
            <SkeletonLine className="h-3 w-48" />
          </div>
        </div>
        <SkeletonLine className="h-9 w-full" />
      </div>
    );
  } else if (!state.data) {
    body = <Quiet action={<RetryButton onClick={state.reload} />}>Snow data unavailable right now.</Quiet>;
  } else if (!snow && !stations.length) {
    body = (
      <>
        <Quiet>
          {buildStations === 'none'
            ? 'No SLF station near this tour.'
            : buildStations === 'some'
              ? 'The nearby SLF stations aren’t reporting.'
              : 'No SLF station close enough for a snow estimate.'}
        </Quiet>
        {forecastRow}
      </>
    );
  } else {
    body = (
      <>
        {dayOption.offset !== 0 ? (
          <p className="mb-3 text-[13px] text-slate-500">
            Measured now, not a forecast for {dayOption.offset === 1 ? 'tomorrow' : dayOption.long}.
          </p>
        ) : null}
        {snow ? (
          <>
            <div className="flex items-center gap-3">
              <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-sky-50 text-sky-700">
                <Snowflake size={26} strokeWidth={1.9} aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <div className="text-[17px] font-semibold text-slate-900">Snow depth</div>
                <div className="text-[13px] text-slate-500 tabular">{stationsElevationText(snow)}</div>
              </div>
              <div className="tabular text-right text-[22px] font-semibold tracking-[-0.02em] text-slate-900">
                ≈ {fmtCm(snow.hs)}
              </div>
            </div>
            <div className="mt-4">
              <div className="mb-1.5 text-[15px] font-semibold text-slate-900">New snow</div>
              <div className="grid grid-cols-3 gap-x-4">
                <Stat label="24 h" value={fmtNewSnow(snow.hn1)} />
                <Stat label="3 days" value={fmtNewSnow(snow.hn3)} />
                <Stat label="7 days" value={fmtNewSnow(snow.hn7)} />
              </div>
              <p className="mt-1.5 text-[12px] text-slate-500">{newSnowCaption(snow.lastDate, today)}</p>
            </div>
          </>
        ) : (
          <Quiet>No SLF station close enough for a snow estimate.</Quiet>
        )}
        {flagList}
        {view ? (
          <div className="mt-4 rounded-2xl bg-slate-900/[0.04] p-3.5">
            <span
              className={cx(
                'inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[13px] font-semibold',
                view.tone === 'sky' ? 'bg-sky-100 text-sky-800' : 'bg-slate-900/[0.07] text-slate-700',
              )}
            >
              <Snowflake size={13} strokeWidth={2.4} aria-hidden />
              {view.label}
            </span>
            <p className="mt-2 text-[14px] leading-snug text-slate-700">{view.reason}</p>
            <p className="mt-1.5 text-[12px] leading-snug text-slate-500">
              Snow quality estimate, not a safety check. New snow and wind make avalanches more likely.
            </p>
          </div>
        ) : null}
        {forecastRow}
        {stations.length ? <StationList stations={stations} /> : null}
      </>
    );
  }
  const age = state.data ? fmtAge(newestTime(snow?.stations ?? stations) ?? state.data.fetchedAt) : '';
  return (
    <Section title={section ? 'Snow on this section' : 'Snow on this tour'} aside={state.data ? `SLF${age ? `, ${age}` : ''}` : undefined}>
      {body}
    </Section>
  );
}
