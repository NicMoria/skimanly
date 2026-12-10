import { describe, expect, it } from 'vitest';
import { powderEstimate, recentWeather, zurichLocalTime, type RecentWindow } from '@/lib/powder';
import type { TourSnow } from '@/lib/routes';
import type { SnowStation, WeatherForecast } from '@/lib/types';

// ─────────────────────────── recentWeather ───────────────────────────

interface HourSpec {
  temp: number;
  gust: number;
  fzl: number;
  snow: number;
  precip: number;
  sun: number;
}
const CALM: HourSpec = { temp: -6, gust: 20, fzl: 1200, snow: 0, precip: 0, sun: 0 };

function hoursFrom(start: string, n: number, at: (t: string) => Partial<HourSpec> = () => ({})) {
  const t0 = Date.parse(`${start}:00Z`);
  const rows = Array.from({ length: n }, (_, i) => {
    const t = new Date(t0 + i * 3600_000).toISOString().slice(0, 16);
    return { t, ...CALM, ...at(t) };
  });
  return {
    time: rows.map((r) => r.t),
    temp: rows.map((r) => r.temp),
    gust: rows.map((r) => r.gust),
    freezingLevel: rows.map((r) => r.fzl),
    snowfall: rows.map((r) => r.snow),
    precip: rows.map((r) => r.precip),
    sun: rows.map((r) => r.sun),
  };
}

/** 72 past hours (7–9 Dec) + 24 hours of 10 Dec (or the 3 days before `opts.today` + that day); `at` sets values by local hour. */
function forecast(
  at: (t: string) => Partial<HourSpec> = () => ({}),
  opts: { noHourlyExtras?: boolean; today?: string } = {},
): WeatherForecast {
  const day = opts.today ?? '2026-12-10';
  const pastStart = new Date(Date.parse(`${day}T00:00:00Z`) - 3 * 86400_000).toISOString().slice(0, 16);
  const past = hoursFrom(pastStart, 72, at);
  const today = hoursFrom(`${day}T00:00`, 24, at);
  return {
    lat: 46.5,
    lon: 8,
    elevation: 3000,
    fetchedAt: '2026-12-10T11:00:00Z',
    days: [],
    hourly: {
      time: today.time,
      temp: today.temp,
      wind: today.gust.map((g) => g / 2),
      gust: today.gust,
      freezingLevel: today.freezingLevel,
      snowfall: today.snowfall,
      cloud: today.time.map(() => 50),
      weatherCode: today.time.map(() => 3),
      ...(opts.noHourlyExtras ? {} : { precip: today.precip, sun: today.sun }),
    },
    past,
  };
}

const in_ = (t: string, from: string, to: string) => t >= from && t <= to;
// 13:00 local on 10 Dec (CET = UTC+1)
const NOW = Date.parse('2026-12-10T12:00:00Z');

describe('zurichLocalTime', () => {
  it('is the Europe/Zurich wall clock, winter and summer', () => {
    expect(zurichLocalTime(Date.parse('2026-12-10T23:30:00Z'))).toBe('2026-12-11T00:30');
    expect(zurichLocalTime(Date.parse('2026-07-01T22:15:00Z'))).toBe('2026-07-02T00:15');
  });
});

describe('recentWeather', () => {
  it('null without past hours (older responses) or a forecast', () => {
    const f = forecast();
    delete f.past;
    expect(recentWeather(f, NOW)).toBeNull();
    expect(recentWeather(null, NOW)).toBeNull();
    expect(recentWeather(undefined, NOW)).toBeNull();
  });

  it('window = the past hours + today up to now (later forecast hours ignored)', () => {
    const r = recentWeather(
      forecast((t) => (t > '2026-12-10T13:00' ? { temp: 6, gust: 100, sun: 1, precip: 5 } : {})),
      NOW,
    )!;
    expect(r.from).toBe('2026-12-07T00:00');
    expect(r.to).toBe('2026-12-10T13:00');
    expect(r.snowStart).toBeNull();
    expect(r.snowEnd).toBeNull();
    expect(r.sinceHours).toBe(72 + 14);
    expect(r).toMatchObject({ tMax: -6, gustMax: 20, fzlMax: 1200, sunH: 0, rainMm: 0, lateSnowCm: 0 });
  });

  it('hours of today that repeat the past are not counted twice', () => {
    const f = forecast(() => ({ sun: 0.5 }));
    f.hourly.time = ['2026-12-09T23:00', ...f.hourly.time.slice(1)];
    const r = recentWeather(f, NOW)!;
    expect(r.sunH).toBe((72 + 13) * 0.5);
  });

  it('merges snowy hours with gaps up to 6 h into one snowfall; a longer gap starts a new one', () => {
    const merged = recentWeather(
      forecast((t) =>
        in_(t, '2026-12-09T02:00', '2026-12-09T05:00') || in_(t, '2026-12-09T12:00', '2026-12-09T14:00') ? { snow: 1 } : {},
      ),
      NOW,
    )!;
    expect(merged.snowStart).toBe('2026-12-09T02:00'); // 6 dry hours (06–11) in between
    expect(merged.snowEnd).toBe('2026-12-09T14:00');
    expect(merged.sinceHours).toBe(9 + 14); // 15:00 on 9 Dec … 13:00 on 10 Dec

    const split = recentWeather(
      forecast((t) =>
        in_(t, '2026-12-09T02:00', '2026-12-09T04:00') || in_(t, '2026-12-09T12:00', '2026-12-09T14:00') ? { snow: 1 } : {},
      ),
      NOW,
    )!;
    expect(split.snowStart).toBe('2026-12-09T12:00'); // 7 dry hours (05–11)
  });

  it('a late flurry under 1 cm does not hide what happened after the real snowfall', () => {
    const r = recentWeather(
      forecast((t) => {
        if (in_(t, '2026-12-08T10:00', '2026-12-08T20:00')) return { snow: 2 };
        if (in_(t, '2026-12-09T12:00', '2026-12-09T13:00')) return { temp: 2 }; // warm spell
        if (t === '2026-12-10T05:00') return { snow: 0.4 }; // flurry
        return {};
      }),
      NOW,
    )!;
    expect(r.snowEnd).toBe('2026-12-08T20:00');
    expect(r.tMax).toBe(2);
  });

  it('since the snowfall: max temperature and freezing level, sun, rain above −1 °C; gusts from its start', () => {
    const r = recentWeather(
      forecast((t) => {
        if (t < '2026-12-08T00:00') return { temp: 5, fzl: 3500, gust: 120, sun: 1, precip: 9 }; // before: ignored
        if (in_(t, '2026-12-08T00:00', '2026-12-08T23:00')) return { snow: 1, precip: 1.43, gust: 65 };
        if (t === '2026-12-09T10:00') return { temp: -0.5, fzl: 2600, precip: 2, snow: 0.1, sun: 0.5 };
        if (t === '2026-12-09T11:00') return { temp: -3, precip: 3, sun: 1 }; // too cold for rain
        if (t === '2026-12-10T09:00') return { sun: 0.8 };
        return {};
      }),
      NOW,
    )!;
    expect(r.snowStart).toBe('2026-12-08T00:00');
    expect(r.snowEnd).toBe('2026-12-08T23:00');
    expect(r.tMax).toBe(-0.5);
    expect(r.fzlMax).toBe(2600);
    expect(r.gustMax).toBe(65); // during the snowfall counts, before it does not
    expect(r.sunH).toBe(2.3);
    expect(r.rainMm).toBe(1.9); // 2 − 0.1/0.7
  });

  it('missing hourly precipitation or sun count as 0 for those hours only', () => {
    const r = recentWeather(forecast(() => ({ sun: 1 }), { noHourlyExtras: true }), NOW)!;
    expect(r.sunH).toBe(72);
  });

  it('still snowing: 0 hours since, conditions of the last hour', () => {
    const r = recentWeather(
      forecast((t) => (t >= '2026-12-10T08:00' ? { snow: 1, temp: t === '2026-12-10T13:00' ? -2 : -9 } : {})),
      NOW,
    )!;
    expect(r.snowEnd).toBe('2026-12-10T13:00');
    expect(r.sinceHours).toBe(0);
    expect(r.tMax).toBe(-2);
    expect(r.sunH).toBe(0);
    expect(r.lateFrom).toBe('2026-12-10T07:00'); // no SLF data passed: from 07:00 today
    expect(r.lateSnowCm).toBe(6); // 08:00 … 13:00, after SLF's day ends at 07:00
  });
});

// ─────────────────────────── powderEstimate ───────────────────────────

const TOUR = { lo: 1500, hi: 3000, el: 3000 };

const station = (p: Partial<SnowStation> = {}): SnowStation => ({
  code: 'A2',
  label: 'Alpha',
  lat: 46.5,
  lon: 8,
  elevation: 2500,
  hs: 100,
  hs24: 0,
  ta: -8,
  vw: 5,
  vwMax: 20,
  time: '2026-12-10T11:30:00Z',
  type: 'SNOW_FLAT',
  tssMax: -6,
  taMax: -5,
  gustMax: 25,
  ...p,
});

function dates(today: string): string[] {
  const t = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: 7 }, (_, i) => new Date(t - (6 - i) * 86400_000).toISOString().slice(0, 10));
}

/** TourSnow ending on `today` with these daily means. */
function snow(hnDays: (number | null)[] = [0, 0, 0, 0, 0, 0, 25], today = '2026-12-10', p: Partial<TourSnow> = {}): TourSnow {
  const d = dates(today);
  let last: string | null = null;
  hnDays.forEach((v, i) => {
    if (v != null && v >= 5) last = d[i];
  });
  return {
    hs: 100,
    stations: [station(), station({ code: 'B2', label: 'Beta', elevation: 2300 })],
    hn1: hnDays[6],
    hn3: null,
    hn7: hnDays.some((v) => v == null) ? null : hnDays.reduce<number>((a, b) => a + (b ?? 0), 0),
    hnMax3: null,
    lastDate: d[6],
    lastSnowDate: last,
    elMin: 2300,
    elMax: 2500,
    hnDays,
    ...p,
  };
}

const COLD: RecentWindow = {
  from: '2026-12-07T00:00',
  to: '2026-12-10T13:00',
  snowStart: '2026-12-09T18:00',
  snowEnd: '2026-12-10T05:00',
  sinceHours: 8,
  tMax: -6,
  fzlMax: 1200,
  gustMax: 30,
  sunH: 0,
  rainMm: 0,
  sinceFrom: '2026-12-10T06:00',
  windFrom: '2026-12-09T07:00',
  lateFrom: '2026-12-10T07:00',
  lateSnowCm: 0,
  underRainMm: 0,
  underTMax: -6,
  complete: true,
  upToNow: true,
};
const recent = (p: Partial<RecentWindow> = {}): RecentWindow => ({ ...COLD, ...p });

const est = (s: TourSnow | null, r: RecentWindow | null, now = NOW, tour = TOUR) => powderEstimate({ snow: s, recent: r, tour, now });

const LATE_EARLY = 'Snow may have fallen since SLF’s last daily figure; check again after 07:00.';
const LATE_LATER = 'Snow may have fallen since SLF’s last daily figure; it isn’t in the data yet.';
const DRY = [0, 0, 0, 0, 0, 0, 0];

describe('powderEstimate', () => {
  it('0 unknown: no station or no 7-day new snow', () => {
    expect(est(null, recent())).toEqual({
      state: 'unknown',
      label: 'Powder: not enough data',
      reason: 'No SLF station near this tour reports new snow.',
    });
    expect(est(snow([0, 0, null, 0, 0, 0, 25]), recent()).state).toBe('unknown');
  });

  it('unknown when the SLF daily snow is out of date', () => {
    expect(est(snow(undefined, '2026-12-07'), recent())).toMatchObject({
      state: 'unknown',
      reason: 'The SLF new-snow data is out of date.',
    });
    // yesterday's data (today's not out yet) is fine when the model covers the hours since and shows no new snow
    expect(est(snow([0, 0, 0, 0, 0, 0, 25], '2026-12-09'), recent({ lateFrom: '2026-12-09T07:00' })).state).toBe('likely');
    // … but not when the model history doesn't reach back to SLF's last day end
    expect(est(snow([0, 0, 0, 0, 0, 0, 25], '2026-12-09'), recent())).toMatchObject({
      state: 'maybe',
      reason: 'More snow may have fallen since SLF’s last daily figure, so this may be out of date.',
    });
  });

  it('1 none: no day with ≥ 5 cm this week', () => {
    expect(est(snow([0, 2, 4, 0, 3, 0, 0]), recent())).toEqual({
      state: 'none',
      label: 'No fresh snow',
      reason: 'Less than 5 cm of new snow on any day this week.',
    });
    // without a weather history even today's hours since 07:00 are unseen: unknown, never "No fresh snow"
    expect(est(snow([0, 2, 4, 0, 3, 0, 0]), null)).toMatchObject({ state: 'unknown', reason: LATE_LATER });
  });

  it('none is not claimed while the weather model shows snow since SLF’s day ended', () => {
    expect(est(snow([0, 0, 0, 0, 0, 0, 0]), recent({ lateSnowCm: 3 }))).toMatchObject({
      state: 'unknown',
      reason: LATE_LATER,
    });
    expect(est(snow([0, 0, 0, 0, 0, 0, 0]), recent({ lateSnowCm: 1.9 })).state).toBe('none');
  });

  it('none when the last snowfall is more than 6 days old; 6 days is only "maybe"', () => {
    const old = snow([8, 0, 0, 0, 0, 0, 0], '2026-12-10', { lastSnowDate: '2026-12-03' });
    expect(est(old, recent()).state).toBe('none');
    const six = est(snow([12, 0, 0, 0, 0, 0, 0]), recent());
    expect(six).toEqual({
      state: 'maybe',
      label: 'Maybe powder',
      reason: 'The new snow is 6 days old: settled, and wind or sun may have changed it.',
    });
  });

  it('8 likely: cold, calm, enough fresh snow and a weather history', () => {
    expect(est(snow(), recent())).toEqual({
      state: 'likely',
      label: 'Powder likely',
      reason: '≈25 cm of new snow since yesterday morning, cold and little wind since.',
    });
    // a storm over several days is counted whole
    expect(est(snow([0, 0, 0, 0, 8, 12, 6]), recent()).reason).toBe(
      '≈26 cm of new snow in the last 3 days, cold and little wind since.',
    );
    expect(est(snow([0, 0, 0, 1, 10, 20, 0]), recent()).reason).toBe(
      '≈30 cm of new snow in the last 3 days, cold and little wind since.',
    );
  });

  it('asymmetry: without a weather history it is never "likely"', () => {
    expect(est(snow(), null)).toEqual({
      state: 'maybe',
      label: 'Maybe powder',
      reason: 'No temperature and wind history since it snowed, so this can’t say more.',
    });
  });

  it('2 rain or warmth since the snowfall → unlikely', () => {
    expect(est(snow(), recent({ rainMm: 1 }))).toEqual({
      state: 'unlikely',
      label: 'Probably no powder',
      reason: 'Rain since it snowed: expect crust or wet snow.',
    });
    expect(est(snow(), recent({ tMax: 1.4, fzlMax: 3200 })).reason).toBe(
      'Warm since it snowed (up to +1 °C at the top): expect crust or wet snow.',
    );
    // rain is named first
    expect(est(snow(), recent({ rainMm: 3, tMax: 4 })).reason).toMatch(/^Rain since it snowed/);
    expect(est(snow(), recent({ tMax: 0.9 })).state).toBe('likely');
  });

  it('2 freezing level inside the route → crust lower down (maybe); up to the top → maybe', () => {
    expect(est(snow(), recent({ fzlMax: 2230 }))).toEqual({
      state: 'maybe',
      label: 'Maybe powder',
      reason: 'Crust likely below ≈2250 m (it got above freezing there).',
    });
    expect(est(snow(), recent({ fzlMax: 3100, tMax: 0.5 })).reason).toBe(
      'It got above freezing up to the top since it snowed: crust likely in places.',
    );
    expect(est(snow(), recent({ fzlMax: 1500 })).state).toBe('likely'); // at the lowest point: not inside
  });

  it('2 snow surface at 0 °C: high station → unlikely, lower station → maybe', () => {
    const high = snow(undefined, undefined, { stations: [station({ elevation: 2750, tssMax: -0.3 })] });
    expect(est(high, recent())).toEqual({
      state: 'unlikely',
      label: 'Probably no powder',
      reason: 'The snow surface reached 0 °C at Alpha (2750 m) in the last 24 h: expect moist snow or crust.',
    });
    const low = snow(undefined, undefined, { stations: [station(), station({ label: 'Low', elevation: 1900, tssMax: 0 })] });
    expect(est(low, recent()).reason).toBe(
      'The snow surface reached 0 °C at Low (1900 m) in the last 24 h: expect moist snow or crust lower down.',
    );
    expect(est(low, recent()).state).toBe('maybe');
    // station data alone also caps it without a weather history
    expect(est(high, null).state).toBe('unlikely');
    expect(est(snow(undefined, undefined, { stations: [station({ tssMax: -0.6 })] }), recent()).state).toBe('likely');
  });

  it('3 wind since the snowfall: ≥ 70 km/h unlikely, ≥ 45 maybe; ≥ 50 at a station maybe', () => {
    expect(est(snow(), recent({ gustMax: 72 }))).toEqual({
      state: 'unlikely',
      label: 'Probably no powder',
      reason: 'Strong wind since it snowed (gusts 72 km/h at the top): wind-packed snow and drifts.',
    });
    expect(est(snow(), recent({ gustMax: 45 }))).toEqual({
      state: 'maybe',
      label: 'Maybe powder',
      reason: 'Windy since it snowed: wind-packed in places, powder in sheltered spots.',
    });
    expect(est(snow(), recent({ gustMax: 44 })).state).toBe('likely');
    const gusty = snow(undefined, undefined, { stations: [station(), station({ label: 'Gusty', elevation: 2400, gustMax: 56 })] });
    expect(est(gusty, recent()).reason).toBe(
      'Windy in the last 24 h (gusts 56 km/h measured at Gusty (2400 m)): wind-packed in places, powder in sheltered spots.',
    );
  });

  it('4 sun by month: Nov–Jan needs ≥ 3 h and ≥ −4 °C; Feb ≥ −10 °C; Mar ≥ 2 h; Apr on → unlikely', () => {
    const SUN = 'Sunny slopes may have a crust; shady slopes are more likely still powder.';
    // December
    expect(est(snow(), recent({ sunH: 4, tMax: -3 }))).toMatchObject({ state: 'maybe', reason: SUN });
    expect(est(snow(), recent({ sunH: 4, tMax: -6 })).state).toBe('likely');
    expect(est(snow(), recent({ sunH: 2.5, tMax: -2 })).state).toBe('likely');
    // February
    const feb = Date.parse('2027-02-10T12:00:00Z');
    const febSnow = snow(undefined, '2027-02-10');
    expect(est(febSnow, recent({ sunH: 3, tMax: -8 }), feb)).toMatchObject({ state: 'maybe', reason: SUN });
    expect(est(febSnow, recent({ sunH: 3, tMax: -12 }), feb).state).toBe('likely');
    // March
    const mar = Date.parse('2027-03-10T12:00:00Z');
    const marSnow = snow(undefined, '2027-03-10');
    expect(est(marSnow, recent({ sunH: 2, tMax: -15 }), mar)).toMatchObject({ state: 'maybe', reason: SUN });
    expect(est(marSnow, recent({ sunH: 1.5 }), mar).state).toBe('likely');
    // April
    const apr = Date.parse('2027-04-10T10:00:00Z');
    expect(est(snow(undefined, '2027-04-10'), recent({ sunH: 2, tMax: -10 }), apr)).toEqual({
      state: 'unlikely',
      label: 'Probably no powder',
      reason: 'Spring sun: crust or wet snow on sunny slopes; shady slopes may hold powder.',
    });
  });

  it('5 age: 3 days or older → maybe', () => {
    expect(est(snow([0, 0, 0, 20, 0, 0, 0]), recent())).toMatchObject({
      state: 'maybe',
      reason: 'The new snow is 3 days old: settled, and wind or sun may have changed it.',
    });
    expect(est(snow([0, 0, 0, 0, 20, 0, 0]), recent()).state).toBe('likely');
  });

  it('6 amount: a storm under 10 cm → maybe', () => {
    expect(est(snow([0, 0, 0, 0, 0, 1, 7]), recent())).toMatchObject({
      state: 'maybe',
      reason: 'Only ≈7 cm of new snow: you may feel the old surface.',
    });
    // days under 2 cm do not belong to the storm
    expect(est(snow([0, 0, 0, 0, 0, 1.5, 9]), recent()).reason).toMatch(/^Only ≈9 cm/);
  });

  it('the most severe cap wins; among equals the first in rule order', () => {
    // unlikely (wind) beats maybe (age, crust)
    expect(est(snow([0, 0, 0, 20, 0, 0, 0]), recent({ gustMax: 80, fzlMax: 2000 })).reason).toMatch(/^Strong wind/);
    // two maybes: crust (rule 2) before age (rule 5)
    expect(est(snow([0, 0, 0, 20, 0, 0, 0]), recent({ fzlMax: 2000 })).reason).toMatch(/^Crust likely below/);
    // two unlikelies: warmth (rule 2) before wind (rule 3)
    expect(est(snow(), recent({ tMax: 2, gustMax: 90 })).reason).toMatch(/^Warm since it snowed/);
    // no weather history comes last
    expect(est(snow([0, 0, 0, 0, 0, 0, 6]), null).reason).toMatch(/^Only ≈6 cm/);
  });

  it('works out the daily means from the stations when hnDays is missing', () => {
    const s = snow();
    delete s.hnDays;
    s.stations = [station({ hn: [0, 0, 0, 0, 0, 0, 20] }), station({ code: 'B2', hn: [0, 0, 0, 0, 0, 0, 30] })];
    expect(est(s, recent()).reason).toBe('≈25 cm of new snow since yesterday morning, cold and little wind since.');
  });
});

// ─────────────────────────── regressions (review C4, C8, C9, C10) ───────────────────────────

describe('snow that SLF’s daily figures don’t cover yet (C4, C8)', () => {
  // 05:30 local on 11 Dec: SLF's newest day is still 10 Dec (its 11 Dec figure covers the 24 h to 07:00).
  const NIGHT = Date.parse('2026-12-11T04:30:00Z');
  // ≈27 cm overnight in the model: 10 Dec 18:00 … 11 Dec 04:00
  const overnight = (t: string): Partial<HourSpec> =>
    in_(t, '2026-12-10T18:00', '2026-12-11T04:00') ? { snow: 2.5, precip: 2.5 / 0.7 } : {};
  const night = () => forecast(overnight, { today: '2026-12-11' });

  it('recentWeather counts model snow after 07:00 of SLF’s newest day, not of today', () => {
    const s = snow(DRY, '2026-12-10');
    const r = recentWeather(night(), NIGHT, s)!;
    expect(r.lateFrom).toBe('2026-12-10T07:00');
    expect(r.lateSnowCm).toBe(27.5); // 11 h × 2.5 cm
    // without SLF data the count starts at 07:00 today (nothing yet at 05:30)
    const bare = recentWeather(night(), NIGHT)!;
    expect(bare.lateFrom).toBe('2026-12-11T07:00');
    expect(bare.lateSnowCm).toBe(0);
  });

  it('05:30, SLF still at yesterday, overnight model snow → unknown, never "No fresh snow"', () => {
    const s = snow(DRY, '2026-12-10');
    expect(est(s, recentWeather(night(), NIGHT, s), NIGHT)).toEqual({
      state: 'unknown',
      label: 'Powder: not enough data',
      reason: LATE_EARLY,
    });
    // after 07:00 while SLF's new day is still missing
    const later = Date.parse('2026-12-11T07:15:00Z'); // 08:15
    expect(est(s, recentWeather(night(), later, s), later)).toMatchObject({ state: 'unknown', reason: LATE_LATER });
  });

  it('06:30, SLF at yesterday, 20 cm of model snow yesterday after 07:00 → unknown', () => {
    const morning = Date.parse('2026-12-10T05:30:00Z');
    const s = snow(DRY, '2026-12-09');
    const f = forecast((t) => (in_(t, '2026-12-09T08:00', '2026-12-09T23:00') ? { snow: 1.25 } : {}));
    expect(est(s, recentWeather(f, morning, s), morning)).toMatchObject({ state: 'unknown', reason: LATE_EARLY });
  });

  it('control: dry model, no depth rise, history covers the gap → still "No fresh snow"', () => {
    const s = snow(DRY, '2026-12-10');
    const f = forecast(() => ({}), { today: '2026-12-11' });
    expect(est(s, recentWeather(f, NIGHT, s), NIGHT).state).toBe('none');
  });

  it('a measured depth rise of ≥ 5 cm in 24 h at a station is never "No fresh snow"', () => {
    const rose = (hs24: number) =>
      snow(DRY, '2026-12-10', { stations: [station(), station({ code: 'B2', label: 'Beta', elevation: 2300, hs24 })] });
    expect(est(rose(12), recent())).toEqual({ state: 'unknown', label: 'Powder: not enough data', reason: LATE_LATER });
    expect(est(rose(5), null).state).toBe('unknown');
    // also when the last snowfall is more than 6 days old
    expect(est({ ...rose(8), lastSnowDate: '2026-12-03' }, recent()).state).toBe('unknown');
    expect(est(rose(4.9), recent()).state).toBe('none');
  });

  it('SLF’s newest day is yesterday and no weather history covers the gap → unknown', () => {
    const s = snow(DRY, '2026-12-09');
    expect(est(s, null)).toMatchObject({ state: 'unknown', reason: LATE_LATER });
    // a history that only counts from 07:00 today (no SLF data passed) doesn't cover 9 Dec 07:00 … 10 Dec 07:00
    expect(est(s, recent({ lateFrom: '2026-12-10T07:00' })).state).toBe('unknown');
    // covered and dry
    expect(est(s, recent({ lateFrom: '2026-12-09T07:00' })).state).toBe('none');
  });
});

describe('the window since SLF’s snowfall (C9)', () => {
  // SLF: 30 cm to 07:00 on 9 Dec. Model: ≈30 cm on 8 Dec, wind on 9 Dec, then a 1.5 cm flurry on 10 Dec 01–03.
  const s = snow([0, 0, 0, 0, 0, 30, 0]);
  const scene =
    (between: [string, string] | null, then: Partial<HourSpec>, flurry = 0.5) =>
    (t: string): Partial<HourSpec> => {
      if (in_(t, '2026-12-08T10:00', '2026-12-08T22:00')) return { snow: 2.3, precip: 3.3 };
      if (between && in_(t, between[0], between[1])) return then;
      if (flurry && in_(t, '2026-12-10T01:00', '2026-12-10T03:00')) return { snow: flurry, precip: flurry / 0.7 };
      return {};
    };

  it('a 1.5 cm flurry after a warm 95 km/h windstorm does not restart the window → unlikely', () => {
    const f = forecast(scene(['2026-12-09T09:00', '2026-12-09T16:00'], { temp: 3, fzl: 3400, gust: 95, sun: 1 }));
    const r = recentWeather(f, NOW, s)!;
    expect(r.snowStart).toBe('2026-12-08T10:00'); // the snowfall that overlaps SLF's storm, not the later flurry
    expect(r.snowEnd).toBe('2026-12-08T22:00');
    expect(r.sinceFrom).toBe('2026-12-08T23:00');
    expect(r.windFrom).toBe('2026-12-08T07:00'); // gusts from the start of SLF's storm day
    expect(r).toMatchObject({ tMax: 3, fzlMax: 3400, gustMax: 95, sunH: 8 });
    expect(est(s, r)).toMatchObject({ state: 'unlikely', reason: 'Warm since it snowed (up to +3 °C at the top): expect crust or wet snow.' });
    // same as without the flurry
    const calm = recentWeather(forecast(scene(['2026-12-09T09:00', '2026-12-09T16:00'], { temp: 3, fzl: 3400, gust: 95, sun: 1 }, 0)), NOW, s)!;
    expect(calm).toMatchObject({ tMax: r.tMax, fzlMax: r.fzlMax, gustMax: r.gustMax, sunH: r.sunH, sinceFrom: '2026-12-08T23:00' });
  });

  it('a cold 100 km/h windstorm, then the flurry → unlikely, strong wind', () => {
    const f = forecast(scene(['2026-12-09T06:00', '2026-12-09T20:00'], { gust: 100 }));
    const p = est(s, recentWeather(f, NOW, s));
    expect(p.state).toBe('unlikely');
    expect(p.reason).toMatch(/^Strong wind since it snowed \(gusts 100 km\/h at the top\)/);
  });

  it('since = the model snowfall’s end when that is earlier than SLF’s day end; gusts from SLF’s storm day', () => {
    // SLF: 25 cm to 07:00 on 10 Dec (storm day 9 Dec 07:00 … 10 Dec 07:00); model snowfall 9 Dec 18:00 … 10 Dec 05:00
    const f = forecast((t) => {
      if (t === '2026-12-09T10:00') return { gust: 80 }; // before the model's snowfall, inside SLF's storm day
      if (in_(t, '2026-12-09T18:00', '2026-12-10T05:00')) return { snow: 2 };
      return {};
    });
    const r = recentWeather(f, NOW, snow())!;
    expect(r.sinceFrom).toBe('2026-12-10T06:00');
    expect(r.windFrom).toBe('2026-12-09T07:00');
    expect(r.gustMax).toBe(80);
    expect(recentWeather(f, NOW)!.gustMax).toBe(20); // model-only: gusts from the model snowfall's start
  });

  it('a storm older than the model hours clamps to the whole window', () => {
    // SLF: 12 cm to 07:00 on 4 Dec; the model starts on 7 Dec
    const f = forecast((t) => {
      if (t === '2026-12-07T12:00') return { temp: 2 };
      if (in_(t, '2026-12-09T02:00', '2026-12-09T06:00')) return { snow: 1 };
      return {};
    });
    const r = recentWeather(f, NOW, snow([12, 0, 0, 0, 0, 0, 0]))!;
    expect(r.sinceFrom).toBe('2026-12-07T00:00');
    expect(r.windFrom).toBe('2026-12-07T00:00');
    expect(r.sinceHours).toBe(72 + 14);
    expect(r.tMax).toBe(2);
  });
});

describe('rain and warmth at the end of the snowfall (C10)', () => {
  // SLF: 25 cm to 07:00 on 10 Dec. Model: snow at −4 °C on 9 Dec 14–23, then 4 mm/h at +1.5 °C with 0.3 cm/h of snow.
  const f = forecast((t) => {
    if (in_(t, '2026-12-09T14:00', '2026-12-09T23:00')) return { snow: 1.8, precip: 2.6, temp: -4 };
    if (in_(t, '2026-12-10T00:00', '2026-12-10T03:00')) return { snow: 0.3, precip: 4, temp: 1.5, fzl: 3200 };
    return {};
  });

  it('the last 6 hours of the snowfall count for rain, temperature and freezing level', () => {
    for (const r of [recentWeather(f, NOW, snow())!, recentWeather(f, NOW)!]) {
      expect(r.snowEnd).toBe('2026-12-10T03:00');
      expect(r.tMax).toBe(1.5);
      expect(r.fzlMax).toBe(3200);
      expect(r.rainMm).toBe(14.3); // 4 × (4 − 0.3 / 0.7)
      expect(r.sunH).toBe(0);
    }
  });

  it('a rain tail on the new snow → unlikely', () => {
    expect(est(snow(), recentWeather(f, NOW, snow()))).toEqual({
      state: 'unlikely',
      label: 'Probably no powder',
      reason: 'Rain since it snowed: expect crust or wet snow.',
    });
  });

  it('hours before the last 6 of a long cold snowfall still do not count', () => {
    const g = forecast((t) => {
      if (in_(t, '2026-12-09T00:00', '2026-12-09T03:00')) return { snow: 1, temp: 1, fzl: 3200, precip: 3 }; // early, warm
      if (in_(t, '2026-12-09T04:00', '2026-12-09T20:00')) return { snow: 1.5, precip: 1.5 / 0.7, temp: -5 };
      return {};
    });
    const r = recentWeather(g, NOW)!;
    expect(r.snowStart).toBe('2026-12-09T00:00');
    expect(r.tMax).toBe(-5);
    expect(r.rainMm).toBe(0);
  });
});

// ─────────────────────────── re-verification residuals ───────────────────────────

describe('a later flurry never hides rain, warmth, sun or wind after the real snowfall', () => {
  const FLURRY = (t: string): Partial<HourSpec> | null =>
    in_(t, '2026-12-10T01:00', '2026-12-10T03:00') ? { snow: 0.5, precip: 0.5 / 0.7 } : null;
  const rank = { unlikely: 0, maybe: 1, unknown: 1, none: 1, likely: 2 } as const;
  const both = (hn: number[], scene: (t: string) => Partial<HourSpec>) => {
    const s = snow(hn);
    const run = (withFlurry: boolean) =>
      est(s, recentWeather(forecast((t) => (withFlurry && FLURRY(t)) || scene(t)), NOW, s));
    return { calm: run(false), flurry: run(true) };
  };

  it('rain overnight between the model snowfall and SLF’s day end → still unlikely with the flurry', () => {
    const { calm, flurry } = both([0, 0, 0, 0, 0, 30, 0], (t) => {
      if (in_(t, '2026-12-08T10:00', '2026-12-08T22:00')) return { snow: 2.3, precip: 3.3 };
      if (in_(t, '2026-12-08T23:00', '2026-12-09T06:00')) return { temp: 2, fzl: 3300, precip: 2 };
      return {};
    });
    expect(calm.state).toBe('unlikely');
    expect(flurry).toEqual(calm);
  });

  it('a sunny warm afternoon after the snowfall, SLF storm over two days → still unlikely with the flurry', () => {
    const { calm, flurry } = both([0, 0, 0, 0, 20, 10, 0], (t) => {
      if (in_(t, '2026-12-07T20:00', '2026-12-08T10:00')) return { snow: 2, precip: 2.9 };
      if (in_(t, '2026-12-08T11:00', '2026-12-08T15:00')) return { temp: 2, fzl: 3300, sun: 1 };
      return {};
    });
    expect(calm.state).toBe('unlikely');
    expect(flurry).toEqual(calm);
  });

  it('gusts while the model snowfall started a few hours before SLF’s storm day → still unlikely', () => {
    const { calm, flurry } = both([0, 0, 0, 0, 0, 30, 0], (t) => {
      if (in_(t, '2026-12-08T02:00', '2026-12-08T06:00')) return { snow: 2.5, precip: 3.6, gust: 100 };
      if (in_(t, '2026-12-08T07:00', '2026-12-08T14:00')) return { snow: 2.5, precip: 3.6 };
      return {};
    });
    expect(calm.state).toBe('unlikely');
    expect(flurry.reason).toMatch(/^Strong wind since it snowed/);
    expect(rank[flurry.state]).toBeLessThanOrEqual(rank[calm.state]);
  });

  it('a rain tail, then one light snowy hour 6 h later or a separate 1.2 cm flurry → still unlikely', () => {
    const base = (t: string): Partial<HourSpec> | null => {
      if (in_(t, '2026-12-09T14:00', '2026-12-09T23:00')) return { snow: 1.8, precip: 2.6, temp: -4 };
      if (in_(t, '2026-12-10T00:00', '2026-12-10T03:00')) return { snow: 0.3, precip: 4, temp: 1.5, fzl: 3200 };
      return null;
    };
    const blip = forecast((t) => base(t) ?? (t === '2026-12-10T09:00' ? { snow: 0.3, precip: 0.43 } : {}));
    const flurry = forecast((t) => base(t) ?? (in_(t, '2026-12-10T11:00', '2026-12-10T12:00') ? { snow: 0.6, precip: 0.86 } : {}));
    for (const f of [blip, flurry]) {
      const r = recentWeather(f, NOW, snow())!;
      expect(r).toMatchObject({ tMax: 1.5, fzlMax: 3200 });
      expect(r.rainMm).toBeGreaterThanOrEqual(14);
      expect(est(snow(), r).state).toBe('unlikely');
    }
  });

  it('warmth under 10+ model-cm of new snow does not count (powder on top)', () => {
    const f = forecast((t) => {
      if (in_(t, '2026-12-09T08:00', '2026-12-09T10:00')) return { temp: 2, fzl: 3200, snow: 0.3, precip: 3 };
      if (in_(t, '2026-12-09T11:00', '2026-12-10T02:00')) return { snow: 1.5, precip: 2.1, temp: -7 };
      return {};
    });
    const r = recentWeather(f, NOW, snow())!;
    expect(r.tMax).toBe(-6);
    expect(r.rainMm).toBe(0);
    expect(est(snow(), r).state).toBe('likely');
  });
});

describe('new snow SLF hasn’t counted yet also caps a fresh-snow estimate', () => {
  it('old SLF snow (5 days) and ≈25 cm of model snow since SLF’s day end → maybe, out of date', () => {
    const s = snow([0, 20, 0, 0, 0, 0, 0]);
    const f = forecast((t) => (in_(t, '2026-12-10T08:00', '2026-12-10T12:00') ? { snow: 5, precip: 7.1 } : {}));
    const r = recentWeather(f, NOW, s)!;
    expect(r.lateSnowCm).toBe(25);
    expect(est(s, r)).toMatchObject({
      state: 'maybe',
      reason: 'More snow may have fallen since SLF’s last daily figure, so this may be out of date.',
    });
  });

  it('SLF a day behind with a measured rise of 25 cm → never likely', () => {
    const NIGHT = Date.parse('2026-12-11T04:30:00Z'); // 05:30 on 11 Dec
    const s = snow([0, 0, 0, 0, 0, 0, 12], '2026-12-10', {
      stations: [station({ hs24: 25 }), station({ code: 'B2', label: 'Beta', elevation: 2300, hs24: 25 })],
    });
    const f = forecast(() => ({}), { today: '2026-12-11' }); // the model saw nothing
    const p = est(s, recentWeather(f, NIGHT, s), NIGHT);
    expect(p.state).toBe('maybe');
    expect(p.reason).toBe('More snow may have fallen since SLF’s last daily figure, so this may be out of date.');
  });

  it('SLF up to date, the depth rise is the snow it already counts → likely is still possible', () => {
    const s = snow([0, 0, 0, 0, 0, 0, 25], '2026-12-10', {
      stations: [station({ hs24: 25 }), station({ code: 'B2', label: 'Beta', elevation: 2300, hs24: 24 })],
    });
    const f = forecast((t) => (in_(t, '2026-12-09T18:00', '2026-12-10T05:00') ? { snow: 2, precip: 2.9 } : {}));
    expect(est(s, recentWeather(f, NOW, s)).state).toBe('likely');
  });
});

// ─────────────────────────── second verification round ───────────────────────────

describe('model snow, history and crusts that SLF does not back', () => {
  it('rain after SLF’s storm is not buried by later model snow SLF did not measure → unlikely', () => {
    for (const x of [0, 3, 4]) {
      const s = snow([0, 0, 0, 0, 0, 25, x]);
      const f = forecast((t) => {
        if (in_(t, '2026-12-08T10:00', '2026-12-09T05:00')) return { snow: 1.3, precip: 1.9 };
        if (in_(t, '2026-12-09T11:00', '2026-12-09T14:00')) return { temp: 2, precip: 2, fzl: 3200 };
        if (in_(t, '2026-12-09T18:00', '2026-12-10T04:00')) return { snow: 1, precip: 1.43 };
        return {};
      });
      expect(est(s, recentWeather(f, NOW, s))).toMatchObject({ state: 'unlikely', reason: 'Rain since it snowed: expect crust or wet snow.' });
    }
  });

  it('a tiny model flurry inside SLF’s storm day does not become “the snowfall” → still unlikely', () => {
    const s = snow([0, 0, 0, 0, 0, 0, 15]);
    const scene = (flurry: boolean) =>
      forecast((t) => {
        if (in_(t, '2026-12-08T04:00', '2026-12-08T16:00')) return { snow: 1, precip: 1.43, gust: 95 };
        if (in_(t, '2026-12-09T02:00', '2026-12-09T05:00')) return { temp: 1.5, precip: 2, fzl: 3200 };
        if (flurry && t === '2026-12-09T20:00') return { snow: 0.3, precip: 0.43 };
        return {};
      });
    for (const fl of [false, true]) expect(est(s, recentWeather(scene(fl), NOW, s)).state).toBe('unlikely');
  });

  it('rain just before SLF’s storm day under little new snow → maybe, a crust under the new snow', () => {
    const s = snow([0, 0, 0, 0, 0, 0, 14]);
    const f = forecast((t) => {
      if (in_(t, '2026-12-09T00:00', '2026-12-09T06:00')) return { temp: 2.5, precip: 3, fzl: 3300 };
      if (in_(t, '2026-12-09T08:00', '2026-12-10T02:00')) return { snow: 0.35, precip: 0.5, temp: -8 };
      return {};
    });
    const r = recentWeather(f, NOW, s)!;
    expect(r.underRainMm).toBeGreaterThan(10);
    expect(est(s, r)).toMatchObject({
      state: 'maybe',
      reason: 'Rain or warmth just before it snowed: you may feel a crust under the new snow.',
    });
    // 20 cm or more of SLF new snow covers it
    const deep = snow([0, 0, 0, 0, 0, 0, 25]);
    expect(est(deep, recentWeather(f, NOW, deep)).state).toBe('likely');
  });

  it('a history that doesn’t reach back to SLF’s last snow day is incomplete → maybe', () => {
    const s = snow([0, 0, 0, 0, 25, 0, 0]); // storm day 8 Dec (7 Dec 07:00 … 8 Dec 07:00)
    const full = forecast((t) => {
      if (in_(t, '2026-12-07T08:00', '2026-12-08T04:00')) return { snow: 1.2, precip: 1.7 };
      if (in_(t, '2026-12-08T11:00', '2026-12-08T16:00')) return { temp: 3, fzl: 3300, sun: 1, precip: 1 };
      return {};
    });
    expect(est(s, recentWeather(full, NOW, s)).state).toBe('unlikely');
    const p = full.past!;
    const cut = <T,>(a: T[]) => a.slice(48); // only the last 24 past hours (9 Dec)
    const short: WeatherForecast = {
      ...full,
      past: { time: cut(p.time), temp: cut(p.temp), gust: cut(p.gust), freezingLevel: cut(p.freezingLevel), snowfall: cut(p.snowfall), precip: cut(p.precip), sun: cut(p.sun) },
    };
    const r = recentWeather(short, NOW, s)!;
    expect(r.complete).toBe(false);
    expect(est(s, r)).toMatchObject({ state: 'maybe', reason: 'The weather history doesn’t cover all the time since it snowed, so this can’t say more.' });
  });

  it('a history that stops hours before now is incomplete', () => {
    const f = forecast();
    f.hourly = { ...f.hourly, time: [], temp: [], gust: [], freezingLevel: [], snowfall: [], precip: [], sun: [] };
    const r = recentWeather(f, NOW, snow())!;
    expect(r.upToNow).toBe(false);
    expect(est(snow(), r).state).not.toBe('likely');
  });

  it('a few small days that add up to ≥ 5 cm are not “No fresh snow”', () => {
    expect(est(snow([0, 0, 0, 0, 4, 4, 4], '2026-12-10', { hn3: 12 }), recent())).toEqual({
      state: 'maybe',
      label: 'Maybe powder',
      reason: 'Only ≈12 cm of new snow in the last 3 days: you may feel the old surface.',
    });
  });

  it('rain in the hour in progress counts (sums are labelled with the end of their hour)', () => {
    const f = forecast((t) => {
      if (in_(t, '2026-12-09T18:00', '2026-12-10T05:00')) return { snow: 2, precip: 2.9, temp: -8 };
      if (t === '2026-12-10T13:00') return { precip: 3, temp: 0.5 };
      return {};
    });
    const at1255 = Date.parse('2026-12-10T11:55:00Z');
    const r = recentWeather(f, at1255, snow())!;
    expect(r.to).toBe('2026-12-10T13:00');
    expect(r.rainMm).toBe(3);
    expect(est(snow(), r, at1255).state).toBe('unlikely');
  });
});
