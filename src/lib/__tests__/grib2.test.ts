import { describe, expect, it } from 'vitest';
import { Grib2Error, Grib2UnsupportedError, parseGrib2 } from '@/lib/grib2';

// Synthetic GRIB2 messages built byte by byte (sections 0, 1, [2], 3, 4, 5, 6, 7, 8), laid out like the MeteoSwiss
// ICON / KENDA files: grid template 3.101 with a uuidOfHGrid, simple packing 5.0, no bitmap.

const UUID = 'bbbd5a09855499243c7a4aa4c8762920';

const u16 = (v: number) => [(v >> 8) & 0xff, v & 0xff];
const u24 = (v: number) => [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
const u32 = (v: number) => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
/** GRIB sign and magnitude. */
const s16 = (v: number) => u16(v < 0 ? 0x8000 | -v : v);
const f32 = (v: number) => {
  const dv = new DataView(new ArrayBuffer(4));
  dv.setFloat32(0, v, false);
  return [dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)];
};
const hex = (s: string) => Array.from({ length: s.length / 2 }, (_, i) => parseInt(s.slice(2 * i, 2 * i + 2), 16));
const section = (num: number, body: number[]) => [...u32(body.length + 5), num, ...body];

/** Pack unsigned integers of `bits` bits each, MSB first, zero-padded to whole bytes. */
function packBits(xs: number[], bits: number): number[] {
  const out: number[] = [];
  let acc = BigInt(0);
  let accBits = 0;
  for (const x of xs) {
    acc = (acc << BigInt(bits)) | BigInt(x);
    accBits += bits;
    while (accBits >= 8) {
      out.push(Number((acc >> BigInt(accBits - 8)) & BigInt(255)));
      accBits -= 8;
    }
  }
  if (accBits > 0) out.push(Number((acc << BigInt(8 - accBits)) & BigInt(255)));
  return out;
}

interface Opts {
  edition?: number;
  discipline?: number;
  centre?: number;
  time?: [number, number, number, number, number, number];
  local?: boolean; // add a section 2
  gridTemplate?: number;
  points?: number;
  uuid?: string;
  productTemplate?: number;
  category?: number;
  number?: number;
  dataTemplate?: number;
  nValues?: number;
  R?: number;
  E?: number;
  D?: number;
  bits?: number;
  xs?: number[];
  bitmap?: number;
  data?: number[]; // raw section 7 payload (default: xs packed)
  twoFields?: boolean;
  noEnd?: boolean;
}

function grib(o: Opts = {}): Uint8Array {
  const xs = o.xs ?? [0, 1, 2, 3];
  const bits = o.bits ?? 16;
  const points = o.points ?? xs.length;
  const [y, mo, d, h, mi, s] = o.time ?? [2026, 12, 12, 6, 0, 0];
  const s1 = section(1, [...u16(o.centre ?? 215), ...u16(0), 28, 0, 1, ...u16(y), mo, d, h, mi, s, 0, 1]);
  const s2 = o.local ? section(2, [1, 2, 3]) : [];
  const gt = o.gridTemplate ?? 101;
  const s3 =
    gt === 101
      ? section(3, [0, ...u32(points), 0, 0, ...u16(gt), 6, ...u24(1), 1, ...hex(o.uuid ?? UUID)])
      : section(3, [0, ...u32(points), 0, 0, ...u16(gt), ...new Array(58).fill(0)]);
  const s4 = section(4, [...u16(0), ...u16(o.productTemplate ?? 0), o.category ?? 1, o.number ?? 11, ...new Array(23).fill(0)]);
  const s5 = section(5, [
    ...u32(o.nValues ?? points),
    ...u16(o.dataTemplate ?? 0),
    ...f32(o.R ?? 0),
    ...s16(o.E ?? 0),
    ...s16(o.D ?? 0),
    bits,
    0,
  ]);
  const s6 = section(6, [o.bitmap ?? 255]);
  const s7 = section(7, o.data ?? (bits ? packBits(xs, bits) : []));
  const field = [...s4, ...s5, ...s6, ...s7];
  const body = [...s1, ...s2, ...s3, ...field, ...(o.twoFields ? field : []), ...(o.noEnd ? [0, 0, 0, 0] : [0x37, 0x37, 0x37, 0x37])];
  const total = 16 + body.length;
  const s0 = [0x47, 0x52, 0x49, 0x42, 0, 0, o.discipline ?? 0, o.edition ?? 2, ...u32(0), ...u32(total)];
  return new Uint8Array([...s0, ...body]);
}

describe('parseGrib2', () => {
  it('reads the identification, the 3.101 grid uuid and the parameter', () => {
    const f = parseGrib2(grib({ time: [2026, 12, 12, 11, 0, 0], category: 1, number: 56, productTemplate: 11 }));
    expect(f.discipline).toBe(0);
    expect(f.centre).toBe(215);
    expect(f.refTime).toBe('2026-12-12T11:00:00.000Z');
    expect(f.gridTemplate).toBe(101);
    expect(f.uuid).toBe(UUID);
    expect(f.numberOfGridUsed).toBe(1);
    expect(f.numberOfGridInReference).toBe(1);
    expect(f.points).toBe(4);
    expect(f.productTemplate).toBe(11);
    expect([f.category, f.number]).toEqual([1, 56]);
    expect(f.dataTemplate).toBe(0);
    expect(f.values).toBeInstanceOf(Float32Array);
    expect(f.values.length).toBe(4);
  });

  it('decodes 16-bit simple packing with R, a negative E and D', () => {
    // value = (R + X·2^E)·10^−D = (1.5 + X/4) / 10
    const f = parseGrib2(grib({ R: 1.5, E: -2, D: 1, bits: 16, xs: [0, 1, 4, 65535] }));
    expect([f.R, f.E, f.D, f.bitsPerValue]).toEqual([1.5, -2, 1, 16]);
    expect(f.values[0]).toBeCloseTo(0.15, 6);
    expect(f.values[1]).toBeCloseTo(0.175, 6);
    expect(f.values[2]).toBeCloseTo(0.25, 6);
    expect(f.values[3]).toBeCloseTo((1.5 + 65535 / 4) / 10, 2);
  });

  it('decodes an odd width (12 bits) across byte boundaries, with a negative D', () => {
    const xs = [0, 1, 2048, 4095, 7];
    const f = parseGrib2(grib({ bits: 12, xs, R: -2, E: 1, D: -1 })); // (−2 + 2X)·10
    expect(Array.from(f.values)).toEqual(xs.map((x) => (-2 + 2 * x) * 10));
  });

  it('decodes every width from 1 to 32 bits', () => {
    for (let bits = 1; bits <= 32; bits++) {
      const max = 2 ** bits - 1;
      const xs = [0, max, 1, Math.floor(max / 3), Math.floor(max / 2), max - 1, 5 % (max + 1)];
      const f = parseGrib2(grib({ bits, xs }));
      expect(Array.from(f.values), `bits ${bits}`).toEqual(xs.map((x) => Math.fround(x)));
    }
  });

  it('decodes 0 bits as a constant field R·10^−D', () => {
    const f = parseGrib2(grib({ bits: 0, R: 25, D: 1, xs: [0, 0, 0] }));
    expect(Array.from(f.values)).toEqual([2.5, 2.5, 2.5]);
  });

  it('skips a local-use section and reads a message at an offset', () => {
    const msg = grib({ local: true, xs: [10, 20], bits: 8 });
    const buf = new Uint8Array(7 + msg.length);
    buf.set(msg, 7);
    const f = parseGrib2(buf, 7);
    expect(Array.from(f.values)).toEqual([10, 20]);
    expect(f.length).toBe(msg.length);
  });

  describe('errors', () => {
    const fails = (bytes: Uint8Array, re: RegExp) => {
      expect(() => parseGrib2(bytes)).toThrow(Grib2Error);
      expect(() => parseGrib2(bytes)).toThrow(re);
    };

    it('rejects an unsupported grid definition template', () => fails(grib({ gridTemplate: 0 }), /template 3\.0 is not supported/));
    it('rejects an unsupported data representation template (e.g. 5.42 CCSDS)', () =>
      fails(grib({ dataTemplate: 42 }), /template 5\.42 is not supported/));
    it('rejects complex packing (5.3)', () => fails(grib({ dataTemplate: 3 }), /template 5\.3 is not supported/));
    it('rejects a bitmap', () => fails(grib({ bitmap: 0 }), /bitmap indicator 0 is not supported/));
    it('rejects more than 32 bits per value', () => fails(grib({ bits: 33, data: new Array(20).fill(0) }), /33 bits/));
    it('rejects GRIB edition 1', () => fails(grib({ edition: 1 }), /edition 1/));
    it('rejects a missing "GRIB" indicator', () => {
      const b = grib();
      b[0] = 0x58;
      fails(b, /GRIB/);
    });
    it('rejects a missing end section', () => fails(grib({ noEnd: true }), /7777/));
    it('rejects a truncated message', () => fails(grib().slice(0, 60), /does not fit/));
    it('rejects a value count that differs from the grid points', () => fails(grib({ nValues: 3 }), /3 values for 4 grid points/));
    it('rejects packed data shorter than the values need', () => fails(grib({ data: [0, 1, 2] }), /section 7 has 3 bytes/));
    it('rejects a second field in the same message', () => fails(grib({ twoFields: true }), /more than one field/));
    it('rejects an empty buffer', () => fails(new Uint8Array(0), /too short/));

    it('tells an unsupported format (systematic: older files are the same) from a broken download', () => {
      const kind = (bytes: Uint8Array) => {
        try {
          parseGrib2(bytes);
        } catch (e) {
          return e instanceof Grib2UnsupportedError ? 'unsupported' : e instanceof Grib2Error ? 'broken' : 'other';
        }
        return 'ok';
      };
      for (const b of [
        grib({ dataTemplate: 42 }),
        grib({ gridTemplate: 0 }),
        grib({ bitmap: 0 }),
        grib({ edition: 1 }),
        grib({ twoFields: true }),
        grib({ bits: 33, data: new Array(20).fill(0) }),
      ]) {
        expect(kind(b)).toBe('unsupported');
      }
      for (const b of [grib().slice(0, 60), grib({ noEnd: true }), grib({ data: [0, 1, 2] }), new Uint8Array(0)]) {
        expect(kind(b)).toBe('broken');
      }
    });
  });
});
