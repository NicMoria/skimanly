/**
 * Weather for network sections: the app asks /api/weather for a section's forecast at the top of the section entry
 * (lat / lon / el from tour-lines.json). The route serves only known points, so the build writes those tops to
 * src/data/section-summits.json, and the lookup takes them next to the tour summits of the full index.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SECTION_EL_TOLERANCE_M,
  SUMMIT_TOLERANCE_DEG,
  createSummitLookup,
  knownWeatherPoints,
  snapWeatherQuery,
  type SectionSummitsFile,
  type SummitPoint,
} from '@/lib/server/weather';
import { zurichDate } from '@/lib/format';
import type { TourIndexFile, TourLinesFile } from '@/lib/types';

const read = <T,>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;
const linesFile = read<TourLinesFile>('public/data/tour-lines.json');
const summitsFile = read<SectionSummitsFile>('src/data/section-summits.json');
const tours = read<TourIndexFile>('src/data/tours-index.full.json').tours as SummitPoint[];
const sections = linesFile.sections;

const tourLookup = createSummitLookup(tours);
const lookup = createSummitLookup(knownWeatherPoints(tours, summitsFile));
const all: SummitPoint[] = knownWeatherPoints(tours, summitsFile);

const RAD = Math.PI / 180;
const distM = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => {
  const x = (b.lon - a.lon) * RAD * Math.cos(((a.lat + b.lat) / 2) * RAD);
  const y = (b.lat - a.lat) * RAD;
  return 6_371_000 * Math.hypot(x, y);
};
/** A section top that no tour summit is near: only the section points can serve it. */
const lone = sections.find((s) => tours.every((t) => Math.max(Math.abs(t.lat - s.lat), Math.abs(t.lon - s.lon)) > 2 * SUMMIT_TOLERANCE_DEG));
/** A point ≥ 2 km from every tour summit and section top, near that section (so inside Switzerland). */
function farPoint(): SummitPoint | null {
  if (!lone) return null;
  for (const km of [2.5, 3, 4, 5, 8, 12])
    for (let brg = 0; brg < 360; brg += 30) {
      const p = {
        lat: lone.lat + ((km * 1000) / 111_000) * Math.cos(brg * RAD),
        lon: lone.lon + ((km * 1000) / (111_000 * Math.cos(lone.lat * RAD))) * Math.sin(brg * RAD),
        el: lone.el,
      };
      if (all.every((q) => distM(p, q) >= 2000)) return p;
    }
  return null;
}

describe('section-summits.json', () => {
  it('holds exactly the top (lat, lon, el) of every section of tour-lines.json, from the same build', () => {
    expect(sections.length).toBeGreaterThan(0);
    expect(summitsFile.v).toBe(1);
    expect(summitsFile.generatedAt).toBe(linesFile.generatedAt);
    expect(summitsFile.points).toEqual(sections.map((s) => [s.lat, s.lon, s.el]));
  });
});

describe('weather lookup for sections', () => {
  it('serves a real section top that no tour summit is near', () => {
    expect(lone).toBeDefined();
    const s = lone!;
    const q = { lat: Number(s.lat.toFixed(3)), lon: Number(s.lon.toFixed(3)), elevation: s.el };
    expect(tourLookup(q)).toBeNull(); // the tour summits alone would refuse it (the 400 the app got)
    expect(lookup(q)).toEqual(snapWeatherQuery({ lat: s.lat, lon: s.lon, elevation: s.el }));
  });

  it('serves a section top only near its own elevation (it is not a named summit)', () => {
    const s = lone!;
    const at = (elevation: number | null) => lookup({ lat: Number(s.lat.toFixed(3)), lon: Number(s.lon.toFixed(3)), elevation });
    const want = snapWeatherQuery({ lat: s.lat, lon: s.lon, elevation: s.el });
    expect(at(s.el + SECTION_EL_TOLERANCE_M)).toEqual(want);
    expect(at(s.el - SECTION_EL_TOLERANCE_M)).toEqual(want);
    expect(at(null)).toEqual(want);
    expect(at(s.el + SECTION_EL_TOLERANCE_M + 50)).toBeNull();
    expect(at(s.el - 1000)).toBeNull();
  });

  it('serves every section top, as the app sends it and snapped', () => {
    const missed = sections.filter(
      (s) =>
        !lookup({ lat: Number(s.lat.toFixed(3)), lon: Number(s.lon.toFixed(3)), elevation: Math.round(s.el) }) ||
        !lookup({ lat: Number(s.lat.toFixed(2)), lon: Number(s.lon.toFixed(2)), elevation: Math.round(s.el / 50) * 50 }),
    );
    expect(missed.map((s) => s.id)).toEqual([]);
  });

  it('still refuses a point 2 km away from any tour summit or section top', () => {
    const p = farPoint();
    expect(p).not.toBeNull();
    expect(lookup({ lat: Number(p!.lat.toFixed(3)), lon: Number(p!.lon.toFixed(3)), elevation: p!.el })).toBeNull();
    expect(lookup({ lat: Number(p!.lat.toFixed(2)), lon: Number(p!.lon.toFixed(2)), elevation: null })).toBeNull();
  });
});

describe('GET /api/weather for a section', () => {
  // The route drops model days before today (Europe/Zurich), so the fixture must be dated today.
  const today = zurichDate(new Date());
  const openMeteo = {
    elevation: 2500,
    daily: { time: [today], temperature_2m_max: [-2], temperature_2m_min: [-8] },
    hourly: { time: [`${today}T00:00`], temperature_2m: [-6], freezing_level_height: [1600] },
  };
  afterEach(() => vi.restoreAllMocks());
  const get = async (qs: string) => {
    const { GET } = await import('@/app/api/weather/route');
    const url = new URL(`https://skimanly.com/api/weather?${qs}`);
    const req = Object.assign(new Request(url, { headers: { 'x-forwarded-for': '198.51.100.70' } }), { nextUrl: url });
    return GET(req as never);
  };

  it('answers for a section top and refuses a point far from everything', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify(openMeteo), { status: 200 }));
    const s = lone!;
    const ok = await get(`lat=${s.lat}&lon=${s.lon}&elevation=${s.el}`);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject(snapWeatherQuery({ lat: s.lat, lon: s.lon, elevation: s.el }));
    const p = farPoint()!;
    const before = spy.mock.calls.length;
    expect((await get(`lat=${p.lat.toFixed(4)}&lon=${p.lon.toFixed(4)}&elevation=${p.el}`)).status).toBe(400);
    expect(spy.mock.calls.length).toBe(before);
  });
});
