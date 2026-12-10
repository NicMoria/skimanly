import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  IMIS_DAILY_SNOW_URL,
  IMIS_MEASUREMENTS_URL,
  IMIS_STATIONS_URL,
  buildSnowReport,
  dailyNewSnow,
  type ImisDailySnow,
  type ImisMeasurement,
  type ImisStation,
} from '@/lib/server/snow';

const T0 = Date.UTC(2026, 11, 10, 15, 0); // newest 30-min row
const at = (h: number) => new Date(T0 + h * 3600_000).toISOString();
const NOW = new Date('2026-12-10T15:10:00Z');

const stations: ImisStation[] = [
  { code: 'AAA2', label: 'Alpha', lat: 46.5, lon: 8.1, elevation: 2400, type: 'SNOW_FLAT' },
  { code: 'SLP3', label: 'Slope', lat: 46.6, lon: 8.2, elevation: 2300, type: 'SNOW_SLOPE' },
  { code: 'THN2', label: 'Thin', lat: 46.7, lon: 8.3, elevation: 1600 },
];

const meas: ImisMeasurement[] = [
  // AAA2: TSS reads above 0 on snow (sensor bias) → clamped to 0. Rows at −24 h and older are outside the 24 h.
  { station_code: 'AAA2', measure_date: at(-25), HS: 40, TA_30MIN_MEAN: 9, VW_30MIN_MAX: 30, TSS_30MIN_MEAN: 5 },
  { station_code: 'AAA2', measure_date: at(-24), HS: 41, TA_30MIN_MEAN: 8, VW_30MIN_MAX: 29, TSS_30MIN_MEAN: 4 },
  { station_code: 'AAA2', measure_date: at(-12), HS: 50, TA_30MIN_MEAN: -1.26, VW_30MIN_MAX: 12.5, TSS_30MIN_MEAN: 0.8 },
  { station_code: 'AAA2', measure_date: at(-6), HS: 55, TA_30MIN_MEAN: -3, VW_30MIN_MAX: null, TSS_30MIN_MEAN: -1 },
  { station_code: 'AAA2', measure_date: at(0), HS: 60, TA_30MIN_MEAN: -4, VW_30MIN_MAX: 3, TSS_30MIN_MEAN: null },
  // SLP3: all below 0.
  { station_code: 'SLP3', measure_date: at(-3), HS: 30, TA_30MIN_MEAN: -5, VW_30MIN_MAX: 1, TSS_30MIN_MEAN: -2.34 },
  { station_code: 'SLP3', measure_date: at(0), HS: 31, TA_30MIN_MEAN: -6, TSS_30MIN_MEAN: -8 },
  // THN2: under 5 cm the surface sensor reads the ground.
  { station_code: 'THN2', measure_date: at(-1), HS: 4.9, TSS_30MIN_MEAN: 10 },
  { station_code: 'THN2', measure_date: at(0), HS: 4.9, TSS_30MIN_MEAN: 12 },
];

const rec = (code: string, date: string, hn: number | null): ImisDailySnow => ({
  station_code: code,
  measure_date: `${date}T00:00:00`, // no Z, as SLF sends it
  HS: 50,
  HN_1D: hn,
});

// 8 dates (Dec 3–10) in shuffled order, like period_in_days=7.
const daily: ImisDailySnow[] = [
  rec('AAA2', '2026-12-10', 23.56),
  rec('AAA2', '2026-12-03', 9.9), // the oldest of 8: dropped
  rec('AAA2', '2026-12-05', null),
  rec('AAA2', '2026-12-04', 0),
  rec('AAA2', '2026-12-06', 2.04),
  rec('AAA2', '2026-12-08', 5),
  rec('AAA2', '2026-12-07', 0),
  rec('AAA2', '2026-12-09', 12.34),
  // SLP3: no record for Dec 8, a negative value (invalid) on Dec 9.
  rec('SLP3', '2026-12-04', 1),
  rec('SLP3', '2026-12-09', -3),
  rec('SLP3', '2026-12-10', 7),
  // Not in the report (no 30-min HS).
  rec('ZZZ2', '2026-12-10', 40),
];

const DATES = ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10'];

describe('daily new snow', () => {
  it('keeps the newest 7 dates, oldest first, and aligns hn to them', () => {
    const r = buildSnowReport(stations, meas, NOW, daily);
    expect(r.dailyDates).toEqual(DATES);
    const by = Object.fromEntries(r.stations.map((s) => [s.code, s]));
    expect(by.AAA2.hn).toEqual([0, null, 2, 0, 5, 12.3, 23.6]);
    expect(by.SLP3.hn).toEqual([1, null, null, null, null, null, 7]); // missing and negative → null, never 0
    expect(by.THN2.hn).toEqual([null, null, null, null, null, null, null]); // not in daily snow
    expect(r.stations.map((s) => s.code)).toEqual(['AAA2', 'SLP3', 'THN2']);
  });

  it('keeps 7 consecutive dates when SLF skips a day', () => {
    const d = dailyNewSnow(daily.filter((x) => !x.measure_date.startsWith('2026-12-07')))!;
    expect(d.dates).toEqual(DATES);
    expect(d.hn.get('AAA2')).toEqual([0, null, 2, null, 5, 12.3, 23.6]);
  });

  it('leaves dailyDates and hn out when daily snow is missing', () => {
    for (const missing of [undefined, null, [], [{ station_code: 'AAA2', measure_date: 'garbage', HN_1D: 3 }]]) {
      const r = buildSnowReport(stations, meas, NOW, missing as ImisDailySnow[] | null | undefined);
      expect(r.dailyDates).toBeUndefined();
      expect(r.stations.every((s) => !('hn' in s))).toBe(true);
      expect(r.stations).toHaveLength(3);
    }
  });
});

describe('24 h maxima', () => {
  const r = buildSnowReport(stations, meas, NOW, daily);
  const by = Object.fromEntries(r.stations.map((s) => [s.code, s]));

  it('clamps the surface temperature to ≤ 0 and drops it on thin snow', () => {
    expect(by.AAA2.tssMax).toBe(0); // +0.8 on snow → 0; the +4/+5 rows are older than 24 h
    expect(by.SLP3.tssMax).toBe(-2.3);
    expect(by.THN2.tssMax).toBeNull(); // HS 4.9 cm
  });

  it('takes air temperature and gust maxima over the last 24 h, gusts in km/h', () => {
    expect(by.AAA2.taMax).toBe(-1.3);
    expect(by.AAA2.gustMax).toBe(45); // 12.5 m/s
    expect(by.SLP3.gustMax).toBe(3.6);
    expect(by.THN2.taMax).toBeNull();
    expect(by.THN2.gustMax).toBeNull();
  });

  it('passes the station type through and keeps the existing fields', () => {
    expect(by.AAA2.type).toBe('SNOW_FLAT');
    expect(by.SLP3.type).toBe('SNOW_SLOPE');
    expect('type' in by.THN2).toBe(false);
    expect(by.AAA2).toMatchObject({ hs: 60, hs24: 19, ta: -4, vwMax: 10.8, time: at(0) });
  });
});

describe('getSnowReport', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetModules();
  });

  const mockUpstream = (dailyRes: () => Response) =>
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === IMIS_STATIONS_URL) return new Response(JSON.stringify(stations));
      if (url === IMIS_MEASUREMENTS_URL) return new Response(JSON.stringify(meas));
      if (url === IMIS_DAILY_SNOW_URL) return dailyRes();
      return new Response('not found', { status: 404 });
    });

  it('adds daily new snow when it loads', async () => {
    const spy = mockUpstream(() => new Response(JSON.stringify(daily)));
    const { getSnowReport } = await import('@/lib/server/snow');
    const r = await getSnowReport();
    expect(spy).toHaveBeenCalledTimes(3);
    expect(r.dailyDates).toEqual(DATES);
    expect(r.stations.find((s) => s.code === 'AAA2')?.hn?.[6]).toBe(23.6);
  });

  it('still serves the report when daily snow fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const bad of [() => new Response('down', { status: 503 }), () => new Response('[]')]) {
      vi.resetModules();
      mockUpstream(bad);
      const { getSnowReport } = await import('@/lib/server/snow');
      const r = await getSnowReport();
      expect(r.stations.map((s) => s.code)).toEqual(['AAA2', 'SLP3', 'THN2']);
      expect(r.dailyDates).toBeUndefined();
      expect(r.stations.every((s) => s.hn === undefined)).toBe(true);
      vi.restoreAllMocks();
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    }
  });
});
