/**
 * Minimal GRIB2 reader for one message (pure, isomorphic: no Node APIs).
 *
 * Only what the MeteoSwiss open-data fields we use need (ICON-CH1/CH2-EPS and KENDA-CH1, one field per file):
 *   grid definition template 3.101 (general unstructured grid, identified by uuidOfHGrid),
 *   data representation template 5.0 (simple packing, any bit width 0…32),
 *   bitmap indicator 255 (no bitmap: every grid point has a value).
 * Anything else throws a Grib2UnsupportedError (a Grib2Error) naming what is unsupported, so a format change upstream
 * fails loudly instead of being decoded into wrong numbers; a malformed or truncated message throws a plain Grib2Error.
 *
 * Layout (WMO FM 92 GRIB edition 2, octets counted from 0 here):
 *   section 0  "GRIB", 2 reserved, discipline, edition (2), total length (uint64)
 *   section 1  identification: centre, reference time (year uint16, month, day, hour, minute, second) …
 *   section 2  local use (optional, skipped)
 *   section 3  grid definition: number of data points, template number; 3.101: shape of the earth, numberOfGridUsed
 *              (uint24), numberOfGridInReference, uuidOfHGrid (16 bytes)
 *   section 4  product definition: template number, parameter category, parameter number
 *   section 5  data representation: number of values, template number; 5.0: R (IEEE float32), E and D (int16,
 *              sign and magnitude), bits per value
 *   section 6  bitmap indicator
 *   section 7  packed data
 *   section 8  "7777"
 * Value = (R + X·2^E) · 10^−D, X = the unsigned bits-per-value integer of each point, packed MSB first.
 */

export class Grib2Error extends Error {
  constructor(message: string) {
    super(`GRIB2: ${message}`);
    this.name = 'Grib2Error';
  }
}

/**
 * A well-formed message in a form this reader does not decode (another edition, grid or packing template, a bitmap,
 * several fields). Systematic: every other file of the same product is encoded the same way, so callers should not
 * fall back to older files (unlike a truncated or garbled download, a plain Grib2Error).
 */
export class Grib2UnsupportedError extends Grib2Error {
  constructor(message: string) {
    super(message);
    this.name = 'Grib2UnsupportedError';
  }
}

export interface Grib2Field {
  discipline: number; // code table 0.0 (0 = meteorological products)
  centre: number; // originating centre (215 = Zürich, MeteoSwiss)
  /** Section 1 reference time (model run or analysis time), ISO UTC. */
  refTime: string;
  gridTemplate: number; // 101
  /** uuidOfHGrid, 32 lower-case hex characters. */
  uuid: string;
  numberOfGridUsed: number;
  numberOfGridInReference: number;
  /** Number of grid points (section 3) = number of values. */
  points: number;
  productTemplate: number; // code table 4.0
  category: number; // parameter category (code table 4.1)
  number: number; // parameter number (code table 4.2)
  dataTemplate: number; // 0
  bitsPerValue: number;
  /** Simple-packing constants: reference value R, binary scale E, decimal scale D. */
  R: number;
  E: number;
  D: number;
  values: Float32Array;
  /** Bytes the message occupies from the start offset (section 0 total length). */
  length: number;
}

const u16 = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u24 = (b: Uint8Array, o: number) => (b[o] << 16) | (b[o + 1] << 8) | b[o + 2];
const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) >>> 0) + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
/** GRIB "signed" integers are sign and magnitude, not two's complement. */
const s16 = (b: Uint8Array, o: number) => {
  const v = u16(b, o);
  return v & 0x8000 ? -(v & 0x7fff) : v;
};
const f32 = (b: Uint8Array, o: number) => new DataView(b.buffer, b.byteOffset + o, 4).getFloat32(0, false);

function readSection(b: Uint8Array, p: number, end: number): { len: number; num: number } {
  if (p + 5 > end) throw new Grib2Error(`truncated section header at byte ${p}`);
  const len = u32(b, p);
  const num = b[p + 4];
  if (len < 5 || p + len > end) throw new Grib2Error(`section ${num} at byte ${p} has a bad length (${len})`);
  return { len, num };
}

/**
 * Parse the GRIB2 message starting at `offset` (default 0) and decode its values. Throws Grib2Error for a malformed
 * or truncated message, for more than one field in the message, and for any unsupported template or bitmap.
 */
export function parseGrib2(bytes: Uint8Array, offset = 0): Grib2Field {
  const b = bytes;
  if (offset < 0 || offset + 16 > b.length) throw new Grib2Error('message too short');
  if (b[offset] !== 0x47 || b[offset + 1] !== 0x52 || b[offset + 2] !== 0x49 || b[offset + 3] !== 0x42) {
    throw new Grib2Error('missing "GRIB" indicator');
  }
  const discipline = b[offset + 6];
  const edition = b[offset + 7];
  if (edition !== 2) throw new Grib2UnsupportedError(`edition ${edition} is not supported (only 2)`);
  const total = u32(b, offset + 8) * 2 ** 32 + u32(b, offset + 12);
  if (total < 16 + 4 || offset + total > b.length) {
    throw new Grib2Error(`message length ${total} does not fit the ${b.length - offset} bytes available`);
  }
  const end = offset + total;
  if (b[end - 4] !== 0x37 || b[end - 3] !== 0x37 || b[end - 2] !== 0x37 || b[end - 1] !== 0x37) {
    throw new Grib2Error('missing "7777" end section');
  }

  let centre = -1;
  let refTime = '';
  let grid: { template: number; points: number; uuid: string; used: number; inRef: number } | null = null;
  let product: { template: number; category: number; number: number } | null = null;
  let repr: { template: number; n: number; R: number; E: number; D: number; bits: number } | null = null;
  let bitmapSeen = false;
  let data: { start: number; len: number } | null = null;

  let p = offset + 16;
  while (p < end - 4) {
    const { len, num } = readSection(b, p, end - 4);
    switch (num) {
      case 1: {
        if (len < 21) throw new Grib2Error('section 1 too short');
        centre = u16(b, p + 5);
        const [y, mo, d, h, mi, s] = [u16(b, p + 12), b[p + 14], b[p + 15], b[p + 16], b[p + 17], b[p + 18]];
        const t = Date.UTC(y, mo - 1, d, h, mi, s);
        if (!Number.isFinite(t) || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) {
          throw new Grib2Error(`bad reference time ${y}-${mo}-${d} ${h}:${mi}:${s}`);
        }
        refTime = new Date(t).toISOString();
        break;
      }
      case 2:
        break; // local use: not needed
      case 3: {
        if (grid) throw new Grib2UnsupportedError('more than one field in the message is not supported');
        if (len < 14) throw new Grib2Error('section 3 too short');
        const source = b[p + 5];
        const points = u32(b, p + 6);
        const optList = b[p + 10];
        const template = u16(b, p + 12);
        if (source !== 0) throw new Grib2UnsupportedError(`grid definition source ${source} is not supported (only 0)`);
        if (optList !== 0) throw new Grib2UnsupportedError('grids with an optional list of points are not supported');
        if (template !== 101) throw new Grib2UnsupportedError(`grid definition template 3.${template} is not supported (only 3.101)`);
        if (len < 35) throw new Grib2Error('section 3 (template 3.101) too short');
        let uuid = '';
        for (let i = 19; i < 35; i++) uuid += b[p + i].toString(16).padStart(2, '0');
        grid = { template, points, uuid, used: u24(b, p + 15), inRef: b[p + 18] };
        break;
      }
      case 4: {
        if (product) throw new Grib2UnsupportedError('more than one field in the message is not supported');
        if (len < 11) throw new Grib2Error('section 4 too short');
        product = { template: u16(b, p + 7), category: b[p + 9], number: b[p + 10] };
        break;
      }
      case 5: {
        if (repr) throw new Grib2UnsupportedError('more than one field in the message is not supported');
        if (len < 11) throw new Grib2Error('section 5 too short');
        const template = u16(b, p + 9);
        if (template !== 0) {
          throw new Grib2UnsupportedError(`data representation template 5.${template} is not supported (only 5.0 simple packing)`);
        }
        if (len < 21) throw new Grib2Error('section 5 (template 5.0) too short');
        const bits = b[p + 19];
        if (bits > 32) throw new Grib2UnsupportedError(`${bits} bits per value is not supported (0…32)`);
        repr = { template, n: u32(b, p + 5), R: f32(b, p + 11), E: s16(b, p + 15), D: s16(b, p + 17), bits };
        break;
      }
      case 6: {
        if (bitmapSeen) throw new Grib2UnsupportedError('more than one field in the message is not supported');
        if (len < 6) throw new Grib2Error('section 6 too short');
        const indicator = b[p + 5];
        if (indicator !== 255) throw new Grib2UnsupportedError(`bitmap indicator ${indicator} is not supported (only 255, no bitmap)`);
        bitmapSeen = true;
        break;
      }
      case 7: {
        if (data) throw new Grib2UnsupportedError('more than one field in the message is not supported');
        data = { start: p + 5, len: len - 5 };
        break;
      }
      default:
        throw new Grib2Error(`unexpected section ${num} at byte ${p}`);
    }
    p += len;
  }
  if (p !== end - 4) throw new Grib2Error('sections overrun the "7777" end section');

  if (centre < 0 || !refTime) throw new Grib2Error('section 1 missing');
  if (!grid) throw new Grib2Error('section 3 missing');
  if (!product) throw new Grib2Error('section 4 missing');
  if (!repr) throw new Grib2Error('section 5 missing');
  if (!bitmapSeen) throw new Grib2Error('section 6 missing');
  if (!data) throw new Grib2Error('section 7 missing');
  if (repr.n !== grid.points) {
    throw new Grib2Error(`section 5 has ${repr.n} values for ${grid.points} grid points (no bitmap)`);
  }
  if (!Number.isFinite(repr.R)) throw new Grib2Error('reference value is not a finite number');

  const values = unpackSimple(b, data.start, data.len, repr.n, repr.bits, repr.R, repr.E, repr.D);
  return {
    discipline,
    centre,
    refTime,
    gridTemplate: grid.template,
    uuid: grid.uuid,
    numberOfGridUsed: grid.used,
    numberOfGridInReference: grid.inRef,
    points: grid.points,
    productTemplate: product.template,
    category: product.category,
    number: product.number,
    dataTemplate: repr.template,
    bitsPerValue: repr.bits,
    R: repr.R,
    E: repr.E,
    D: repr.D,
    values,
    length: total,
  };
}

/** Template 5.0: Y = (R + X·2^E)·10^−D for n values of `bits` bits each, packed MSB first from `start`. */
function unpackSimple(
  b: Uint8Array,
  start: number,
  len: number,
  n: number,
  bits: number,
  R: number,
  E: number,
  D: number,
): Float32Array {
  const out = new Float32Array(n);
  const dec = 10 ** -D;
  const ref = R * dec;
  if (bits === 0) {
    out.fill(ref); // a constant field: every value is R
    return out;
  }
  const need = Math.ceil((n * bits) / 8);
  if (len < need) throw new Grib2Error(`section 7 has ${len} bytes, ${need} needed for ${n} values of ${bits} bits`);
  const scale = 2 ** E * dec;
  if (bits === 16) {
    for (let i = 0, q = start; i < n; i++, q += 2) out[i] = ref + ((b[q] << 8) | b[q + 1]) * scale;
    return out;
  }
  if (bits === 8) {
    for (let i = 0; i < n; i++) out[i] = ref + b[start + i] * scale;
    return out;
  }
  // Generic: a bit accumulator kept below 2^40 in a double (exact), so widths up to 32 bits need no 32-bit ops.
  let acc = 0;
  let accBits = 0;
  let q = start;
  for (let i = 0; i < n; i++) {
    while (accBits < bits) {
      acc = acc * 256 + b[q++];
      accBits += 8;
    }
    const rest = accBits - bits;
    const div = 2 ** rest;
    const x = Math.floor(acc / div);
    acc -= x * div;
    accBits = rest;
    out[i] = ref + x * scale;
  }
  return out;
}
