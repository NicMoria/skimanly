/**
 * Route lines for the map (public/data/tour-lines.json, contract: TourLinesFile in src/lib/types.ts).
 *
 * Every tour of the index and every network section is drawn on the map as one thin, tappable line, so a tap on
 * any route line opens that route. Tracks are simplified (Douglas–Peucker, ~10 m) and stored as Google encoded
 * polylines (1e-5°), which keeps all routes of Switzerland in one small file the map loads once zoomed in.
 */

/** Douglas–Peucker on a lat/lon track (local metres); returns the kept sample indices, ends always included. */
export function simplifyIdx(lat, lon, tolM = 10) {
  const n = Math.min(lat.length, lon.length);
  if (n <= 2) return Array.from({ length: n }, (_, i) => i);
  const k = Math.cos((lat[0] * Math.PI) / 180);
  const X = (i) => lon[i] * 111_320 * k;
  const Y = (i) => lat[i] * 110_540;
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const tol2 = tolM * tolM;
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = X(a);
    const ay = Y(a);
    const dx = X(b) - ax;
    const dy = Y(b) - ay;
    const L = dx * dx + dy * dy;
    let best = -1;
    let bi = -1;
    for (let i = a + 1; i < b; i++) {
      const px = X(i) - ax;
      const py = Y(i) - ay;
      let d2;
      if (L === 0) d2 = px * px + py * py;
      else {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / L));
        d2 = (px - t * dx) ** 2 + (py - t * dy) ** 2;
      }
      if (d2 > best) {
        best = d2;
        bi = i;
      }
    }
    if (best > tol2) {
      keep[bi] = 1;
      stack.push([a, bi], [bi, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

function encodeValue(v) {
  let x = v < 0 ? ~(v << 1) : v << 1;
  let s = '';
  while (x >= 0x20) {
    s += String.fromCharCode((0x20 | (x & 0x1f)) + 63);
    x >>>= 5;
  }
  return s + String.fromCharCode(x + 63);
}

/** Google polyline encoding (precision 1e-5) of the given samples. */
export function encodePolyline(lat, lon, idx = null) {
  const ids = idx ?? Array.from({ length: Math.min(lat.length, lon.length) }, (_, i) => i);
  let s = '';
  let pLat = 0;
  let pLon = 0;
  for (const i of ids) {
    const a = Math.round(lat[i] * 1e5);
    const b = Math.round(lon[i] * 1e5);
    s += encodeValue(a - pLat) + encodeValue(b - pLon);
    pLat = a;
    pLon = b;
  }
  return s;
}

/** Same algorithm as the client decoder (src/lib/polyline.ts); used by the tests and the validation. */
export function decodePolyline(str) {
  const out = [];
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let shift = 0;
    let result = 0;
    let b;
    do {
      if (i >= str.length) return null;
      b = str.charCodeAt(i++) - 63;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < str.length) {
    const a = next();
    const b = next();
    if (a === null || b === null) break;
    lat += a;
    lon += b;
    out.push([lat / 1e5, lon / 1e5]);
  }
  return out;
}

/** [id, encoded line] for each track ({id, lat, lon}); tracks with fewer than 2 samples are skipped. */
export function buildLines(tracks, tolM = 10) {
  const lines = [];
  for (const t of tracks) {
    if (!t || !Array.isArray(t.lat) || t.lat.length < 2) continue;
    lines.push([t.id, encodePolyline(t.lat, t.lon, simplifyIdx(t.lat, t.lon, tolM))]);
  }
  return lines;
}

/**
 * src/data/section-summits.json (`{ v: 1, generatedAt, points }`): [lat, lon, el] of every section entry of
 * tour-lines.json, in its order and with its rounding. /api/weather serves forecasts only for known points (tour
 * summits from the full index, and these section tops), so arbitrary coordinates cannot burn the Open-Meteo quota.
 */
export function sectionSummitsFile(sections, generatedAt) {
  return { v: 1, generatedAt, points: (sections ?? []).map((s) => [s.lat, s.lon, s.el]) };
}

/**
 * public/data/sections-search.json (contract: SectionSearchFile): the sections named "Route near <summit>" of
 * tour-lines.json, for the search. `names` = the summit names (first-seen order); rows [n, nameIdx, lat, lon, el, lo,
 * g] in the order of the entries, values as in the entry (id `sn-<n>`). "Ski route section" (no summit within reach)
 * is left out: there is nothing to search it by.
 */
export function sectionSearchFile(sections, generatedAt) {
  const names = [];
  const nameIdx = new Map();
  const s = [];
  for (const e of sections ?? []) {
    const name = /^Route near (.+)$/.exec(e?.n ?? '')?.[1];
    const n = /^sn-(\d+)$/.exec(e?.id ?? '')?.[1];
    if (!name || !n) continue;
    let k = nameIdx.get(name);
    if (k === undefined) {
      k = names.length;
      names.push(name);
      nameIdx.set(name, k);
    }
    s.push([Number(n), k, e.lat, e.lon, e.el, e.lo, e.g]);
  }
  return { v: 1, generatedAt, names, s };
}
