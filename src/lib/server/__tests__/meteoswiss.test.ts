import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Grib2UnsupportedError } from '@/lib/grib2';
import {
  FieldMismatchError,
  GridMismatchError,
  ICON_CH2_COLLECTION,
  KENDA_CH1_COLLECTION,
  STAC_SEARCH_URL,
  buildModelDepthLayer,
  buildForecastLayer,
  ceilHour,
  clearModelFieldCache,
  encodeDepth,
  encodeNewSnow,
  fetchGrib,
  gribHref,
  isSystematic,
  isoHorizon,
  parseHorizon,
  type StacItem,
} from '@/lib/server/meteoswiss';
import { MAX_VALUE, NO_CELL, NO_DATA, NO_VALUE, type SnowGrid } from '@/lib/server/snowgrid';

// The STAC search and the GRIB downloads are mocked; the GRIB files are synthetic GRIB2 messages (3.101, 5.0, 16 bit)
// on two tiny "model grids" (ch1: 6 cells, ch2: 5 cells) and a 3×2 snow grid.

const UUID1 = '17643da2574959b644d254a3cd6e2bc0';
const UUID2 = 'bbbd5a09855499243c7a4aa4c8762920';

// ─────────────────────────── a synthetic GRIB2 field ───────────────────────────

const u16 = (v: number) => [(v >> 8) & 0xff, v & 0xff];
const u32 = (v: number) => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
const hex = (s: string) => Array.from({ length: s.length / 2 }, (_, i) => parseInt(s.slice(2 * i, 2 * i + 2), 16));
const section = (num: number, body: number[]) => [...u32(body.length + 5), num, ...body];

/** One field, values to 0.01 (D = 2, 16 bits): number 11 = H_SNOW, 56 = SNOW_GSP, 75 = GRAU_GSP. */
function gribField(opts: {
  uuid: string;
  time: string;
  number: number;
  values: number[];
  dataTemplate?: number;
}): Uint8Array<ArrayBuffer> {
  const t = new Date(opts.time);
  const xs = opts.values.map((v) => Math.round(v * 100));
  const s1 = section(1, [...u16(215), ...u16(0), 28, 0, 1, ...u16(t.getUTCFullYear()), t.getUTCMonth() + 1, t.getUTCDate(), t.getUTCHours(), 0, 0, 0, 1]);
  const s3 = section(3, [0, ...u32(xs.length), 0, 0, ...u16(101), 6, 0, 0, 1, 1, ...hex(opts.uuid)]);
  const s4 = section(4, [...u16(0), ...u16(11), 1, opts.number, ...new Array(30).fill(0)]);
  const s5 = section(5, [...u32(xs.length), ...u16(opts.dataTemplate ?? 0), 0, 0, 0, 0, ...u16(0), ...u16(2), 16, 0]);
  const s6 = section(6, [255]);
  const s7 = section(7, xs.flatMap((x) => u16(x)));
  const body = [...s1, ...s3, ...s4, ...s5, ...s6, ...s7, 0x37, 0x37, 0x37, 0x37];
  return new Uint8Array([0x47, 0x52, 0x49, 0x42, 0, 0, 0, 2, ...u32(0), ...u32(16 + body.length), ...body]);
}

// ─────────────────────────── a 3×2 snow grid ───────────────────────────

//   pixel:      0     1     2         3     4     5
//   region:     0     0     outside   1     1     0
//   ch1 cell:   0     1     —         2     5     NO_CELL
//   ch2 cell:   4     3     —         2     0     1
function testGrid(models?: Partial<SnowGrid['meta']['models']>): SnowGrid {
  return {
    meta: {
      version: 1,
      crs: 'EPSG:3857',
      px: 1450,
      x0: 0,
      y0: 0,
      w: 3,
      h: 2,
      bbox: [5.9, 45.78, 10.55, 47.86],
      regions: ['CH-5123', 'CH-4222'],
      models: { 'icon-ch1': { uuid: UUID1, cells: 6 }, 'icon-ch2': { uuid: UUID2, cells: 5 }, ...models },
      built: '2026-12-12',
    },
    region: new Uint8Array([0, 0, NO_DATA, 1, 1, 0]),
    elev: new Uint16Array([1500, 2500, 0xffff, 2000, 3000, 1800]),
    lookup: {
      'icon-ch1': new Uint32Array([0, 1, NO_CELL, 2, 5, NO_CELL]),
      'icon-ch2': new Uint32Array([4, 3, NO_CELL, 2, 0, 1]),
    },
  };
}

const decode = (b64: string) => Array.from(Buffer.from(b64, 'base64'));

// ─────────────────────────── a fake STAC catalogue + bucket ───────────────────────────

interface FakeFile {
  collection: string;
  variable: string;
  run: string; // ISO
  step: number;
  bytes: Uint8Array<ArrayBuffer> | null; // null → the download fails (HTTP 404)
}

function upstream(files: FakeFile[]) {
  const searches: Record<string, unknown>[] = [];
  const downloads: string[] = [];
  const inits: (RequestInit | undefined)[] = [];
  const url = (f: FakeFile) =>
    `https://rgw.cscs.ch/cscs.meteoswiss.ogd.nwp/${f.collection === KENDA_CH1_COLLECTION ? 'kenda-ch1' : 'icon-ch2-eps'}-${f.run.replace(/\D/g, '').slice(0, 12)}-${f.step}-${f.variable.toLowerCase()}-ctrl.grib2?Signature=x`;
  const item = (f: FakeFile): StacItem => {
    const name = url(f).split('?')[0].split('/').pop() as string;
    return {
      id: name.replace('.grib2', ''),
      properties: {
        datetime: new Date(Date.parse(f.run) + f.step * 3600_000).toISOString(),
        'forecast:reference_datetime': f.run,
        'forecast:horizon': isoHorizon(f.step),
        'forecast:variable': f.variable,
        'forecast:perturbed': false,
      },
      assets: { [name]: { href: url(f), type: 'application/grib' } },
    };
  };
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const u = String(input);
    inits.push(init);
    if (u === STAC_SEARCH_URL) {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      searches.push(body);
      const hz = body['forecast:horizon'] == null ? null : parseHorizon(body['forecast:horizon']);
      const ref = body['forecast:reference_datetime'] == null ? null : Date.parse(String(body['forecast:reference_datetime']));
      const hits = files
        .filter((f) => (body.collections as string[]).includes(f.collection))
        .filter((f) => f.variable === body['forecast:variable'])
        .filter((f) => hz == null || f.step === hz)
        .filter((f) => ref == null || Date.parse(f.run) === ref)
        .sort((a, b) => Date.parse(b.run) + b.step * 3600_000 - (Date.parse(a.run) + a.step * 3600_000))
        .slice(0, Number(body.limit ?? 10))
        .map(item);
      return new Response(JSON.stringify({ type: 'FeatureCollection', features: hits }));
    }
    const f = files.find((x) => url(x) === u);
    if (!f) return new Response('no', { status: 404 });
    downloads.push(u.split('?')[0].split('/').pop() as string);
    if (!f.bytes) return new Response('gone', { status: 404 });
    return new Response(f.bytes);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { searches, downloads, inits };
}

const kenda = (
  run: string,
  values: number[] | null,
  uuid = UUID1,
  o: { number?: number; dataTemplate?: number } = {},
): FakeFile => ({
  collection: KENDA_CH1_COLLECTION,
  variable: 'H_SNOW',
  run,
  step: 0,
  bytes: values && gribField({ uuid, time: run, number: o.number ?? 11, values, dataTemplate: o.dataTemplate }),
});
const icon = (run: string, variable: 'SNOW_GSP' | 'GRAU_GSP', step: number, values: number[], uuid = UUID2): FakeFile => ({
  collection: ICON_CH2_COLLECTION,
  variable,
  run,
  step,
  bytes: gribField({ uuid, time: run, number: variable === 'SNOW_GSP' ? 56 : 75, values }),
});
/** Step 0 of a run (all zeros) plus SNOW_GSP / GRAU_GSP at the given steps. */
function iconRun(run: string, steps: Record<number, { snow: number[]; grau: number[] }>, opts: { skip?: string[]; uuid?: string } = {}) {
  const zero = [0, 0, 0, 0, 0];
  const out: FakeFile[] = [icon(run, 'SNOW_GSP', 0, zero, opts.uuid), icon(run, 'GRAU_GSP', 0, zero, opts.uuid)];
  for (const [s, v] of Object.entries(steps)) {
    if (!opts.skip?.includes(`SNOW_GSP@${s}`)) out.push(icon(run, 'SNOW_GSP', Number(s), v.snow, opts.uuid));
    if (!opts.skip?.includes(`GRAU_GSP@${s}`)) out.push(icon(run, 'GRAU_GSP', Number(s), v.grau, opts.uuid));
  }
  return out;
}

beforeEach(() => {
  clearModelFieldCache();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ─────────────────────────── tests ───────────────────────────

describe('helpers', () => {
  it('formats and parses STAC horizons', () => {
    expect(isoHorizon(0)).toBe('P0DT00H00M00S');
    expect(isoHorizon(27)).toBe('P1DT03H00M00S');
    expect(isoHorizon(48)).toBe('P2DT00H00M00S');
    expect(parseHorizon('P1DT08H00M00S')).toBe(32);
    expect(parseHorizon('PT24H')).toBe(24);
    expect(parseHorizon('P0DT00H30M00S')).toBeNull();
    expect(parseHorizon('P')).toBeNull();
    expect(parseHorizon('garbage')).toBeNull();
    expect(parseHorizon(undefined)).toBeNull();
  });

  it('rounds up to the next full hour', () => {
    expect(new Date(ceilHour(Date.parse('2026-12-12T14:20:00Z'))).toISOString()).toBe('2026-12-12T15:00:00.000Z');
    expect(new Date(ceilHour(Date.parse('2026-12-12T15:00:00Z'))).toISOString()).toBe('2026-12-12T15:00:00.000Z');
  });

  it('encodes depth in 2 cm steps and new snow in cm, clamped to 0…253 (254 and 255 are reserved)', () => {
    expect(MAX_VALUE).toBe(253);
    expect([0, 0.009, 0.01, 0.53, 5.06, 5.08, 9].map(encodeDepth)).toEqual([0, 0, 1, 27, 253, 253, 253]);
    expect([-3, 0.4, 0.5, 12.6, 253, 300].map(encodeNewSnow)).toEqual([0, 0, 1, 13, 253, 253]);
  });

  it('only accepts https GRIB assets on the MeteoSwiss bucket', () => {
    const it = (href: string, key = 'x.grib2'): StacItem => ({ id: 'i', properties: {}, assets: { [key]: { href } } });
    expect(gribHref(it('https://rgw.cscs.ch/b/x.grib2?sig=1'))).toBe('https://rgw.cscs.ch/b/x.grib2?sig=1');
    expect(() => gribHref(it('http://rgw.cscs.ch/b/x.grib2'))).toThrow(/no usable GRIB2 asset/);
    expect(() => gribHref(it('https://evil.example/x.grib2'))).toThrow(/no usable GRIB2 asset/);
    expect(() => gribHref(it('https://rgw.cscs.ch/b/x.json', 'x.json'))).toThrow(/no usable GRIB2 asset/);
  });
});

describe('fetchGrib', () => {
  it('downloads without the fetch cache', async () => {
    const up = upstream([kenda('2026-12-12T11:00:00Z', [1, 2, 3, 4, 5, 6])]);
    const href = 'https://rgw.cscs.ch/cscs.meteoswiss.ogd.nwp/kenda-ch1-202612121100-0-h_snow-ctrl.grib2?Signature=x';
    const bytes = await fetchGrib(href);
    expect(bytes[0]).toBe(0x47);
    expect(up.inits[0]?.cache).toBe('no-store');
    expect(up.inits[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('refuses a file over the size cap (declared or streamed)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Uint8Array(100), { headers: { 'Content-Length': '100' } })));
    await expect(fetchGrib('https://rgw.cscs.ch/a.grib2', 50)).rejects.toThrow(/over the 50-byte cap/);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new Blob([new Uint8Array(100)]).stream())));
    await expect(fetchGrib('https://rgw.cscs.ch/a.grib2', 50)).rejects.toThrow(/over the 50-byte cap/);
  });

  it('reports HTTP errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('x', { status: 403 })));
    await expect(fetchGrib('https://rgw.cscs.ch/a.grib2')).rejects.toThrow(/a\.grib2 returned HTTP 403/);
  });
});

describe('buildModelDepthLayer (KENDA-CH1)', () => {
  // H_SNOW (m) per ch1 cell 0…5
  const DEPTH = [0.5, 1.24, 9, 0, 0.3, 2.0];

  it('uses the newest analysis hour and encodes cm/2 per pixel through the ch1 lookup', async () => {
    const up = upstream([kenda('2026-12-12T09:00:00Z', [9, 9, 9, 9, 9, 9]), kenda('2026-12-12T11:00:00Z', DEPTH), kenda('2026-12-12T10:00:00Z', [8, 8, 8, 8, 8, 8])]);
    const g = await buildModelDepthLayer({ grid: testGrid(), now: new Date('2026-12-12T13:10:00Z') });
    expect(g.layer).toBe('depth');
    expect([g.w, g.h, g.unitCm, g.source]).toEqual([3, 2, 2, 'meteoswiss-kenda-ch1']);
    expect(g.bbox).toEqual([5.9, 45.78, 10.55, 47.86]);
    expect(g.from).toBe('2026-12-12T11:00:00.000Z');
    expect(g.to).toBe(g.from);
    expect(g.run).toBe(g.from);
    expect(Number.isNaN(Date.parse(g.fetchedAt))).toBe(false);
    // pixels: cell 0 (50 cm → 25), cell 1 (124 → 62), outside, cell 2 (900 → 253 cap), cell 5 (200 → 100), and a
    // pixel inside Switzerland without a cell: NO_VALUE (grey), never "under 1 cm"
    expect(decode(g.values)).toEqual([25, 62, NO_DATA, 253, 100, NO_VALUE]);
    expect(g.noValue).toBe(NO_VALUE);
    expect(up.downloads).toEqual(['kenda-ch1-202612121100-0-h_snow-ctrl.grib2']);
    expect(up.searches[0]).toMatchObject({ collections: [KENDA_CH1_COLLECTION], 'forecast:variable': 'H_SNOW', 'forecast:perturbed': false });
  });

  it('falls back to the previous hour when the newest file fails', async () => {
    const up = upstream([kenda('2026-12-12T11:00:00Z', null), kenda('2026-12-12T10:00:00Z', DEPTH)]);
    const g = await buildModelDepthLayer({ grid: testGrid(), now: new Date('2026-12-12T13:10:00Z') });
    expect(g.from).toBe('2026-12-12T10:00:00.000Z');
    expect(decode(g.values)).toEqual([25, 62, NO_DATA, 253, 100, NO_VALUE]);
    expect(up.downloads).toEqual(['kenda-ch1-202612121100-0-h_snow-ctrl.grib2', 'kenda-ch1-202612121000-0-h_snow-ctrl.grib2']);
  });

  it('throws on a grid uuid mismatch, without trying older hours', async () => {
    const up = upstream([kenda('2026-12-12T11:00:00Z', DEPTH, UUID2), kenda('2026-12-12T10:00:00Z', DEPTH)]);
    await expect(buildModelDepthLayer({ grid: testGrid(), now: new Date('2026-12-12T13:10:00Z') })).rejects.toThrow(GridMismatchError);
    expect(up.downloads).toHaveLength(1);
  });

  it('throws when the number of points differs from the lookup', async () => {
    upstream([kenda('2026-12-12T11:00:00Z', [...DEPTH, 1])]);
    await expect(buildModelDepthLayer({ grid: testGrid(), now: new Date('2026-12-12T13:10:00Z') })).rejects.toThrow(/rebuild src\/data\/snowgrid/);
  });

  it('a GRIB form we do not decode (e.g. CCSDS 5.42) or another parameter fails at once, without older hours', async () => {
    const hours = ['2026-12-12T11:00:00Z', '2026-12-12T10:00:00Z', '2026-12-12T09:00:00Z'];
    let up = upstream(hours.map((h) => kenda(h, DEPTH, UUID1, { dataTemplate: 42 })));
    await expect(buildModelDepthLayer({ grid: testGrid(), now: new Date('2026-12-12T13:10:00Z') })).rejects.toThrow(
      Grib2UnsupportedError,
    );
    expect(up.downloads).toHaveLength(1);
    clearModelFieldCache();
    up = upstream(hours.map((h) => kenda(h, DEPTH, UUID1, { number: 12 })));
    await expect(buildModelDepthLayer({ grid: testGrid(), now: new Date('2026-12-12T13:10:00Z') })).rejects.toThrow(
      FieldMismatchError,
    );
    expect(up.downloads).toHaveLength(1);
    expect(isSystematic(new GridMismatchError('x'))).toBe(true);
    expect(isSystematic(new Error('HTTP 404'))).toBe(false);
  });

  it('downloads an analysis hour once: rebuilds of the same hour reuse it (MeteoSwiss: no repeated downloading)', async () => {
    const up = upstream([kenda('2026-12-12T11:00:00Z', DEPTH)]);
    const now = new Date('2026-12-12T13:10:00Z');
    const a = await buildModelDepthLayer({ grid: testGrid(), now });
    const b = await buildModelDepthLayer({ grid: testGrid(), now });
    expect(b.values).toBe(a.values);
    expect(up.downloads).toHaveLength(1);
    expect(up.searches).toHaveLength(2); // only the cheap search repeats
  });

  it('throws when no analysis is available or every hour fails', async () => {
    upstream([]);
    await expect(buildModelDepthLayer({ grid: testGrid() })).rejects.toThrow(/No KENDA-CH1/);
    upstream([kenda('2026-12-12T11:00:00Z', null), kenda('2026-12-12T10:00:00Z', null)]);
    await expect(buildModelDepthLayer({ grid: testGrid(), now: new Date('2026-12-12T13:10:00Z') })).rejects.toThrow(/HTTP 404/);
  });
});

describe('buildForecastLayer (ICON-CH2)', () => {
  const NOW = new Date('2026-12-12T14:20:00Z'); // t0 = 15:00Z
  // accumulated mm per ch2 cell 0…4
  const S0 = { snow: [1, 1, 0, 0, 2], grau: [0, 0, 0, 0, 0] };
  const S1 = { snow: [11, 5.4, 0, 0.3, 302], grau: [1.5, 0, 0, 0, 0] };

  it('uses the newest run with SNOW_GSP and GRAU_GSP at both steps, window from the next full hour', async () => {
    const up = upstream([
      ...iconRun('2026-12-12T12:00:00Z', { 3: S0, 27: S1 }),
      ...iconRun('2026-12-12T06:00:00Z', { 9: S0, 33: S0 }),
    ]);
    const g = await buildForecastLayer('next24', { grid: testGrid(), now: NOW });
    expect(g.layer).toBe('next24');
    expect([g.w, g.h, g.unitCm, g.source]).toEqual([3, 2, 1, 'meteoswiss-icon-ch2']);
    expect(g.run).toBe('2026-12-12T12:00:00.000Z');
    expect(g.from).toBe('2026-12-12T15:00:00.000Z');
    expect(g.to).toBe('2026-12-13T15:00:00.000Z');
    // per cell: (snow1 + grau1) − (snow0 + grau0) = [11.5, 4.4, 0, 0.3, 300]
    // pixels → cells 4, 3, —, 2, 0, 1 → 253 (cap), 0, NO_DATA, 0, 12 (11.5 rounds up), 4
    expect(decode(g.values)).toEqual([253, 0, NO_DATA, 0, 12, 4]);
    expect(g.noValue).toBe(NO_VALUE);
    const asked = up.searches.filter((s) => s['forecast:reference_datetime']).map((s) => `${s['forecast:variable']}@${s['forecast:horizon']}`);
    expect(asked.sort()).toEqual(['GRAU_GSP@P0DT03H00M00S', 'GRAU_GSP@P1DT03H00M00S', 'SNOW_GSP@P0DT03H00M00S', 'SNOW_GSP@P1DT03H00M00S']);
    expect(up.downloads.every((d) => d.includes('202612121200'))).toBe(true);
    expect(up.downloads).toHaveLength(4);
  });

  it('skips an incomplete newest run and uses the previous one (its own steps to the same window)', async () => {
    const up = upstream([
      ...iconRun('2026-12-12T12:00:00Z', { 3: S0, 51: S1 }, { skip: ['GRAU_GSP@51'] }),
      ...iconRun('2026-12-12T06:00:00Z', { 9: S0, 57: S1 }),
    ]);
    const g = await buildForecastLayer('next48', { grid: testGrid(), now: NOW });
    expect(g.run).toBe('2026-12-12T06:00:00.000Z');
    expect(g.from).toBe('2026-12-12T15:00:00.000Z');
    expect(g.to).toBe('2026-12-14T15:00:00.000Z');
    expect(decode(g.values)).toEqual([253, 0, NO_DATA, 0, 12, 4]);
    // Nothing of the incomplete run was downloaded.
    expect(up.downloads.some((d) => d.includes('202612121200'))).toBe(false);
    expect(up.downloads.sort()).toEqual([
      'icon-ch2-eps-202612120600-57-grau_gsp-ctrl.grib2',
      'icon-ch2-eps-202612120600-57-snow_gsp-ctrl.grib2',
      'icon-ch2-eps-202612120600-9-grau_gsp-ctrl.grib2',
      'icon-ch2-eps-202612120600-9-snow_gsp-ctrl.grib2',
    ]);
  });

  it('shares the t0 fields between next24 and next48', async () => {
    const up = upstream(iconRun('2026-12-12T12:00:00Z', { 3: S0, 27: S1, 51: S1 }));
    await buildForecastLayer('next24', { grid: testGrid(), now: NOW });
    await buildForecastLayer('next48', { grid: testGrid(), now: NOW });
    expect(up.downloads).toHaveLength(6);
  });

  it('throws on a grid uuid mismatch', async () => {
    upstream(iconRun('2026-12-12T12:00:00Z', { 3: S0, 27: S1 }, { uuid: UUID1 }));
    await expect(buildForecastLayer('next24', { grid: testGrid(), now: NOW })).rejects.toThrow(GridMismatchError);
  });

  it('an unsupported GRIB form fails at once, without trying older runs', async () => {
    const files = [...iconRun('2026-12-12T12:00:00Z', { 3: S0, 27: S1 }), ...iconRun('2026-12-12T06:00:00Z', { 9: S0, 33: S1 })];
    for (const f of files) {
      f.bytes = gribField({ uuid: UUID2, time: f.run, number: f.variable === 'SNOW_GSP' ? 56 : 75, values: [0, 0, 0, 0, 0], dataTemplate: 42 });
    }
    const up = upstream(files);
    await expect(buildForecastLayer('next24', { grid: testGrid(), now: NOW })).rejects.toThrow(Grib2UnsupportedError);
    expect(up.downloads.every((d) => d.includes('202612121200'))).toBe(true);
  });

  it('throws when the lookup was built for another grid', async () => {
    upstream(iconRun('2026-12-12T12:00:00Z', { 3: S0, 27: S1 }));
    const grid = testGrid({ 'icon-ch2': { uuid: UUID2, cells: 6 } });
    await expect(buildForecastLayer('next24', { grid, now: NOW })).rejects.toThrow(/built for bbbd5a09855499243c7a4aa4c8762920 with 6/);
  });

  it('throws when no run has every step', async () => {
    upstream(iconRun('2026-12-12T12:00:00Z', { 3: S0 }));
    await expect(buildForecastLayer('next24', { grid: testGrid(), now: NOW })).rejects.toThrow(/incomplete/);
    upstream([]);
    await expect(buildForecastLayer('next24', { grid: testGrid(), now: NOW })).rejects.toThrow(/No ICON-CH2/);
  });
});
