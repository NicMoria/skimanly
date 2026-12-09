'use client';

import {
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
import { useMemo } from 'react';
import { snowFlags, weatherFlags, weatherLabel } from '@/lib/conditions';
import type { AsyncState } from '@/lib/data';
import {
  fmtAge,
  fmtCm,
  fmtLocalClock,
  fmtM,
  fmtSignedCm,
  fmtTemp,
  type DayOption,
} from '@/lib/format';
import type { ConditionFlag, DayWeather, SnowReport, SnowStation, WeatherForecast } from '@/lib/types';
import { FlagLine, Quiet, Section, SkeletonLine } from './ui';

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
}: {
  state: AsyncState<WeatherForecast>;
  day: DayWeather | null;
  dayOption: DayOption;
  flags: ConditionFlag[];
  elevation: number;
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
            <div className="text-[13px] text-slate-500">At the summit, {fmtM(elevation)}</div>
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
          <Stat label="New snow" value={fmtCm(day.snowfallCm)} />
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

export function SnowSection({
  state,
  stations,
  hasStationCodes,
}: {
  state: AsyncState<SnowReport>;
  stations: SnowStation[];
  hasStationCodes: boolean;
}) {
  const flags = useMemo(() => {
    try {
      return snowFlags(stations);
    } catch {
      return [];
    }
  }, [stations]);

  let body: React.ReactNode;
  if (!hasStationCodes) {
    body = <Quiet>No snow station near this tour.</Quiet>;
  } else if (state.loading) {
    body = (
      <div className="space-y-3" aria-label="Loading snow data">
        <SkeletonLine className="h-4 w-full" />
        <SkeletonLine className="h-4 w-5/6" />
      </div>
    );
  } else if (!state.data) {
    body = <Quiet action={<RetryButton onClick={state.reload} />}>Snow data unavailable right now.</Quiet>;
  } else if (stations.length === 0) {
    body = <Quiet>The nearby stations aren’t reporting.</Quiet>;
  } else {
    body = (
      <>
        <ul className="divide-y divide-slate-900/[0.06]">
          {stations.map((s) => (
            <li key={s.code} className="flex items-center gap-3 py-2.5 first:pt-0">
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-medium text-slate-900">{s.label || s.code}</div>
                <div className="text-[13px] text-slate-500 tabular">
                  {fmtM(s.elevation)}
                  {s.time ? `, measured ${fmtAge(s.time)}` : ''}
                </div>
              </div>
              <div className="tabular text-right">
                <div className="text-[17px] font-semibold text-slate-900">{fmtCm(s.hs)}</div>
                <div className="text-[13px] text-slate-500">
                  {s.hs24 == null ? 'snow depth' : `${fmtSignedCm(s.hs24)} in 24 h`}
                </div>
              </div>
            </li>
          ))}
        </ul>
        {flags.length ? (
          <ul className="mt-3 space-y-2">
            {flags.map((f, i) => (
              <FlagLine key={i} severity={f.severity} text={f.text} />
            ))}
          </ul>
        ) : null}
      </>
    );
  }
  return (
    <Section title="Snow nearby" aside={state.data && stations.length ? 'SLF stations' : undefined}>
      {body}
    </Section>
  );
}
