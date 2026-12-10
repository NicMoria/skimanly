import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { forecastNewSnowCm, snowFlags } from '@/lib/conditions';
import type { AsyncState } from '@/lib/data';
import type { DayOption } from '@/lib/format';
import type { PowderEstimate } from '@/lib/powder';
import type { TourSnow } from '@/lib/routes';
import type { ConditionFlag, DayWeather, SnowReport, SnowStation, TourIndexEntry } from '@/lib/types';
import {
  TourSnowSection,
  fmtForecastSnow,
  fmtNewSnow,
  forecastSnowLine,
  mergeStations,
  newSnowCaption,
  powderCaution,
  powderView,
  stationNewSnowText,
  stationsElevationText,
} from '../ConditionsSections';
import TourListPanel, {
  EMPTY_FILTERS,
  hasFilter,
  hasSnowFilter,
  newSnowOffText,
  rowSnowOf,
  rowSnowText,
  snowChipSummary,
  type ListItem,
  type RowSnow,
  type TourFilters,
} from '../TourListPanel';

const st = (code: string, extra: Partial<SnowStation> = {}): SnowStation => ({
  code,
  label: code,
  lat: 46.5,
  lon: 8,
  elevation: 2200,
  hs: 80,
  hs24: null,
  ta: -5,
  vw: 10,
  vwMax: 20,
  time: '2026-12-10T08:00:00Z',
  ...extra,
});

const snow = (extra: Partial<TourSnow> = {}): TourSnow => ({
  hs: 55,
  stations: [st('A'), st('B')],
  hn1: 4,
  hn3: 18,
  hn7: 25,
  hnMax3: 20,
  lastDate: '2026-12-10',
  lastSnowDate: '2026-12-09',
  elMin: 2070,
  elMax: 2730,
  ...extra,
});

const day = (date: string, snowfallCm: number, tMin = 0, tMax = 2): DayWeather => ({
  date,
  tMin,
  tMax,
  snowfallCm,
  precipMm: 0,
  windMax: 10,
  gustMax: 20,
  freezingLevelMax: 1500,
  weatherCode: 3,
  sunrise: '',
  sunset: '',
});

const powder = (state: PowderEstimate['state'], label: string, reason: string): PowderEstimate => ({ state, label, reason });

describe('snow filters', () => {
  it('counts the new-snow filter as a filter', () => {
    expect(hasFilter(EMPTY_FILTERS)).toBe(false);
    expect(hasSnowFilter({ ...EMPTY_FILTERS, fresh: 10 })).toBe(true);
    expect(hasFilter({ ...EMPTY_FILTERS, fresh: 10 })).toBe(true);
    expect(hasFilter({ ...EMPTY_FILTERS, snow: 30 })).toBe(true);
  });

  it('sums up the chip', () => {
    expect(snowChipSummary({ snow: 0, fresh: 0 })).toBe('');
    expect(snowChipSummary({ snow: 60, fresh: 20 })).toBe('60+ cm · 20+ new');
    expect(snowChipSummary({ snow: 100, fresh: 0 })).toBe('100+ cm');
    expect(snowChipSummary({ snow: 0, fresh: 10 })).toBe('10+ cm new');
  });
});

describe('list row snow', () => {
  it('shows depth and 3-day new snow from 1 cm', () => {
    expect(rowSnowText({ hs: 45, hn3: 12.4 })).toEqual({ text: '45 cm · +12 new', aria: 'Snow about 45 cm, 12 cm new in 3 days.' });
    expect(rowSnowText({ hs: 45, hn3: 0.6 })).toEqual({ text: '45 cm', aria: 'Snow about 45 cm.' });
    expect(rowSnowText({ hs: 45, hn3: null })).toEqual({ text: '45 cm', aria: 'Snow about 45 cm.' });
  });
});

describe('snow on this tour', () => {
  it('formats new snow', () => {
    expect(fmtNewSnow(null)).toBe('–');
    expect(fmtNewSnow(undefined)).toBe('–');
    expect(fmtNewSnow(0)).toBe('0 cm');
    expect(fmtNewSnow(0.4)).toBe('0 cm');
    expect(fmtNewSnow(12.4)).toBe('+12 cm');
  });

  it('names the station elevations', () => {
    expect(stationsElevationText(snow())).toBe('From stations at 2070–2730 m');
    expect(stationsElevationText(snow({ elMin: 2400, elMax: 2400 }))).toBe('From stations at 2400 m');
    expect(stationsElevationText(snow({ stations: [st('A')], elMin: 2070, elMax: 2070 }))).toBe('From a station at 2070 m');
  });

  it('says when the SLF new-snow day ends', () => {
    expect(newSnowCaption('2026-12-10', '2026-12-10')).toBe('SLF snow model, to 07:00 today');
    expect(newSnowCaption('2026-12-08', '2026-12-10')).toBe('SLF snow model, to 07:00 Tue');
    expect(newSnowCaption(null, '2026-12-10')).toBe('No new-snow data from SLF right now.');
  });

  it('sums the forecast for the 3 days after today, cold-snow corrected', () => {
    const today = '2026-12-10';
    expect(forecastSnowLine(null, today)).toBeNull();
    // a day missing: say nothing rather than "no snow"
    expect(forecastSnowLine([day('2026-12-10', 0), day('2026-12-11', 0), day('2026-12-12', 0)], today)).toBeNull();
    const dry = [day('2026-12-10', 30), day('2026-12-11', 0), day('2026-12-12', 0.2), day('2026-12-13', 0)];
    expect(forecastSnowLine(dry, today)).toBe('No snow forecast for the next 3 days.');
    const later = [day('2026-12-11', 0), day('2026-12-12', 4), day('2026-12-13', 3)];
    expect(forecastSnowLine(later, today)).toBe('No snow tomorrow · +7 cm in the next 3 days');
    const cold = [day('2026-12-11', 10, -10, -6), day('2026-12-12', 5, -10, -6), day('2026-12-13', 0)];
    const t = Math.round(forecastNewSnowCm(cold[0]));
    const sum = Math.round(forecastNewSnowCm(cold[0]) + forecastNewSnowCm(cold[1]));
    expect(t).toBeGreaterThan(10);
    expect(forecastSnowLine(cold, today)).toBe(`+${t} cm tomorrow · +${sum} cm in the next 3 days`);
  });

  it('shows the corrected forecast in the weather stat', () => {
    expect(fmtForecastSnow(day('2026-12-11', 0))).toBe('0 cm');
    const cold = day('2026-12-11', 10, -10, -6);
    expect(fmtForecastSnow(cold)).toBe(`≈ ${Math.round(forecastNewSnowCm(cold))} cm`);
  });

  it('never uses verdict colours and never says powder on a Not today tour', () => {
    const likely = powder('likely', 'Powder likely', '≈18 cm of new snow in the last 2 days, cold and little wind since.');
    const maybe = powder('maybe', 'Maybe powder', 'Windy since it snowed: wind-packed in places, powder in sheltered spots.');
    expect(powderView(likely, snow(), false)).toEqual({ tone: 'sky', label: likely.label, reason: likely.reason });
    expect(powderView(maybe, snow(), false)?.tone).toBe('slate');

    expect(powderView(likely, snow(), true)).toEqual({
      tone: 'slate',
      label: 'New snow',
      reason: '≈18 cm in the last days raises avalanche danger today.',
    });
    // less than 1 cm in 3 days: the 7-day sum
    expect(powderView(maybe, snow({ hn3: 0, hn7: 12 }), true)?.reason).toBe('≈12 cm in the last days raises avalanche danger today.');
    expect(powderView(maybe, snow({ hn3: null, hn7: null }), true)?.reason).toBe('New snow in the last days raises avalanche danger today.');

    const unlikely = powder('unlikely', 'Probably no powder', 'Rain since it snowed: expect crust or wet snow.');
    expect(powderView(unlikely, snow(), true)).toBeNull();
    const none = powder('none', 'No fresh snow', 'Less than 5 cm of new snow on any day this week.');
    expect(powderView(none, snow(), true)).toEqual({ tone: 'slate', label: none.label, reason: none.reason });
    for (const p of [likely, maybe, unlikely, none, powder('unknown', 'Powder: not enough data', 'No SLF station near this tour reports new snow.')]) {
      const v = powderView(p, snow(), true);
      expect(/powder/i.test(`${v?.label ?? ''} ${v?.reason ?? ''}`)).toBe(false);
    }
  });

  it('shows no snow quality without an estimate', () => {
    expect(powderView(powder('unknown', 'Powder: not enough data', 'x'), null, false)).toBeNull();
    expect(powderView(null, snow(), false)).toBeNull();
  });

  it('gives each station its new snow: the higher of the depth change and SLF’s last day, as the flags count it', () => {
    expect(stationNewSnowText(st('A', { hn: [0, 3, 12.4], hs24: 5 }))).toBe('+12 cm in 24 h');
    // SLF's day ends at ≈07:00: a larger measured rise since then is never hidden behind it
    expect(stationNewSnowText(st('A', { hn: [5, 0], hs24: 5 }))).toBe('+5 cm in 24 h');
    expect(stationNewSnowText(st('C', { hn: [0, 0, 0, 0, 0, 0, 0], hs24: 30 }))).toBe('+30 cm in 24 h');
    expect(stationNewSnowText(st('A', { hn: [5, null], hs24: -3 }))).toBe('−3 cm in 24 h');
    expect(stationNewSnowText(st('A', { hn: [0], hs24: -3 }))).toBe('0 cm in 24 h');
    expect(stationNewSnowText(st('A', { hs24: 0.3 }))).toBe('0 cm in 24 h');
    expect(stationNewSnowText(st('A'))).toBe('snow depth');
  });

  it('station rows never show less new snow than the flag above them', () => {
    // Live case (Jostsee): measured +25 cm in 24 h, SLF's model day to 07:00 +14.7 cm
    const now = Date.now();
    const jostsee = st('OBW2', { label: 'Jostsee', elevation: 2432, hs24: 25, hn: [0, 0, 0, 0, 0, 0, 14.7], time: new Date(now).toISOString() });
    expect(stationNewSnowText(jostsee)).toBe('+25 cm in 24 h');
    expect(snowFlags([jostsee], now)[0].text).toBe('+25 cm of new snow in 24 h at Jostsee (2432 m)');
  });

  it('merges the estimate stations with the route file stations', () => {
    const a = [st('A'), st('B')];
    const b = [st('B', { hs: 1 }), st('C')];
    const m = mergeStations(a, b);
    expect(m.map((s) => s.code)).toEqual(['A', 'B', 'C']);
    expect(m[1]).toBe(a[1]);
    expect(mergeStations([], b).map((s) => s.code)).toEqual(['B', 'C']);
  });
});

// ─────────── powder row next to red data (C1) ───────────

const flag = (severity: ConditionFlag['severity'], text: string = severity): ConditionFlag => ({ severity, text });
const likelyPowder = powder('likely', 'Powder likely', '≈48 cm of new snow in the last 2 days, cold and little wind since.');
const today0: DayOption = { offset: 0, date: '2026-12-10', label: 'Today', long: 'Thu 10 Dec' };

function snowSection(p: {
  stations: SnowStation[];
  snow: TourSnow | null;
  powder: PowderEstimate | null;
  verdictRed: boolean | null;
  weatherFlags?: ConditionFlag[];
}): string {
  const state: AsyncState<SnowReport> = {
    data: { fetchedAt: new Date().toISOString(), stations: p.stations },
    error: null,
    loading: false,
    reload: () => {},
  };
  return renderToStaticMarkup(
    createElement(TourSnowSection, {
      state,
      snow: p.snow,
      stations: p.stations,
      buildStations: 'some',
      powder: p.powder,
      verdictRed: p.verdictRed,
      weatherFlags: p.weatherFlags ?? [],
      forecastDays: null,
      dayOption: today0,
      section: false,
    }),
  );
}

describe('powder row: never an invitation next to red data', () => {
  const calm = { hn1: 4, hn3: 18, hnMax3: 20 };

  it('treats any red flag or ≥ 40 cm of new snow like a Not today verdict', () => {
    expect(powderCaution(null, [flag('red')], calm)).toBeNull(); // the verdict is still being worked out
    expect(powderCaution(true, [], calm)).toBe(true);
    expect(powderCaution(false, [flag('green'), flag('orange')], calm)).toBe(false);
    expect(powderCaution(false, [flag('orange'), flag('red')], calm)).toBe(true);
    expect(powderCaution(false, [], { ...calm, hn1: 44 })).toBe(true);
    expect(powderCaution(false, [], { ...calm, hnMax3: 40 })).toBe(true);
    expect(powderCaution(false, [], { ...calm, hn3: 47.5 })).toBe(true);
    expect(powderCaution(false, [], { hn1: null, hn3: null, hnMax3: 39.9 })).toBe(false);
    expect(powderCaution(false, [], null)).toBe(false);
  });

  it('a Favourable / Be careful tour with a red station flag gets the cautious line, not "Powder likely"', () => {
    const t = new Date().toISOString();
    const A = st('A', { elevation: 2300, hs: 120, hs24: 42, hn: [0, 0, 0, 0, 0, 3, 42], time: t, type: 'SNOW_FLAT' });
    const B = st('B', { elevation: 2400, hs: 120, hs24: 45, hn: [0, 0, 0, 0, 0, 4, 46], time: t, type: 'SNOW_FLAT' });
    const est = snow({ stations: [A, B], hn1: 44, hn3: 47.5, hn7: 47.5, hnMax3: 50 });
    const html = snowSection({ stations: [A, B], snow: est, powder: likelyPowder, verdictRed: false });
    expect(html).toContain('+46 cm of new snow in 24 h at B (2400 m)');
    expect(html).not.toMatch(/powder/i);
    expect(html).toContain('≈48 cm in the last days raises avalanche danger today.');
  });

  it('a red weather flag for the day does the same, and nothing shows while the verdict loads', () => {
    const t = new Date().toISOString();
    const A = st('A', { hs: 120, hs24: 3, hn: [0, 0, 0, 0, 0, 3, 5], time: t });
    const est = snow({ stations: [A] });
    const heavy = flag('red', 'Heavy snowfall: ≈45 cm of new snow — avalanche danger rises fast');
    expect(snowSection({ stations: [A], snow: est, powder: likelyPowder, verdictRed: false, weatherFlags: [heavy] })).not.toMatch(/powder/i);
    // without any red data the estimate shows as it is
    expect(snowSection({ stations: [A], snow: est, powder: likelyPowder, verdictRed: false })).toContain('Powder likely');
    // still loading: no snow-quality line at all
    const loading = snowSection({ stations: [A], snow: est, powder: likelyPowder, verdictRed: null });
    expect(loading).not.toMatch(/powder|raises avalanche danger/i);
  });
});

// ─────────── list rows (C14, C15) ───────────

const entry = (i: number): TourIndexEntry => ({
  id: `st-${i}`,
  n: `Tour ${i}`,
  r: '',
  d: 'WS',
  lat: 46.5,
  lon: 8,
  slat: 46.49,
  slon: 8,
  el: 2500,
  g: 1000,
  km: 5,
  t: '',
  lo: 1500,
  hi: 2500,
  rg: '',
  mx: 0 as TourIndexEntry['mx'],
  wz: 0,
});

function list(p: {
  items: ListItem[];
  rowSnow: (e: TourIndexEntry) => RowSnow | null;
  filters?: TourFilters;
  snowStatus?: 'ok' | 'noNewSnow';
  newSnowStale?: boolean;
}): string {
  const noop = () => {};
  return renderToStaticMarkup(
    createElement(TourListPanel, {
      situation: null,
      bulletinState: 'ok',
      verdictState: 'ok',
      onRetryLive: noop,
      liveNote: null,
      items: p.items,
      totalInView: p.items.length,
      filters: p.filters ?? EMPTY_FILTERS,
      onFilters: noop,
      savedIds: new Set<string>(),
      regionNames: {},
      indexState: 'ok',
      onRetryIndex: noop,
      onSelect: noop,
      onAbout: noop,
      snowStatus: p.snowStatus ?? 'ok',
      newSnowStale: p.newSnowStale ?? false,
      rowSnow: p.rowSnow,
      onRetrySnow: noop,
      onOpenSnow: noop,
    }),
  );
}

describe('list rows: snow for the shown rows only', () => {
  it('works out snow for the 40 rows on screen, not every tour in view', () => {
    const items: ListItem[] = Array.from({ length: 500 }, (_, i) => ({ entry: entry(i), cls: 'green' }));
    const rowSnow = vi.fn((_e: TourIndexEntry): RowSnow => ({ hs: 80, hn3: 12 }));
    const html = list({ items, rowSnow });
    expect(rowSnow).toHaveBeenCalledTimes(40);
    expect(rowSnow.mock.calls.map(([e]) => e.id)).toEqual(items.slice(0, 40).map((it) => it.entry.id));
    expect(html).toContain('80 cm · +12 new');
    expect(html).toContain('Snow from the nearest SLF stations, an estimate.');
  });
});

describe('list rows and the new-snow filter: out-of-date SLF daily data (C15)', () => {
  it('leaves out-of-date new snow off the row, keeps the depth', () => {
    expect(rowSnowOf({ hs: 90, hn3: 45 }, true)).toEqual({ hs: 90, hn3: 45 });
    expect(rowSnowOf({ hs: 90, hn3: 45 }, false)).toEqual({ hs: 90, hn3: null });
    expect(rowSnowText(rowSnowOf({ hs: 90, hn3: 45 }, false) as RowSnow).text).toBe('90 cm');
    expect(rowSnowOf(null, true)).toBeNull();
  });

  it('says the new-snow filter is off because the data is out of date', () => {
    expect(newSnowOffText(true, false)).toBe('SLF’s new-snow data is out of date, so the new-snow filter is off.');
    expect(newSnowOffText(true, true)).toBe('SLF’s new-snow data is out of date, so only the depth filter is on.');
    expect(newSnowOffText(false, false)).toBe('SLF’s new-snow data didn’t load, so the new-snow filter is off.');
    expect(newSnowOffText(false, true)).toBe('SLF’s new-snow data didn’t load, so only the depth filter is on.');
    const html = list({
      items: [{ entry: entry(1), cls: 'green' }],
      rowSnow: () => ({ hs: 90, hn3: null }),
      filters: { ...EMPTY_FILTERS, fresh: 20 },
      snowStatus: 'noNewSnow',
      newSnowStale: true,
    });
    expect(html).toContain('SLF’s new-snow data is out of date, so the new-snow filter is off.');
    expect(html).not.toContain('+45 new');
  });
});
