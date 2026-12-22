#!/usr/bin/env node
/**
 * Skitour v2 — static tour data pipeline.
 *
 * Builds (contract: src/lib/types.ts):
 *   public/data/tours-index.json   TourIndexFile  (all tours, WITHOUT fingerprints — for the browser)
 *   src/data/tours-index.full.json TourIndexFile  (same + terrain fingerprints `f` — server-only, /api/ratings)
 *   public/data/tours/{id}.json    TourDetail     (densified ~30 m track with terrain per sample; tours st-<fid> and
 *                                                  network sections sn-<fid>)
 *   public/data/tour-lines.json    TourLinesFile  (every tour and network section as one simplified map line, plus
 *                                                  the section entries; sections are never in the tour index; a
 *                                                  section's `r` (= its detail's `route`) and its detail's `joins` come
 *                                                  from scripts/section-text.mjs)
 *   src/data/section-summits.json  { v, generatedAt, points: [lat, lon, el][] } — the top of every section entry in
 *                                                  tour-lines.json (server-only: /api/weather serves only known points)
 *   public/data/sections-search.json SectionSearchFile (the "Route near <summit>" sections of tour-lines.json, for
 *                                                  the search)
 *   public/data/regions.geojson    SLF/EAWS micro-regions (properties: {id})
 *   scripts/.cache/sections-fids.json  the swisstopo fids of each section, in track direction (build record only)
 *
 * Region indexes never move: the `regions` list keeps the previous build's order exactly (read from the
 * tours-index.json being replaced) and appends new region ids at the end (regionOrder), because a phone keeps the
 * index it loaded while it fetches detail files of a newer build.
 *
 * Sources (all open data, keyless):
 *   - swisstopo ski touring routes  ch.swisstopo-karto.skitouren (GeoPackage, LV95)
 *   - elevation + aspect            AWS Terrain Tiles (Terrarium, z12 ≈ 26 m/px)
 *   - slope classes ≥30°            swisstopo ch.swisstopo.hangneigung-ueber_30 (WMTS z14 ≈ 6.6 m/px)
 *   - avalanche micro-regions       regions.avalanches.org (EAWS) + SLF bulletin for names
 *   - wildlife rest zones           GeoAdmin identify ch.bafu.wrz-wildruhezonen_portal
 *   - snow stations                 SLF IMIS measurement API
 *   - names for unnamed routes      GeoAdmin identify ch.swisstopo.vec200-names-namedlocation
 *
 * Every download is cached under scripts/.cache/ (gitignored), so the script is resumable:
 * just run it again after an interruption / time budget stop.
 *
 * Usage:
 *   node scripts/build-tours.mjs                    full build → public/data
 *   node scripts/build-tours.mjs --max-minutes=9    stop downloading after 9 min (exit 75, re-run to continue)
 *   node scripts/build-tours.mjs --no-unnamed       only SAC routes (skip the unnamed network segments as tours)
 *   node scripts/build-tours.mjs --no-sections      no network sections (tour-lines.json then holds the tours only)
 *   node scripts/build-tours.mjs --limit=40 --out=/tmp/x          quick dev run on the first 40 routes
 *   node scripts/build-tours.mjs --only=st-126,st-547 --out=/tmp/x   dev run on chosen tours (or sections: sn-…)
 *     (--limit/--only refuse to run without an --out outside public/data and src: a partial build prunes detail files)
 *     A partial run still decides on ALL routes which tours exist (DEM, start places, orientation, the unnamed-tour
 *     filters and names), so the lines that are sections, what covers them and what names them are those of a full
 *     build; only slope classes, aspect, wildlife zones, stations and the output are limited. A chosen route therefore
 *     comes out as in a full build (on a cold cache that means the DEM tiles and lookups of every route first).
 *   node scripts/build-tours.mjs --validate-only    re-validate existing outputs, print the report
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';

import { buildLines, decodePolyline, sectionSearchFile, sectionSummitsFile } from './lines.mjs';
import { STEP_MIN_CLASS, STEP_REACH_M, steepSteps, stepGroups, stepProblems, summitSamples } from './steep-steps.mjs';
import { MAX_JOINS, describeSections, sectionTextProblems } from './section-text.mjs';

const require = createRequire(import.meta.url);
const initSqlJs = require('sql.js');
const { PNG } = require('pngjs');

// ─────────────────────────── config ───────────────────────────

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CACHE = path.join(__dirname, '.cache');

const ARGS = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] ?? true] : [a, true];
  }),
);
const REAL_OUT = path.join(ROOT, 'public', 'data');
const OUT = ARGS.out ? path.resolve(String(ARGS.out)) : REAL_OUT;
const IS_REAL_OUT = isInside(OUT, REAL_OUT, true);
// Full index WITH terrain fingerprints is server-only (imported by /api/ratings); the public index omits `f` and `rr`
// so phones download ~0.9 MB less. Dev runs with --out keep both files side by side.
const FULL_INDEX = IS_REAL_OUT ? path.join(ROOT, 'src', 'data', 'tours-index.full.json') : path.join(OUT, 'tours-index.full.json');
// Tops of the network sections: the only points besides tour summits that /api/weather serves (server-only as well).
const SECTION_SUMMITS = IS_REAL_OUT ? path.join(ROOT, 'src', 'data', 'section-summits.json') : path.join(OUT, 'section-summits.json');
// Named sections for the search (public, next to tour-lines.json).
const SECTION_SEARCH = path.join(OUT, 'sections-search.json');
// Build records (not app data): a dev run (--out) keeps its own next to its outputs, never replacing the real build's.
const RECORDS = IS_REAL_OUT ? CACHE : OUT;
const MAX_MS = ARGS['max-minutes'] ? Number(ARGS['max-minutes']) * 60_000 : Infinity;
const LIMIT = ARGS.limit ? Number(ARGS.limit) : 0;
const ONLY = ARGS.only ? new Set(String(ARGS.only).split(',').map((x) => x.trim())) : null; // dev: --only=st-126,st-547
// A --limit run writes a partial dataset and deletes every detail file outside it: never let it touch the real
// outputs (public/data + src/data), or a quick dev check wipes ~3000 committed tracks.
const LIMITED_OUT_ERROR = (limit = LIMIT || ONLY?.size || 0, out = ARGS.out, resolved = OUT, limitArg = ARGS.limit) => {
  if (limitArg !== undefined && !(Number(limitArg) > 0 && Number.isInteger(Number(limitArg)))) return `--limit=${limitArg}: use a whole number > 0`;
  if (!limit) return '';
  if (!out) return '--limit/--only require --out=<scratch dir> (refusing to overwrite public/data and src/data)';
  if (isInside(resolved, REAL_OUT) || isInside(resolved, path.join(ROOT, 'src')))
    return `--limit/--only with --out=${resolved}: pick a directory outside public/data and src`;
  return '';
};

/**
 * dir is root or lies inside it. Compared by device + inode as well as by name, so another spelling of the same
 * directory (macOS is case-insensitive: --out=Public/Data, a symlink) cannot slip past. same: dir must BE root.
 */
function isInside(dir, root, same = false) {
  const a = path.resolve(dir);
  if (a === root || (!same && a.startsWith(root + path.sep))) return true;
  let r;
  try {
    r = fs.statSync(root);
  } catch {
    return false;
  }
  for (let p = a; ; p = path.dirname(p)) {
    try {
      const s = fs.statSync(p);
      if (s.dev === r.dev && s.ino === r.ino) return true;
    } catch {
      // not created yet: check its parents
    }
    if (same || path.dirname(p) === p) return false;
  }
}
const WITH_UNNAMED = !ARGS['no-unnamed'];
const WITH_SECTIONS = !ARGS['no-sections'];
const T0 = Date.now();

const UA = 'skitour-planner-build/2.0 (open-data build script)';
const URLS = {
  gpkg: 'https://data.geo.admin.ch/ch.swisstopo-karto.skitouren/skitouren/skitouren_2056.gpkg.zip',
  regions: 'https://regions.avalanches.org/micro-regions/CH_micro-regions.geojson.json',
  regionNamesEn: 'https://regions.avalanches.org/micro-regions_names/en.json',
  bulletin: 'https://aws.slf.ch/api/bulletin/caaml/en/json',
  stations: 'https://measurement-api.slf.ch/public/api/imis/stations',
  measurements: 'https://measurement-api.slf.ch/public/api/imis/measurements',
  identify: 'https://api3.geo.admin.ch/rest/services/all/MapServer/identify',
  terrarium: (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
  slope: (z, x, y) =>
    `https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.hangneigung-ueber_30/default/current/3857/${z}/${x}/${y}.png`,
};

const DEM_Z = 12; // Terrarium ≈ 26 m/px at 46.5°N
const SLOPE_Z = 14; // swisstopo slope classes ≈ 6.6 m/px
const STEP_M = 30; // track resampling
// Slope class ON the track: the steepest (opened) class within this radius. Kept small: a wider radius picks up
// road cuts and cliffs beside easy hut approaches; steep terrain off the line is covered by NC_RADIUS_M instead.
// Calibrated against the SAC grades (see ARCHITECTURE.md); override with --sc-radius=<m>.
const SC_RADIUS_M = ARGS['sc-radius'] !== undefined ? Number(ARGS['sc-radius']) : 8;
const NC_RADIUS_M = 75; // slope class NEAR the track
const FLAT_DEG = 5; // gradient below this → aspect -1
const STEEP_ASP_PX = 2; // steep samples on flat DEM: search the steepest gradient within this many DEM px (≈52 m)
const STEEP_ASP_MIN_DEG = 10; // … and trust its direction only from this gradient up
const TILE_CONCURRENCY = 8;
const API_CONCURRENCY = 4;
const MAX_CHAIN_GAP_M = 500; // multi-part routes: parts farther away than this are dropped
const UNNAMED_MIN_LEN_M = 2500; // unnamed network segments: keep only real tours
const UNNAMED_MIN_RELIEF_M = 400;
const UNNAMED_MAX_OVERLAP = 0.5; // share of samples within 60 m of a SAC route → duplicate
// Network sections: the unnamed lines that are not listed as tours (connectors, side variants), chained through
// their shared ends and opened from the map like a tour, but never listed as one.
const SECTION_SNAP_M = 25; // line ends this close meet at one node; wider gaps are never bridged
const SECTION_MIN_LEN_M = 150;
const SECTION_COVER_M = 60; // a section sample this close to an index tour's track is covered by that tour …
const SECTION_MAX_COVERED = 0.8; // … and a section with this share of covered samples is dropped (the tour shows it)
const SECTION_NAME_M = 8000; // a section is named after the nearest SAC summit within this distance
const STATION_MAX_KM = 30;
// SLF reduction method: the decisive steepness is that of a slope section, not of single pixels.
// A grey-scale opening of the class raster with a 5×5 px (≈33 m × 33 m at z14) square removes narrower features
// (stream banks, road cuts, single-pixel artefacts) before sc/nc are taken. --open=0 disables it.
const OPEN_RADIUS_PX = ARGS.open !== undefined ? Number(ARGS.open) : 2;
// Aspect from a 26 m DEM flickers along the track; a mode filter over ±ASPECT_SMOOTH samples (≈±30 m each)
// keeps the slope-scale aspect. --asp-smooth=0 disables it.
const ASPECT_SMOOTH = ARGS['asp-smooth'] !== undefined ? Number(ARGS['asp-smooth']) : 1;

// SLF slope class palette (ch.swisstopo.hangneigung-ueber_30)
const SLOPE_PALETTE = [
  [242, 229, 10, 1], // 30–35°
  [244, 111, 36, 2], // 35–40°
  [222, 5, 91, 3], // 40–45°
  [200, 137, 187, 4], // 45–50°
  [75, 75, 75, 5], // > 50°
];

// ─────────────────────────── logging / stats ───────────────────────────

const stats = { failures: {}, counts: {} };
function fail(stage, msg) {
  const f = (stats.failures[stage] ||= { count: 0, examples: [] });
  f.count++;
  if (f.examples.length < 5) f.examples.push(String(msg).slice(0, 200));
}
function count(key, n = 1) {
  stats.counts[key] = (stats.counts[key] || 0) + n;
}
function log(...a) {
  const s = ((Date.now() - T0) / 1000).toFixed(0).padStart(5);
  console.log(`[${s}s]`, ...a);
}
const fmtDur = (s) => (s < 90 ? `${Math.round(s)}s` : `${Math.round(s / 60)}min`);
const fmtBytes = (b) => (b > 1048576 ? `${(b / 1048576).toFixed(2)} MB` : `${(b / 1024).toFixed(1)} KB`);

class BudgetError extends Error {}

// ─────────────────────────── HTTP + cache ───────────────────────────

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const backoff = (i) => Math.min(30_000, 1000 * 2 ** i) * (0.75 + Math.random() * 0.5);

async function httpGet(url, { tries = 6, timeoutMs = 60_000, allow404 = false } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, Accept: '*/*' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 404 && allow404) return { status: 404, body: null, headers: res.headers };
      if (res.ok) return { status: res.status, body: Buffer.from(await res.arrayBuffer()), headers: res.headers };
      lastErr = new Error(`HTTP ${res.status} ${url.slice(0, 160)}`);
      const retryable = res.status === 429 || res.status === 408 || res.status >= 500;
      if (!retryable) throw Object.assign(lastErr, { fatal: true });
      const ra = Number(res.headers.get('retry-after'));
      if (i < tries - 1) await sleep(ra > 0 ? Math.min(ra * 1000, 60_000) : backoff(i));
    } catch (e) {
      if (e.fatal) throw e;
      lastErr = e;
      if (i < tries - 1) await sleep(backoff(i));
    }
  }
  throw lastErr;
}

function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

/** GET with on-disk cache. Returns Buffer, or null for a cached/new 404 (allow404). */
async function cachedGet(url, file, opts = {}) {
  if (fs.existsSync(file)) {
    const fresh = !opts.maxAgeH || Date.now() - fs.statSync(file).mtimeMs < opts.maxAgeH * 3600e3;
    if (fresh) return fs.readFileSync(file);
  }
  if (fs.existsSync(`${file}.404`)) return null;
  try {
    const r = await httpGet(url, opts);
    if (r.status === 404) {
      writeAtomic(`${file}.404`, '');
      return null;
    }
    writeAtomic(file, r.body);
    return r.body;
  } catch (e) {
    if (fs.existsSync(file)) {
      log(`  ! refresh failed (${e.message}), using stale cache ${path.basename(file)}`);
      return fs.readFileSync(file);
    }
    throw e;
  }
}

const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');

/** Bounded-concurrency worker pool with progress + time budget. Worker exceptions count as failures. */
async function runPool(items, concurrency, worker, label) {
  const total = items.length;
  let next = 0;
  let done = 0;
  let failed = 0;
  let budgetHit = false;
  const t = Date.now();
  let lastLog = 0;
  const progress = (force) => {
    const now = Date.now();
    if (!force && now - lastLog < 4000) return;
    lastLog = now;
    const rate = done / Math.max(0.001, (now - t) / 1000);
    const eta = rate > 0 ? (total - done) / rate : 0;
    log(`  ${label}: ${done}/${total}${failed ? ` (${failed} failed)` : ''} · ${rate.toFixed(1)}/s · eta ${fmtDur(eta)}`);
  };
  async function lane() {
    for (;;) {
      if (Date.now() - T0 > MAX_MS) {
        budgetHit = true;
        return;
      }
      const i = next++;
      if (i >= total) return;
      try {
        await worker(items[i], i);
      } catch (e) {
        failed++;
        fail(label, e.message);
      }
      done++;
      progress(false);
    }
  }
  if (total) {
    await Promise.all(Array.from({ length: Math.min(concurrency, total) }, lane));
    progress(true);
  }
  if (budgetHit) throw new BudgetError(`time budget reached during "${label}"`);
  return { done, failed };
}

// ─────────────────────────── geo helpers ───────────────────────────

const RAD = Math.PI / 180;

/** Swiss LV95 (EPSG:2056) → WGS84, swisstopo approximate formulas (≈1 m). */
function lv95ToWgs84(E, N) {
  const y = (E - 2_600_000) / 1e6;
  const x = (N - 1_200_000) / 1e6;
  const lon = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x * x - 0.0436 * y * y * y;
  const lat = 16.9023892 + 3.238272 * x - 0.270978 * y * y - 0.002528 * x * x - 0.0447 * y * y * x - 0.014 * x * x * x;
  return [(lat * 100) / 36, (lon * 100) / 36];
}

function haversineM(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * RAD) * Math.cos(lat2 * RAD) * Math.sin(dLon / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Web-Mercator global pixel coordinates (256 px tiles). */
function lonLatToPixel(lon, lat, z) {
  const n = 256 * 2 ** z;
  const s = Math.sin(lat * RAD);
  return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
}
const groundRes = (lat, z) => (40_075_016.686 * Math.cos(lat * RAD)) / (256 * 2 ** z);

/** Douglas-Peucker on planar [x,y] → kept indices (iterative). */
function dpIndices(xy, tol) {
  const n = xy.length;
  if (n <= 2) return [...Array(n).keys()];
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const tol2 = tol * tol;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = xy[a];
    const [bx, by] = xy[b];
    const dx = bx - ax;
    const dy = by - ay;
    const L2 = dx * dx + dy * dy;
    let maxD = -1;
    let idx = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, py] = xy[i];
      let d2;
      if (L2 === 0) d2 = (px - ax) ** 2 + (py - ay) ** 2;
      else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2));
        d2 = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2;
      }
      if (d2 > maxD) {
        maxD = d2;
        idx = i;
      }
    }
    if (maxD > tol2) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

/** Local equirectangular projection (metres) around lat0. */
function projector(lat0) {
  const kx = 111_320 * Math.cos(lat0 * RAD);
  const ky = 110_574;
  return ([lon, lat]) => [lon * kx, lat * ky];
}

function segmentsIntersect(p1, p2, p3, p4) {
  const o = (a, b, c) => Math.sign((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
  const on = (a, b, c) =>
    Math.min(a[0], b[0]) <= c[0] && c[0] <= Math.max(a[0], b[0]) && Math.min(a[1], b[1]) <= c[1] && c[1] <= Math.max(a[1], b[1]);
  const o1 = o(p1, p2, p3);
  const o2 = o(p1, p2, p4);
  const o3 = o(p3, p4, p1);
  const o4 = o(p3, p4, p2);
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && on(p1, p2, p3)) return true;
  if (o2 === 0 && on(p1, p2, p4)) return true;
  if (o3 === 0 && on(p3, p4, p1)) return true;
  if (o4 === 0 && on(p3, p4, p2)) return true;
  return false;
}

function ringSelfIntersects(r) {
  const n = r.length - 1; // closed ring: segments r[i]→r[i+1]
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue; // adjacent through the closing vertex
      if (segmentsIntersect(r[i], r[i + 1], r[j], r[j + 1])) return true;
    }
  }
  return false;
}

function pointInRing(x, y, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0];
    const yi = ring[i][1];
    const xj = ring[j][0];
    const yj = ring[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const r5 = (v) => Math.round(v * 1e5) / 1e5;

// ─────────────────────────── GeoPackage geometry ───────────────────────────

/** GeoPackage binary → array of parts, each [[E,N], ...] (Z/M ignored). */
function parseGpkgGeom(blob) {
  if (!blob || blob.length < 8 || blob[0] !== 0x47 || blob[1] !== 0x50) return null;
  const flags = blob[3];
  if (flags & 0x10) return null; // empty geometry
  const env = [0, 32, 48, 48, 64][(flags >> 1) & 7] ?? 0;
  const dv = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  let p = 8 + env;
  const parts = [];
  const readGeom = () => {
    const le = blob[p] === 1;
    p += 1;
    let type = dv.getUint32(p, le);
    p += 4;
    let hasZ = (type & 0x80000000) !== 0;
    let hasM = (type & 0x40000000) !== 0;
    type &= 0x0fffffff;
    if (type >= 3000) {
      hasZ = hasM = true;
      type -= 3000;
    } else if (type >= 2000) {
      hasM = true;
      type -= 2000;
    } else if (type >= 1000) {
      hasZ = true;
      type -= 1000;
    }
    const dim = 2 + (hasZ ? 1 : 0) + (hasM ? 1 : 0);
    if (type === 2) {
      const n = dv.getUint32(p, le);
      p += 4;
      const pts = [];
      for (let j = 0; j < n; j++) {
        pts.push([dv.getFloat64(p, le), dv.getFloat64(p + 8, le)]);
        p += 8 * dim;
      }
      parts.push(pts);
    } else if (type === 5 || type === 7) {
      const n = dv.getUint32(p, le);
      p += 4;
      for (let j = 0; j < n; j++) readGeom();
    } else {
      throw new Error(`unsupported WKB type ${type}`);
    }
  };
  readGeom();
  return parts;
}

const lineLen = (pts) => {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return L;
};

function dedupe(pts) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const q = out[out.length - 1];
    if (Math.hypot(pts[i][0] - q[0], pts[i][1] - q[1]) > 0.01) out.push(pts[i]);
  }
  return out;
}

/** Nearest point of a planar polyline to pt: distance, segment index, the point, and its arc position s (of len). */
function nearestOnLine(pts, pt) {
  let best = null;
  let s = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const L2 = dx * dx + dy * dy;
    const L = Math.sqrt(L2);
    const t = L2 ? Math.max(0, Math.min(1, ((pt[0] - ax) * dx + (pt[1] - ay) * dy) / L2)) : 0;
    const at = [ax + t * dx, ay + t * dy];
    const dist = Math.hypot(pt[0] - at[0], pt[1] - at[1]);
    if (!best || dist < best.dist) best = { dist, seg: i, at, s: s + t * L };
    s += L;
  }
  best.len = s;
  return best;
}

const BRANCH_TOUCH_M = 60; // a part whose end lies this close to the inside of the chain branches off it
const BRANCH_END_M = 80; // … unless that point is this close to a chain end (then it simply continues the chain)

/**
 * Chain multi-part lines greedily by nearest endpoints (LV95 metres), starting from the longest part.
 * Parts that start on the inside of the chain (Y-shaped routes: variant, second approach, summit spur) cannot be
 * chained; they are returned as `branches` — oriented junction → free end, extended by further parts that continue
 * them — so the build can attach the one that leads to the summit once elevations are known (attachSummitSpur).
 * Parts farther than MAX_CHAIN_GAP_M from everything are dropped.
 */
function chainParts(rawParts) {
  const parts = rawParts.map(dedupe).filter((p) => p.length >= 2 && lineLen(p) > 1);
  if (!parts.length) return null;
  parts.sort((a, b) => lineLen(b) - lineLen(a));
  let chain = parts[0].slice();
  const rest = parts.slice(1);
  const info = { gaps: [], branches: 0, far: 0, droppedM: 0 };
  const branches = [];
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const touchesInterior = (pt) => {
    const nl = nearestOnLine(chain, pt);
    return nl.dist < BRANCH_TOUCH_M && nl.s > BRANCH_END_M && nl.s < nl.len - BRANCH_END_M;
  };
  while (rest.length) {
    let best = null;
    rest.forEach((part, j) => {
      const a = part[0];
      const b = part[part.length - 1];
      const s = chain[0];
      const e = chain[chain.length - 1];
      for (const [dist, mode, rev] of [
        [d(e, a), 'append', false],
        [d(e, b), 'append', true],
        [d(s, b), 'prepend', false],
        [d(s, a), 'prepend', true],
      ]) {
        if (!best || dist < best.dist) best = { dist, mode, rev, j };
      }
    });
    if (best.dist > 150) {
      const k = rest.findIndex((p) => touchesInterior(p[0]) || touchesInterior(p[p.length - 1]));
      if (k >= 0) {
        const p = rest[k];
        const fromStart = nearestOnLine(chain, p[0]).dist <= nearestOnLine(chain, p[p.length - 1]).dist;
        branches.push(fromStart ? p.slice() : p.slice().reverse());
        info.branches++;
        info.droppedM += lineLen(p);
        rest.splice(k, 1);
        continue;
      }
      if (best.dist > MAX_CHAIN_GAP_M) break;
    }
    const part = rest[best.j];
    const seg = best.rev ? part.slice().reverse() : part;
    chain = best.mode === 'append' ? chain.concat(seg) : seg.concat(chain);
    info.gaps.push(best.dist);
    rest.splice(best.j, 1);
  }
  // A summit spur may itself consist of several parts: continue each branch at its free end.
  for (let grown = true; grown && rest.length; ) {
    grown = false;
    for (const br of branches) {
      const free = br[br.length - 1];
      const k = rest.findIndex((p) => d(free, p[0]) <= 150 || d(free, p[p.length - 1]) <= 150);
      if (k < 0) continue;
      const p = rest[k];
      br.push(...(d(free, p[0]) <= d(free, p[p.length - 1]) ? p : p.slice().reverse()));
      info.droppedM += lineLen(p);
      rest.splice(k, 1);
      grown = true;
    }
  }
  info.far += rest.length;
  for (const r of rest) info.droppedM += lineLen(r);
  return { pts: dedupe(chain), info, branches: branches.map(dedupe) };
}

/**
 * Chains separate line features into network sections (LV95 metres). Line ends within snapM of each other meet at
 * one node (single linkage). Features are joined only through nodes where exactly two ends meet (degree 2), so a
 * chain runs from a junction or free end (degree ≠ 2) to the next one, or round a closed loop; parts are reversed
 * where needed so each chain is one continuous line. Single linkage groups two ends only when they lie within snapM,
 * so a degree-2 node never bridges a wider gap. Features shorter than snapM (both ends at one node) would only
 * raise the degree of that node and split the lines meeting there: they are left out (`tiny`).
 * features: [{ fid, pts: [[E, N], …] }] (in a fixed order, e.g. by fid) →
 *   { chains: [{ fids (in chain order), pts, closed }], tiny: fids left out }
 */
function chainNetwork(features, snapM = SECTION_SNAP_M) {
  const tiny = [];
  const F = [];
  for (const f of features) {
    if (f.pts.length < 2) continue;
    if (lineLen(f.pts) < snapM) tiny.push(f.fid);
    else F.push(f);
  }
  const n = F.length * 2; // line end e: feature e >> 1, side e & 1 (0 = first point, 1 = last point)
  const endPt = (e) => {
    const p = F[e >> 1].pts;
    return e & 1 ? p[p.length - 1] : p[0];
  };
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i) => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]];
    return i;
  };
  const grid = new Map();
  const cell = (v) => Math.floor(v / snapM);
  for (let e = 0; e < n; e++) {
    const [x, y] = endPt(e);
    const cx = cell(x);
    const cy = cell(y);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const o of grid.get(`${cx + dx},${cy + dy}`) ?? []) {
          const [ox, oy] = endPt(o);
          if (Math.hypot(ox - x, oy - y) > snapM) continue;
          const a = find(e);
          const b = find(o);
          if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
        }
    const k = `${cx},${cy}`;
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(e);
  }
  const node = Array.from({ length: n }, (_, e) => find(e));
  const ends = new Map(); // node → the line ends meeting there
  for (let e = 0; e < n; e++) {
    if (!ends.has(node[e])) ends.set(node[e], []);
    ends.get(node[e]).push(e);
  }
  const used = new Uint8Array(F.length);
  // Walk from line end e0 (at the chain's first node) through degree-2 nodes until a junction, a free end, or a
  // feature already walked (back round a loop).
  const walk = (e0) => {
    const fids = [];
    const pts = [];
    let e = e0;
    for (;;) {
      const k = e >> 1;
      used[k] = 1;
      fids.push(F[k].fid);
      const seg = e & 1 ? F[k].pts.slice().reverse() : F[k].pts;
      const last = pts[pts.length - 1];
      const join = last && Math.hypot(seg[0][0] - last[0], seg[0][1] - last[1]) <= 0.01; // same point: keep one
      for (let i = join ? 1 : 0; i < seg.length; i++) pts.push(seg[i]);
      const here = ends.get(node[e ^ 1]);
      if (here.length !== 2) break;
      const next = here[0] === (e ^ 1) ? here[1] : here[0];
      if (used[next >> 1]) break;
      e = next;
    }
    return { fids, pts, closed: node[e ^ 1] === node[e0] };
  };
  const chains = [];
  for (let e = 0; e < n; e++) if (!used[e >> 1] && ends.get(node[e]).length !== 2) chains.push(walk(e));
  for (let k = 0; k < F.length; k++) if (!used[k]) chains.push(walk(2 * k)); // closed loops: every node has degree 2
  return { chains, tiny };
}

/**
 * Densified track with a summit spur attached. The chain's samples stay exactly as they were (no terrain of the
 * track is lost or shifted); the spur is resampled from the chain sample nearest its junction. Off the inside of the
 * chain it is walked out and back, so the summit becomes an inner sample; at a chain end it extends the track.
 */
function withSpur(samples, spur, step) {
  const near = nearestOnLine(samples, spur[0]);
  if (near.s <= BRANCH_END_M) return [...resample([...spur.slice().reverse(), samples[0]], step).pts.slice(0, -1), ...samples];
  if (near.s >= near.len - BRANCH_END_M) return [...samples, ...resample([samples[samples.length - 1], ...spur], step).pts.slice(1)];
  const d2 = (p) => (p[0] - spur[0][0]) ** 2 + (p[1] - spur[0][1]) ** 2;
  let k = 0;
  for (let i = 1; i < samples.length; i++) if (d2(samples[i]) < d2(samples[k])) k = i;
  const out = resample([samples[k], ...spur], step).pts;
  return [...samples.slice(0, k + 1), ...out.slice(1), ...out.slice(0, -1).reverse(), ...samples.slice(k + 1)];
}

/** Resample a planar polyline to an even spacing of ≈step metres. */
function resample(pts, step) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = cum[cum.length - 1];
  const n = Math.max(1, Math.round(L / step));
  const out = [];
  let j = 0;
  for (let k = 0; k <= n; k++) {
    const s = (L * k) / n;
    while (j < pts.length - 2 && cum[j + 1] < s) j++;
    const seg = cum[j + 1] - cum[j];
    const t = seg > 0 ? Math.min(1, Math.max(0, (s - cum[j]) / seg)) : 0;
    out.push([pts[j][0] + t * (pts[j + 1][0] - pts[j][0]), pts[j][1] + t * (pts[j + 1][1] - pts[j][1])]);
  }
  return { pts: out, length: L };
}

// ─────────────────────────── raster tiles ───────────────────────────

function decodeTerrarium(buf) {
  const png = PNG.sync.read(buf);
  if (png.width !== 256 || png.height !== 256) throw new Error(`unexpected terrarium tile size ${png.width}`);
  const d = png.data;
  const out = new Float32Array(65536);
  for (let i = 0, j = 0; i < 65536; i++, j += 4) out[i] = d[j] * 256 + d[j + 1] + d[j + 2] / 256 - 32768;
  return out;
}

function decodeSlope(buf) {
  if (!buf || !buf.length) return null;
  const png = PNG.sync.read(buf);
  if (png.width !== 256 || png.height !== 256) throw new Error(`unexpected slope tile size ${png.width}`);
  const d = png.data;
  const out = new Uint8Array(65536);
  const memo = new Map();
  let any = false;
  for (let i = 0, j = 0; i < 65536; i++, j += 4) {
    if (d[j + 3] <= 128) continue;
    const key = (d[j] << 16) | (d[j + 1] << 8) | d[j + 2];
    let c = memo.get(key);
    if (c === undefined) {
      let best = Infinity;
      for (const [r, g, b, cls] of SLOPE_PALETTE) {
        const dd = (d[j] - r) ** 2 + (d[j + 1] - g) ** 2 + (d[j + 2] - b) ** 2;
        if (dd < best) {
          best = dd;
          c = cls;
        }
      }
      memo.set(key, c);
    }
    out[i] = c;
    any = true;
  }
  return any ? out : null;
}

class TileStore {
  constructor({ name, z, url, decode, max }) {
    Object.assign(this, { name, z, url, decode, max });
    this.dir = path.join(CACHE, 'tiles', name, String(z));
    this.lru = new Map();
    this.decoded = 0;
  }
  file(x, y) {
    return path.join(this.dir, String(x), `${y}.png`);
  }
  onDisk(x, y) {
    const f = this.file(x, y);
    return fs.existsSync(f) || fs.existsSync(`${f}.404`);
  }
  async download(keys, label) {
    const missing = [...keys].filter((k) => {
      const [x, y] = k.split('/').map(Number);
      return !this.onDisk(x, y);
    });
    log(`${label}: ${keys.size} tiles needed, ${keys.size - missing.length} cached, ${missing.length} to download`);
    const { failed } = await runPool(
      missing,
      TILE_CONCURRENCY,
      async (k) => {
        const [x, y] = k.split('/').map(Number);
        await cachedGet(this.url(this.z, x, y), this.file(x, y), { allow404: true, timeoutMs: 45_000 });
      },
      label,
    );
    if (failed) throw new Error(`${failed} ${this.name} tiles failed to download — re-run the script to retry`);
  }
  get(x, y) {
    const k = x * 65536 + y;
    if (this.lru.has(k)) {
      const v = this.lru.get(k);
      this.lru.delete(k);
      this.lru.set(k, v);
      return v;
    }
    const f = this.file(x, y);
    let v;
    if (fs.existsSync(f)) {
      try {
        v = this.decode(fs.readFileSync(f));
      } catch (e) {
        fs.rmSync(f, { force: true }); // corrupt → re-download next run
        throw new Error(`corrupt ${this.name} tile ${this.z}/${x}/${y} removed (${e.message}) — re-run`);
      }
    } else if (fs.existsSync(`${f}.404`)) v = this.decode(null);
    else throw new Error(`${this.name} tile ${this.z}/${x}/${y} not downloaded`);
    this.decoded++;
    this.lru.set(k, v);
    if (this.lru.size > this.max) this.lru.delete(this.lru.keys().next().value);
    return v;
  }
}

const dem = new TileStore({ name: 'terrarium', z: DEM_Z, url: URLS.terrarium, decode: (b) => (b ? decodeTerrarium(b) : null), max: 900 });
const slope = new TileStore({ name: 'slope30', z: SLOPE_Z, url: URLS.slope, decode: decodeSlope, max: 1500 });

/**
 * Slope classes after a grey-scale morphological opening (erosion then dilation, square of (2r+1)² px).
 * Neighbour tiles that were not downloaded are edge-clamped; this never affects pixels inside a sample's
 * search disk because slopeTileKeys() downloads every tile within NC radius + 2 px. An opened tile is cached, so
 * one computed while a neighbour was missing is wrong along that edge once the neighbour arrives (the sections'
 * download after the tours' pass): download() therefore drops every cached tile next to a newly downloaded one.
 */
class OpenedSlope {
  constructor(raw, r, max) {
    Object.assign(this, { raw, r, max });
    this.lru = new Map();
  }
  /** Downloads raw tiles (TileStore.download) and forgets the opened tiles around each new one (see above). */
  async download(keys, label) {
    const fresh = [...keys].filter((k) => {
      const [x, y] = k.split('/').map(Number);
      return !this.raw.onDisk(x, y);
    });
    try {
      await this.raw.download(keys, label);
    } finally {
      this.forgetAround(fresh); // also after a partial failure: whatever did arrive changes its neighbours
    }
  }
  /** Drops the cached opened tiles in the 3×3 tile neighbourhood of each key ("x/y"); they are recomputed on use. */
  forgetAround(keys) {
    for (const k of keys) {
      const [x, y] = k.split('/').map(Number);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) this.lru.delete((x + dx) * 65536 + (y + dy));
    }
  }
  rawTile(tx, ty) {
    return this.raw.onDisk(tx, ty) ? this.raw.get(tx, ty) || 0 : undefined; // 0 = all < 30°, undefined = unknown
  }
  get(tx, ty) {
    if (!this.r) return this.raw.get(tx, ty);
    const k = tx * 65536 + ty;
    if (this.lru.has(k)) {
      const v = this.lru.get(k);
      this.lru.delete(k);
      this.lru.set(k, v);
      return v;
    }
    const v = this.compute(tx, ty);
    this.lru.set(k, v);
    if (this.lru.size > this.max) this.lru.delete(this.lru.keys().next().value);
    return v;
  }
  compute(tx, ty) {
    const center = this.raw.get(tx, ty);
    if (!center) return null; // opening of an all-zero tile is all zero
    const r = this.r;
    const B = 2 * r; // border needed for erosion + dilation
    const W = 256 + 2 * B;
    const buf = new Uint8Array(W * W);
    const nb = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) nb.push(dx || dy ? this.rawTile(tx + dx, ty + dy) : center);
    for (let by = 0; by < W; by++) {
      const gy = by - B;
      const sy = gy < 0 ? 0 : gy > 255 ? 2 : 1;
      for (let bx = 0; bx < W; bx++) {
        const gx = bx - B;
        const sx = gx < 0 ? 0 : gx > 255 ? 2 : 1;
        const t = nb[sy * 3 + sx];
        let v;
        if (t === undefined) v = center[(Math.min(255, Math.max(0, gy)) << 8) | Math.min(255, Math.max(0, gx))];
        else if (t === 0) v = 0;
        else v = t[((gy & 255) << 8) | (gx & 255)];
        buf[by * W + bx] = v;
      }
    }
    // separable erosion (min) then dilation (max)
    const pass = (src, dst, horizontal, isMin) => {
      for (let y = 0; y < W; y++)
        for (let x = 0; x < W; x++) {
          let m = isMin ? 255 : 0;
          for (let o = -r; o <= r; o++) {
            const xx = horizontal ? x + o : x;
            const yy = horizontal ? y : y + o;
            if (xx < 0 || yy < 0 || xx >= W || yy >= W) continue;
            const v = src[yy * W + xx];
            if (isMin ? v < m : v > m) m = v;
          }
          dst[y * W + x] = m;
        }
    };
    const a = new Uint8Array(W * W);
    const b = new Uint8Array(W * W);
    pass(buf, a, true, true);
    pass(a, b, false, true);
    pass(b, a, true, false);
    pass(a, b, false, false);
    const out = new Uint8Array(65536);
    let any = false;
    for (let y = 0; y < 256; y++)
      for (let x = 0; x < 256; x++) {
        const v = b[(y + B) * W + x + B];
        out[(y << 8) | x] = v;
        if (v) any = true;
      }
    return any ? out : null;
  }
}
const slopeOpened = new OpenedSlope(slope, OPEN_RADIUS_PX, 1500);

/** Opened slope class at a global z14 pixel; 0 where the tile is not downloaded. */
function slopeClassAt(x, y) {
  const tx = x >> 8;
  const ty = y >> 8;
  if (!slopeOnDisk(tx, ty)) return 0;
  const t = slopeOpened.get(tx, ty);
  return t ? t[((y & 255) << 8) | (x & 255)] : 0;
}
const slopeDisk = new Map();
function slopeOnDisk(tx, ty) {
  const k = tx * 65536 + ty;
  let v = slopeDisk.get(k);
  if (!v) slopeDisk.set(k, (v = slope.onDisk(tx, ty))); // only a hit is remembered: a missing tile may still arrive
  return v;
}
/** Original (not opened) slope class at a global z14 pixel; 0 where the tile is not downloaded. */
function slopeRawAt(x, y) {
  const t = slopeOnDisk(x >> 8, y >> 8) ? slope.get(x >> 8, y >> 8) : null;
  return t ? t[((y & 255) << 8) | (x & 255)] : 0;
}
/** The steeper of two slope maps: the way around a step must be clear on both. */
function closedAt(a, b) {
  return (x, y) => Math.max(a(x, y), b(x, y));
}
const stepGround = closedAt(slopeClassAt, slopeRawAt);
/**
 * TourDetail.st of a track with the fields of a detail file (steep-steps.mjs), or null when it has no avoidable step.
 * Needs slopeTileKeys downloaded.
 */
function trackSteps(t, minClass = STEP_MIN_CLASS) {
  if (!t.sc.some((c) => c >= minClass)) return null;
  const st = steepSteps({ sc: t.sc, d: t.d, summits: summitSamples(t) }, {
    xy: (i) => lonLatToPixel(t.lon[i], t.lat[i], SLOPE_Z),
    classAt: (x, y) => (slopeOnDisk(x >> 8, y >> 8) ? stepGround(x, y) : 5), // unknown ground is never a way around
    res: groundRes(t.lat[0], SLOPE_Z),
  }, minClass);
  return st.some((v) => v > 0) ? st : null;
}
/** Global z14 pixel of a point and the metres per pixel there. */
function slopePixel(lat, lon) {
  const [px, py] = lonLatToPixel(lon, lat, SLOPE_Z);
  return { px, py, res: groundRes(lat, SLOPE_Z) };
}

function demPixel(ix, iy) {
  const t = dem.get(ix >> 8, iy >> 8);
  if (!t) throw new Error(`no DEM data at ${ix},${iy}`);
  return t[((iy & 255) << 8) | (ix & 255)];
}
function demBilinear(px, py) {
  const fx = px - 0.5;
  const fy = py - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  return (
    demPixel(x0, y0) * (1 - tx) * (1 - ty) +
    demPixel(x0 + 1, y0) * tx * (1 - ty) +
    demPixel(x0, y0 + 1) * (1 - tx) * ty +
    demPixel(x0 + 1, y0 + 1) * tx * ty
  );
}

// DEM pixels a sample reads: Sobel (±1 px) around points up to ±STEEP_ASP_PX px away, bilinear (+1 px).
function demTileKeys(lat, lon, set) {
  const [px, py] = lonLatToPixel(lon, lat, DEM_Z);
  const r = STEEP_ASP_PX + 2;
  for (const dx of [-r, r]) for (const dy of [-r, r]) set.add(`${Math.floor((px + dx) / 256)}/${Math.floor((py + dy) / 256)}`);
}
function slopeTileKeys(lat, lon, set) {
  const [px, py] = lonLatToPixel(lon, lat, SLOPE_Z);
  const r = Math.max(NC_RADIUS_M, STEP_REACH_M) / groundRes(lat, SLOPE_Z) + 2 * OPEN_RADIUS_PX + 1;
  for (let ty = Math.floor((py - r) / 256); ty <= Math.floor((py + r) / 256); ty++)
    for (let tx = Math.floor((px - r) / 256); tx <= Math.floor((px + r) / 256); tx++) set.add(`${tx}/${ty}`);
}

/** Horn/Sobel gradient of the DEM at global pixel (px, py): slope (°) and the compass direction the slope faces. */
function demSobel(px, py, cell) {
  const z = (dx, dy) => demBilinear(px + dx, py + dy);
  const a = z(-1, -1);
  const b = z(0, -1);
  const c = z(1, -1);
  const d = z(-1, 0);
  const f = z(1, 0);
  const g = z(-1, 1);
  const h = z(0, 1);
  const k = z(1, 1);
  const dzE = (c + 2 * f + k - (a + 2 * d + g)) / (8 * cell);
  const dzN = (a + 2 * b + c - (g + 2 * h + k)) / (8 * cell);
  let brg = Math.atan2(-dzE, -dzN) / RAD; // downhill
  if (brg < 0) brg += 360;
  return { slope: Math.atan(Math.hypot(dzE, dzN)) / RAD, brg };
}

const aspIdx = (brg) => Math.round(brg / 45) % 8;

/** Elevation, raw aspect (flat → -1) and DEM slope for each sample. Aspects are finished in terrainAspect(). */
function terrainDem(t) {
  const n = t.lat.length;
  t.el = new Array(n);
  t.aspRaw = new Array(n);
  t.demSlope = new Array(n);
  t.asp = null;
  for (let i = 0; i < n; i++) {
    const [px, py] = lonLatToPixel(t.lon[i], t.lat[i], DEM_Z);
    const g = demSobel(px, py, groundRes(t.lat[i], DEM_Z));
    t.el[i] = demBilinear(px, py);
    t.demSlope[i] = g.slope;
    t.aspRaw[i] = g.slope < FLAT_DEG ? -1 : aspIdx(g.brg);
  }
}

/**
 * Aspect of the steep terrain next to a sample whose own 26 m DEM gradient is flat (sc ≥ 1, but the coarse DEM
 * smooths the step away, or the track runs on a shelf / ridge beside the slope). Looks for the steepest DEM gradient
 * (≥ STEEP_ASP_MIN_DEG) within ±1 px (≈26 m), then ±STEEP_ASP_PX px, and returns its aspect — or -1 when there is
 * none, or when ground facing ≥ 90° away is about as steep (ridge, gully): the engine then treats it as any aspect.
 * sobelAt(dx, dy) → { slope, brg } at an offset in DEM pixels.
 */
function steepAspectFromDem(sobelAt) {
  for (let r = 1; r <= STEEP_ASP_PX; r++) {
    const pts = [];
    for (let dy = -r; dy <= r; dy += 0.5) for (let dx = -r; dx <= r; dx += 0.5) if (dx * dx + dy * dy <= r * r) pts.push(sobelAt(dx, dy));
    let best = pts[0];
    for (const p of pts) if (p.slope > best.slope) best = p;
    if (best.slope < STEEP_ASP_MIN_DEG) continue;
    const opposed = pts.some((p) => {
      const diff = Math.abs(((p.brg - best.brg + 540) % 360) - 180);
      return p.slope >= 0.7 * best.slope && diff >= 90;
    });
    return opposed ? -1 : aspIdx(best.brg);
  }
  return -1;
}

/**
 * Checks the aspect a that steepAspectFromDem found for a steep sample against the track's own DEM aspects just
 * before (b) and after (c) it (-1 = none): a is kept only within 45° of both. Otherwise the track turns around the
 * sample (crest, gully, spur) or runs on another face, so the steep ground beside it may face either way: -1 (any aspect).
 */
function checkSteepAspect(a, b, c) {
  const sep = (x, y) => Math.min((x - y + 8) % 8, (y - x + 8) % 8);
  return a >= 0 && [b, c].every((x) => x < 0 || sep(a, x) <= 1) ? a : -1;
}

/**
 * Final aspects, once slope classes are known: steep samples (sc ≥ 1) that the DEM calls flat get the aspect of the
 * steep ground beside them (steepAspectFromDem, checkSteepAspect), then the mode filter smooths flicker without ever
 * turning a steep sample's aspect into -1 or a steep -1 (ambiguous: any aspect) into a neighbour's aspect.
 * tally(key) counts the steep-aspect decisions (the tours' report counts; sections keep their own).
 */
function terrainAspect(t, tally = count) {
  const n = t.lat.length;
  const raw = t.aspRaw.slice();
  const steep = t.sc.map((c) => c >= 1);
  // nearest DEM aspect along the track within 3 samples (≈ 90 m) on one side, else -1
  const along = (i, step) => {
    for (let j = i + step; j >= 0 && j < n && Math.abs(j - i) <= 3; j += step) if (t.aspRaw[j] >= 0) return t.aspRaw[j];
    return -1;
  };
  for (let i = 0; i < n; i++) {
    if (!steep[i] || raw[i] >= 0) continue;
    const [px, py] = lonLatToPixel(t.lon[i], t.lat[i], DEM_Z);
    const cell = groundRes(t.lat[i], DEM_Z);
    raw[i] = checkSteepAspect(steepAspectFromDem((dx, dy) => demSobel(px + dx, py + dy, cell)), along(i, -1), along(i, 1));
    tally(raw[i] >= 0 ? 'steepAspectFromNeighbourhood' : 'steepAspectAmbiguous');
  }
  t.aspRaw = raw;
  t.asp = smoothAspect(raw, ASPECT_SMOOTH, steep);
}

/**
 * Mode filter on the aspect index along the track (centre sample wins ties). Samples marked in `keep` (steep) only
 * switch between real aspects: -1 never replaces their aspect, and their -1 is never replaced.
 */
function smoothAspect(asp, h, keep = null) {
  if (!h) return asp;
  const out = asp.slice();
  for (let i = 0; i < asp.length; i++) {
    const votes = new Map();
    for (let j = Math.max(0, i - h); j <= Math.min(asp.length - 1, i + h); j++) votes.set(asp[j], (votes.get(asp[j]) || 0) + (j === i ? 1.5 : 1));
    let best = asp[i];
    let bv = -1;
    for (const [a, v] of votes) if (v > bv) [best, bv] = [a, v];
    if (keep?.[i] && (asp[i] === -1 || best === -1)) best = asp[i];
    out[i] = best;
  }
  return out;
}

/** sc = max (opened) slope class within SC_RADIUS_M, nc = max within NC_RADIUS_M. */
function terrainSlope(t) {
  const n = t.lat.length;
  t.sc = new Array(n);
  t.nc = new Array(n);
  for (let i = 0; i < n; i++) {
    const [px, py] = lonLatToPixel(t.lon[i], t.lat[i], SLOPE_Z);
    const res = groundRes(t.lat[i], SLOPE_Z);
    const rS = SC_RADIUS_M / res;
    const rN = NC_RADIUS_M / res;
    const rS2 = rS * rS;
    const rN2 = rN * rN;
    const x0 = Math.floor(px - rN);
    const x1 = Math.floor(px + rN);
    const y0 = Math.floor(py - rN);
    const y1 = Math.floor(py + rN);
    let s = 0;
    let m = 0;
    outer: for (let ty = y0 >> 8; ty <= y1 >> 8; ty++) {
      for (let tx = x0 >> 8; tx <= x1 >> 8; tx++) {
        const arr = slopeOpened.get(tx, ty);
        if (!arr) continue;
        const bx = tx << 8;
        const by = ty << 8;
        const iy0 = Math.max(y0, by);
        const iy1 = Math.min(y1, by + 255);
        const ix0 = Math.max(x0, bx);
        const ix1 = Math.min(x1, bx + 255);
        for (let iy = iy0; iy <= iy1; iy++) {
          const dy = iy + 0.5 - py;
          const dy2 = dy * dy;
          if (dy2 > rN2) continue;
          const row = (iy - by) << 8;
          for (let ix = ix0; ix <= ix1; ix++) {
            const c = arr[row + ix - bx];
            if (c <= s) continue;
            const dx = ix + 0.5 - px;
            const d2 = dx * dx + dy2;
            if (d2 <= rS2) {
              s = c;
              if (c > m) m = c;
              if (s === 5) break outer;
            } else if (c > m && d2 <= rN2) m = c;
          }
        }
      }
    }
    t.sc[i] = s;
    t.nc[i] = m;
  }
}

// ─────────────────────────── regions ───────────────────────────

function prepRegions(geo) {
  return geo.features.map((f) => {
    const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    let minx = Infinity;
    let miny = Infinity;
    let maxx = -Infinity;
    let maxy = -Infinity;
    for (const poly of polys)
      for (const [x, y] of poly[0]) {
        if (x < minx) minx = x;
        if (y < miny) miny = y;
        if (x > maxx) maxx = x;
        if (y > maxy) maxy = y;
      }
    return { id: f.properties.id, polys, bbox: [minx, miny, maxx, maxy] };
  });
}

function inRegion(lon, lat, r) {
  const [a, b, c, d] = r.bbox;
  if (lon < a || lon > c || lat < b || lat > d) return false;
  for (const poly of r.polys) {
    if (!pointInRing(lon, lat, poly[0])) continue;
    let inHole = false;
    for (let h = 1; h < poly.length; h++) if (pointInRing(lon, lat, poly[h])) inHole = true;
    if (!inHole) return true;
  }
  return false;
}

function regionOf(regions, lon, lat, hint) {
  if (hint >= 0 && inRegion(lon, lat, regions[hint])) return hint;
  for (let i = 0; i < regions.length; i++) if (i !== hint && inRegion(lon, lat, regions[i])) return i;
  return -1;
}

/**
 * The shared regions list (TourIndexFile.regions) that every ri / fingerprint / rr regionIdx in every file indexes.
 * A phone keeps the index it loaded for the whole session while it fetches detail files of a newer build, so an index
 * must never point to another region: the previous build's list stays exactly as it was (also a region no tour or
 * section uses any more), and region ids new to this build are appended, sorted among themselves.
 * previous: the replaced index's regions; used: the region ids this build references (any order, duplicates ok).
 */
function regionOrder(previous, used) {
  if (new Set(previous).size !== previous.length) throw new Error('the previous regions list has duplicate ids: fix the index first');
  const known = new Set(previous);
  return [...previous, ...[...new Set(used)].filter((id) => !known.has(id)).sort()];
}

/**
 * Regions list (and names) of the index these outputs replace, read before anything is written: OUT's
 * tours-index.json; for a dev run into a fresh --out the real public/data one, so scratch builds index regions alike.
 * None → empty (a first build). One that does not parse stops the build: guessing a new order would move indexes.
 */
/**
 * The regions list of the committed index (git HEAD), or null without git / a committed index. Phones may hold that
 * index while loading newer files, so its list must stay a prefix of every new one (checked in previousIndex and
 * validate, also with --validate-only). A failed build leaves its own index on disk; HEAD's is the reference.
 */
function committedRegions() {
  const got = committedIndexRegions();
  if (!got && IS_REAL_OUT) log('regions: no committed index in git (HEAD:public/data/tours-index.json), so the committed-order check is skipped');
  return got?.regions ?? null;
}

function committedIndexRegions() {
  try {
    const out = execFileSync('git', ['show', 'HEAD:public/data/tours-index.json'], {
      cwd: ROOT,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const j = JSON.parse(out);
    if (!Array.isArray(j.regions) || !j.regions.every((r) => typeof r === 'string' && r)) return null;
    return { regions: j.regions, regionNames: j.regionNames && typeof j.regionNames === 'object' ? j.regionNames : {} };
  } catch {
    return null;
  }
}

/** First index where `list` leaves `prefix`, or -1 when `prefix` is kept in place. */
function prefixBreak(prefix, list) {
  for (let i = 0; i < prefix.length; i++) if (list?.[i] !== prefix[i]) return i;
  return -1;
}

function previousIndex() {
  const head = committedIndexRegions();
  const committed = head?.regions ?? null;
  if (!head && IS_REAL_OUT) log('regions: no committed index in git (HEAD:public/data/tours-index.json), so the committed-order check is skipped');
  const files = [path.join(OUT, 'tours-index.json')];
  if (!IS_REAL_OUT) files.push(path.join(REAL_OUT, 'tours-index.json'));
  for (const file of files) {
    if (!fs.existsSync(file)) continue;
    let j;
    try {
      j = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      throw new Error(`${file} does not parse (${e.message}): restore it (git checkout) so region indexes keep their order`);
    }
    if (!Array.isArray(j.regions) || j.regions.some((r) => typeof r !== 'string' || !r))
      throw new Error(`${file} has no valid regions list: restore it (git checkout) so region indexes keep their order`);
    const at = committed ? prefixBreak(committed, j.regions) : -1;
    if (at >= 0)
      throw new Error(
        `${file}: its regions list leaves the committed one at index ${at} (${j.regions[at]} instead of ${committed[at]}), ` +
          'probably from a failed build: restore it (git checkout -- public/data src/data) and build again',
      );
    return { file, regions: j.regions, regionNames: j.regionNames && typeof j.regionNames === 'object' ? j.regionNames : {} };
  }
  // No index on disk: keep git HEAD's order (and names), else a first build.
  return head ? { file: 'HEAD:public/data/tours-index.json', regions: head.regions, regionNames: head.regionNames } : { file: null, regions: [], regionNames: {} };
}

/** Size-reduced copy of the micro-regions for the map (5 decimals, DP ≈ 20 m, validity checked). */
function simplifyRegions(geo) {
  let rings = 0;
  let fallbacks = 0;
  const features = geo.features.map((f) => {
    const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    const coords = polys.map((poly) =>
      poly.map((ring) => {
        rings++;
        const proj = projector(ring[0][1]);
        const xy = ring.map(proj);
        let out = null;
        for (const tol of [20, 8]) {
          const idx = dpIndices(xy, tol);
          let r = idx.map((i) => [r5(ring[i][0]), r5(ring[i][1])]);
          r = r.filter((p, i) => i === 0 || p[0] !== r[i - 1][0] || p[1] !== r[i - 1][1]);
          if (r[0][0] !== r[r.length - 1][0] || r[0][1] !== r[r.length - 1][1]) r.push(r[0].slice());
          if (r.length >= 4 && !ringSelfIntersects(r)) {
            out = r;
            break;
          }
        }
        if (!out) {
          fallbacks++;
          out = ring.map(([x, y]) => [r5(x), r5(y)]);
        }
        return out;
      }),
    );
    return { type: 'Feature', properties: { id: f.properties.id }, geometry: { type: 'MultiPolygon', coordinates: coords } };
  });
  return { geo: { type: 'FeatureCollection', features }, rings, fallbacks };
}

// ─────────────────────────── names / labels ───────────────────────────

function cleanTargetName(s) {
  return String(s || '')
    .replace(/\s*\(?\b\d{3,4}(?:[.,]\d)?\s*m\b\)?\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split on a separator regex, ignoring matches inside parentheses. */
function splitOutsideParens(str, re) {
  const masked = str.replace(/\([^()]*\)/g, (m) => '\u0000'.repeat(m.length));
  const out = [];
  let from = 0;
  for (const m of masked.matchAll(new RegExp(re.source, `${re.flags.replace('g', '')}g`))) {
    out.push(str.slice(from, m.index));
    from = m.index + m[0].length;
  }
  out.push(str.slice(from));
  return out;
}

// "Von X …", also after a traverse / loop word ("Traversierung W-E vom X nach Y", "Rundtour … aus dem X", "D'Arolla")
const START_PREFIX =
  /^(?:(?:Überschreitung|Traversierung|Traversée|Traversata|Querung|Rundtour)(?:\s.*?)?\s)?(?:(?:Von|Vom|Ab|Aus|De|Du|Des|Depuis|Da|Dal|Dalla|Dallo|Dai|Dagli|From)\s+|(?:Dall|D)['’]\s*)(.+)$/i;
// Words that end the start place: the rest of the route text describes the way ("über …", "mit Abfahrt nach …").
const PATH_SEP =
  /\s+(?:über|übers|via|par|per|durch|durchs|nach|bis|zum|zur|à|au|aux|sur|ins|in|mit|(?:und|auf) (?:den|dem|der|die|das)|avec|con|a|al|alla|verso)\s+|,\s*|\s+[-–]\s+/i;
// Words that join alternative start places ("Von Maloja oder Sils").
const ALT_SEP = /\s+(?:oder|bzw\.?|resp\.?|und|ou|et|o)\s+/i;
const NOT_A_PLACE = /^(?:Abfahrt|Aufstieg|Descente|Montée|Discesa|Salita)\b/i;
const COMPOUND_TAILS = ['hütte', 'haus', 'hotel', 'biwak', 'bahn', 'station', 'see', 'pass', 'joch', 'lücke', 'tal', 'alp', 'gletscher'];

/**
 * Start place(s) named by the route text: "Von der Kesch-Hütte SAC mit Abfahrt zur …" → ["Kesch-Hütte SAC"],
 * "Von Maloja oder Sils / Segl durch …" → ["Maloja", "Sils / Segl"]. [] when the text names no start.
 */
function startPlacesFrom(route) {
  const m = String(route || '').trim().match(START_PREFIX);
  if (!m) return [];
  const head = splitOutsideParens(m[1], PATH_SEP)[0];
  const alts = splitOutsideParens(head, ALT_SEP)
    .map((x) =>
      x
        .replace(/\s+/g, ' ')
        .replace(/\s*\((?:via|über|durch|par|per)\s[^)]*\)/gi, '') // "Gotthardpass (via Fortünéi …)": the way, not the place
        .replace(/^(?:von der|von dem|von den|von|vom|der|dem|den|de la|de l'|du|des|de|dalla|dal|da)\s+/i, '')
        .replace(/^(?:Norden|Süden|Osten|Westen)\s+aus\s+(?:dem|der|den)\s+/i, '')
        .replace(/\s+(?:und|oder|et|ou|e|o)$/i, '')
        .trim(),
    )
    .filter((x) => x.length >= 2 && !NOT_A_PLACE.test(x));
  // "Finsteraarhorn- oder der Oberaarjochhütte SAC": complete the truncated compound from the next alternative
  for (let i = 0; i + 1 < alts.length; i++) {
    if (!alts[i].endsWith('-')) continue;
    const [word, ...rest] = alts[i + 1].split(' ');
    const tail = COMPOUND_TAILS.filter((x) => word.toLowerCase().endsWith(x)).sort((x, y) => y.length - x.length)[0];
    alts[i] = tail ? [alts[i].slice(0, -1) + tail, ...rest].join(' ') : alts[i].slice(0, -1);
  }
  return alts.map((x) => x.charAt(0).toUpperCase() + x.slice(1));
}

/** Single start label from the route text ('' if none or if it names alternatives — those need a geocode). */
function startLabelFrom(route) {
  const alts = startPlacesFrom(route);
  return alts.length === 1 ? alts[0] : '';
}

/** Geocoder queries for one start place: a lift / ski area in brackets is where the track starts, so it comes first. */
function placeQueries(place) {
  const q = [];
  const lift = place.match(/\((?:Bergstation|Berstation|Station|Skigebiet|Skilift|Sesselbahn|Seilbahn)\s+([^)]+)\)/i);
  if (lift && !/^(?:Luftseilbahn|Seilbahn|Gondelbahn)$/i.test(lift[1].trim())) q.push(lift[1].trim());
  q.push(place.replace(/\s*\([^)]*\)/g, '').trim());
  return q.filter((x, i) => x.length >= 2 && q.indexOf(x) === i);
}

function timeLabel(s) {
  const m = String(s || '').match(/(\d{1,2}):(\d{2})/);
  if (!m) return '';
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!h && !min) return '';
  return min ? `${h}:${String(min).padStart(2, '0')} h` : `${h} h`;
}

const cleanZoneName = (s) =>
  String(s || '')
    .replace(/\s*\(Nr\.[^)]*\)\s*/gi, ' ')
    .replace(/\s*_\s*/g, ' / ')
    .replace(/\s+/g, ' ')
    .trim();

// ─────────────────────────── API lookups ───────────────────────────

function identifyUrl(layer, geometryType, geometry, bbox, returnGeometry) {
  const ext = bbox.map((v) => v.toFixed(5)).join(',');
  return (
    `${URLS.identify}?geometryType=${geometryType}&geometry=${encodeURIComponent(geometry)}&sr=4326` +
    `&layers=all:${layer}&tolerance=0&mapExtent=${ext}&imageDisplay=1000,1000,96` +
    `&returnGeometry=${returnGeometry ? 'true&geometryFormat=geojson' : 'false'}&lang=de`
  );
}

/** Wildlife rest zones crossed by the track (GeoAdmin identify, cached). */
async function wildlifeZones(t) {
  const proj = projector(t.lat[0]);
  const ll = t.lat.map((lat, i) => [t.lon[i], lat]);
  const xy = ll.map(proj);
  let url = '';
  for (let tol = 8; tol < 2000; tol *= 1.6) {
    const idx = dpIndices(xy, tol);
    const pathCoords = idx.map((i) => [r5(ll[i][0]), r5(ll[i][1])]);
    const geom = JSON.stringify({ paths: [pathCoords], spatialReference: { wkid: 4326 } });
    let minx = Infinity;
    let miny = Infinity;
    let maxx = -Infinity;
    let maxy = -Infinity;
    for (const [x, y] of pathCoords) {
      minx = Math.min(minx, x);
      miny = Math.min(miny, y);
      maxx = Math.max(maxx, x);
      maxy = Math.max(maxy, y);
    }
    url = identifyUrl('ch.bafu.wrz-wildruhezonen_portal', 'esriGeometryPolyline', geom, [minx - 0.01, miny - 0.01, maxx + 0.01, maxy + 0.01], false);
    if (url.length < 6000) break;
  }
  const buf = await cachedGet(url, path.join(CACHE, 'wz', `${sha1(url).slice(0, 20)}.json`), { timeoutMs: 45_000 });
  const json = JSON.parse(buf.toString('utf8'));
  if (!Array.isArray(json.results)) throw new Error('identify: no results array');
  const names = [];
  for (const r of json.results) {
    const nm = cleanZoneName(r.attributes?.wrz_name || r.attributes?.label || '');
    if (nm && !names.includes(nm)) names.push(nm);
  }
  return names;
}

/** swissTLMRegio names (peaks, places) around a point, cached. */
async function namesAround(lat, lon, radiusM) {
  const dLat = radiusM / 110_574;
  const dLon = radiusM / (111_320 * Math.cos(lat * RAD));
  const bbox = [lon - dLon, lat - dLat, lon + dLon, lat + dLat];
  const url = identifyUrl('ch.swisstopo.vec200-names-namedlocation', 'esriGeometryEnvelope', bbox.map((v) => v.toFixed(5)).join(','), bbox, true);
  const buf = await cachedGet(url, path.join(CACHE, 'names', `${sha1(url).slice(0, 20)}.json`), { timeoutMs: 45_000 });
  const json = JSON.parse(buf.toString('utf8'));
  return (json.results || [])
    .map((r) => {
      const c = r.geometry?.coordinates;
      const name = String(r.properties?.objname1 || r.properties?.label || '').trim();
      if (!c || !name || name === 'N_A') return null;
      return { name, lon: c[0], lat: c[1], alt: Number(r.properties?.altitude) || null, d: haversineM(lat, lon, c[1], c[0]) };
    })
    .filter(Boolean);
}

const START_NEAR_M = 3000; // a geocoded start place this close to a track end names that end …
const START_CLEAR_M = 1500; // … when the other end is at least this much (and twice as) far away

/** GeoAdmin location search (swissNAMES3D, buildings, stations …), cached → [{ lat, lon }]. */
async function geocode(q) {
  const text = q.replace(/[/\\]+/g, ' ').replace(/\s+/g, ' ').trim(); // the search server answers 503 to a '/'
  const url = `https://api3.geo.admin.ch/rest/services/ech/SearchServer?searchText=${encodeURIComponent(text)}&type=locations&limit=8`;
  const buf = await cachedGet(url, path.join(CACHE, 'geocode', `${sha1(url).slice(0, 20)}.json`), { timeoutMs: 45_000 });
  const json = JSON.parse(buf.toString('utf8'));
  return (json.results || []).map((r) => ({ lat: Number(r.attrs?.lat), lon: Number(r.attrs?.lon) })).filter((r) => Number.isFinite(r.lat) && Number.isFinite(r.lon));
}

/** Which track end (0 = first sample, 1 = last) a set of geocoder hits points to, or null. */
function nearEnd(hits, ends) {
  if (!hits.length) return null;
  const d = ends.map(([la, lo]) => Math.min(...hits.map((h) => haversineM(la, lo, h.lat, h.lon))));
  const k = d[0] <= d[1] ? 0 : 1;
  return d[k] <= START_NEAR_M && d[1 - k] >= Math.max(2 * d[k], d[k] + START_CLEAR_M) ? k : null;
}

/**
 * Geocode the start place(s) of a named route against the two ends of its (not yet oriented) track.
 * Sets t.places = [{ name, end: 0 | 1 | null }] and t.startEnd = the end all located places agree on (else null).
 */
async function locateStart(t) {
  t.places = [];
  t.startEnd = null;
  const route = String(t.row.name_de || t.row.name || t.row.name_en || '').trim();
  const n = t.lat.length;
  const ends = [
    [t.lat[0], t.lon[0]],
    [t.lat[n - 1], t.lon[n - 1]],
  ];
  const loop = haversineM(ends[0][0], ends[0][1], ends[1][0], ends[1][1]) < START_CLEAR_M; // ends coincide: no evidence
  for (const name of startPlacesFrom(route)) {
    let end = null;
    for (const q of loop ? [] : placeQueries(name)) {
      end = nearEnd(await geocode(q), ends);
      if (end !== null) break;
    }
    t.places.push({ name, end });
  }
  const located = [...new Set(t.places.filter((p) => p.end !== null).map((p) => p.end))];
  if (located.length === 1) t.startEnd = located[0];
}

/**
 * Start label after orientation: the start place located at the start of the track; else the place(s) not located
 * anywhere ("Maloja or Sils / Segl" when several); never a place located at the far end; else 'Start'.
 */
function startLabel(places, reversed) {
  const atStart = places.find((p) => p.end !== null && (p.end === 1) === reversed);
  if (atStart) return atStart.name;
  const open = places.filter((p) => p.end === null).map((p) => p.name);
  return open.length ? open.join(' or ') : 'Start';
}

// ─────────────────────────── main build ───────────────────────────

async function loadSources() {
  const src = path.join(CACHE, 'src');
  const zip = path.join(src, 'skitouren_2056.gpkg.zip');
  log('sources: ski route GeoPackage');
  await cachedGet(URLS.gpkg, zip, { timeoutMs: 600_000 });
  const gpkg = path.join(src, 'unz', 'ski_routes_2056.gpkg');
  if (!fs.existsSync(gpkg)) {
    log('  unzipping…');
    execFileSync('unzip', ['-o', '-q', zip, 'ski_routes_2056.gpkg', '-d', path.join(src, 'unz')]);
  }
  log('sources: micro-regions, region names, bulletin, IMIS stations');
  const regionsGeo = JSON.parse(await cachedGet(URLS.regions, path.join(src, 'CH_micro-regions.geojson.json')));
  const eawsNames = JSON.parse(await cachedGet(URLS.regionNamesEn, path.join(src, 'micro-regions_names_en.json')));
  let bulletin = null;
  try {
    bulletin = JSON.parse(await cachedGet(URLS.bulletin, path.join(src, 'bulletin_en.json'), { maxAgeH: 24 * 7, timeoutMs: 120_000 }));
  } catch (e) {
    fail('bulletin', e.message);
  }
  const stations = JSON.parse(await cachedGet(URLS.stations, path.join(src, 'imis_stations.json'), { maxAgeH: 24 * 7 }));
  const measurements = JSON.parse(
    await cachedGet(URLS.measurements, path.join(src, 'imis_measurements.json'), { maxAgeH: 24 * 7, timeoutMs: 120_000 }),
  );
  return { gpkg, regionsGeo, eawsNames, bulletin, stations, measurements };
}

async function readRoutes(gpkgFile) {
  const SQL = await initSqlJs();
  const db = new SQL.Database(fs.readFileSync(gpkgFile));
  const lastChange = db.exec('SELECT last_change FROM gpkg_contents WHERE table_name = "ski_routes_2056"')[0]?.values[0][0] || '';
  const res = db.exec(`
    SELECT fid, geom, name, name_de, name_en, target_name, target_altitude, ascent_altitude, descent_altitude,
           ascent_time_label, difficulty_de, url_sac_de, source
    FROM ski_routes_2056 WHERE discipline = 'ski_tour' ORDER BY fid`); // ski tours only, never snowshoe or summer routes
  db.close();
  const cols = res[0].columns;
  const rows = res[0].values.map((v) => Object.fromEntries(cols.map((c, i) => [c, v[i]])));
  return { rows, dataDate: String(lastChange).slice(0, 10) };
}

/** Track samples (LV95) → t.lv95, t.lat, t.lon. */
function setTrack(t, pts) {
  t.lv95 = pts;
  t.lat = [];
  t.lon = [];
  for (const [E, N] of pts) {
    const [la, lo] = lv95ToWgs84(E, N);
    t.lat.push(la);
    t.lon.push(lo);
  }
}

/**
 * Tours from the GeoPackage rows. Also returns the raw parts of EVERY unnamed row (`unnamedRaw`, before the length
 * filter of unnamed tours): the network sections are built from those that do not end up listed as tours.
 */
function buildGeometry(rows) {
  const tours = [];
  const unnamedRaw = [];
  const chainStats = { multipart: 0, branches: 0, far: 0, droppedKm: 0, gaps: [] };
  for (const row of rows) {
    const named = !!(row.target_name && String(row.target_name).trim());
    if (!named && !WITH_UNNAMED && !WITH_SECTIONS) continue;
    let parts;
    try {
      parts = parseGpkgGeom(row.geom);
    } catch (e) {
      fail(named || WITH_UNNAMED ? 'geometry' : 'section geometry', `fid ${row.fid}: ${e.message}`);
      continue;
    }
    if (!named && WITH_SECTIONS && parts?.length) unnamedRaw.push({ fid: row.fid, parts });
    if (!named && !WITH_UNNAMED) continue;
    if (!parts || !parts.length) {
      if (named) fail('geometry', `fid ${row.fid}: empty geometry`);
      continue;
    }
    const ch = chainParts(parts);
    if (!ch || ch.pts.length < 2) {
      if (named) fail('geometry', `fid ${row.fid}: degenerate line`);
      continue;
    }
    if (parts.length > 1 && named) {
      chainStats.multipart++;
      chainStats.branches += ch.info.branches;
      chainStats.far += ch.info.far;
      chainStats.droppedKm += ch.info.droppedM / 1000;
      chainStats.gaps.push(...ch.info.gaps);
    }
    const geomLen = lineLen(ch.pts);
    if (!named && geomLen < UNNAMED_MIN_LEN_M) continue;
    if (geomLen < 150) {
      fail('geometry', `fid ${row.fid}: too short (${Math.round(geomLen)} m)`);
      continue;
    }
    const t = { fid: row.fid, id: `st-${row.fid}`, named, row, branches: ch.branches };
    setTrack(t, resample(ch.pts, STEP_M).pts);
    if (t.lat.some((v) => v < 45.3 || v > 48.3) || t.lon.some((v) => v < 5.3 || v > 11.2)) {
      fail('geometry', `fid ${row.fid}: outside the Alps bbox`);
      continue;
    }
    tours.push(t);
  }
  return { tours, unnamedRaw, chainStats };
}

const SPUR_MIN_RISE_M = 50;

/**
 * Y-shaped SAC routes: a branch that chainParts() could not chain and whose highest point is clearly higher than the
 * whole track and nearer the target altitude (no target: ≥ 100 m higher) leads to the summit — attach it (withSpur;
 * only up to that point if it runs far down again beyond it) and rebuild the track. Returns { rise } or null.
 */
function attachSummitSpur(t) {
  if (!t.branches?.length) return null;
  const hi = Math.max(...t.el);
  const T = Number(t.row.target_altitude) || 0;
  const zAt = ([E, N]) => {
    const [la, lo] = lv95ToWgs84(E, N);
    const [px, py] = lonLatToPixel(lo, la, DEM_Z);
    return demBilinear(px, py);
  };
  let best = null;
  for (const br of t.branches) {
    const zs = br.map(zAt);
    const k = argMax(zs);
    const z = zs[k];
    const ok = T ? z - hi >= SPUR_MIN_RISE_M && Math.abs(z - T) + SPUR_MIN_RISE_M <= Math.abs(hi - T) : z - hi >= 100;
    // the whole branch, unless it runs far down again beyond its top (a loop or a descent into another valley)
    const spur = zs[zs.length - 1] >= z - 100 ? br : br.slice(0, k + 1);
    if (ok && (!best || (T ? Math.abs(z - T) < Math.abs(best.z - T) : z > best.z))) best = { spur, z };
  }
  if (!best || best.spur.length < 2) return null;
  setTrack(t, withSpur(t.lv95, best.spur, STEP_M));
  return { rise: Math.round(best.z - hi) };
}

/** Morton order of the track midpoint → tile cache locality. */
function spatialSort(tours) {
  const key = (t) => {
    const m = Math.floor(t.lat.length / 2);
    const [px, py] = lonLatToPixel(t.lon[m], t.lat[m], 10);
    let x = Math.floor(px / 64);
    let y = Math.floor(py / 64);
    let k = 0;
    for (let b = 0; b < 16; b++) k += (((x >> b) & 1) << (2 * b)) + (((y >> b) & 1) << (2 * b + 1));
    return k;
  };
  for (const t of tours) t._k = key(t);
  tours.sort((a, b) => a._k - b._k);
}

/** Reverses every per-sample array, and a section's fids (chain order), so they follow the track direction. */
function reverseTour(t) {
  for (const k of ['lat', 'lon', 'lv95', 'el', 'asp', 'aspRaw', 'demSlope', 'ri', 'fids']) if (t[k]) t[k].reverse();
}

function demGain(el) {
  let g = 0;
  let ref = el[0];
  for (const e of el) {
    if (e > ref + 10) {
      g += e - ref;
      ref = e;
    } else if (e < ref - 10) ref = e;
  }
  return g;
}

function argMax(a) {
  let k = 0;
  for (let i = 1; i < a.length; i++) if (a[i] > a[k]) k = i;
  return k;
}

/**
 * Inner tops: samples that are the highest within ±PEAK_WINDOW samples (≈ ±300 m of track) and stand at least
 * PEAK_PROM_M above the higher of their two cols (the lowest point on each side before higher ground or the track
 * end). The prominence test drops DEM bumps on a long descent.
 */
const PEAK_WINDOW = 10;
const PEAK_PROM_M = 40;
function innerPeaks(el) {
  const out = [];
  const col = (i, step) => {
    let lo = el[i];
    for (let j = i + step; j >= 0 && j < el.length && el[j] <= el[i]; j += step) lo = Math.min(lo, el[j]);
    return lo;
  };
  for (let i = 1; i < el.length - 1; i++) {
    let top = true;
    for (let j = Math.max(0, i - PEAK_WINDOW); j <= Math.min(el.length - 1, i + PEAK_WINDOW) && top; j++) if (el[j] > el[i]) top = false;
    if (top && el[i] - Math.max(col(i, -1), col(i, 1)) >= PEAK_PROM_M) out.push(i);
  }
  return out;
}

const END_MATCH_M = 100; // a track end this close to target_altitude is the goal …
const END_CLEAR_M = 150; // … when the other end is at least this much farther from it
const SIDE_MARGIN_M = 100; // inner summit: SAC ascent/descent must fit one side better by this much

/**
 * False when target_altitude contradicts the track: it sits at the bottom of a route that climbs the whole relief
 * and comes back the same way (Pfaffe st-547: target 695.9 m, track 699–1908 m, ascent = descent = 1240 m).
 */
function targetPlausible(el, target, asc, desc) {
  if (!(target > 0)) return false;
  const n = el.length;
  const lo = Math.min(...el);
  const hi = Math.max(...el);
  const lowEnd = Math.min(el[0], el[n - 1]);
  const highEnd = Math.max(el[0], el[n - 1]);
  const atBottom = Math.abs(lowEnd - target) <= END_MATCH_M && lowEnd - lo <= 50 && hi - highEnd <= 50 && hi - lo >= 300;
  const roundTrip = asc > 0 && Math.abs(asc - (desc > 0 ? desc : asc)) <= 0.15 * asc && asc >= 0.8 * (hi - lo);
  return !(atBottom && roundTrip);
}

/**
 * Orientation (sample 0 = start) and summit index of a chained track. The goal is, in this order:
 *  - an inner top (see innerPeaks) that fits the target better than both ends, else the end within END_MATCH_M of
 *    target_altitude when the other end is clearly farther (a hut reached from a lift station above it ends at the
 *    LOW end), else an inner top that fits the target better than the end opposite the geocoded start place;
 *  - without a clear target: the highest inner point when it towers > 100 m over both ends, else the end opposite the
 *    geocoded start place (startEnd: 0 | 1 | null), else the high end.
 * With an inner summit the start is the end named by the start place, else the side whose DEM climb clearly fits the
 * SAC ascent metres (descent metres when there is no ascent figure), else the low end.
 * el: elevations in chained order. Returns { reverse, si (after reversing), why, targetOk }.
 */
function orientTrack({ el, target = 0, asc = 0, desc = 0, startEnd = null }) {
  const last = el.length - 1;
  const iMax = argMax(el);
  const inner = iMax !== 0 && iMax !== last;
  const targetOk = targetPlausible(el, target, asc, desc);
  const T = targetOk ? target : 0;
  const lowFirst = el[0] <= el[last];
  let goal = null;
  let why = '';
  if (T) {
    const d0 = Math.abs(el[0] - T);
    const d1 = Math.abs(el[last] - T);
    // inner summit: the highest inner top, or a lower one that fits the target far better (a pass on a traverse that
    // starts at Jungfraujoch, a summit crossed on the way down to the valley)
    const peaks = innerPeaks(el);
    let top = peaks.length ? peaks.reduce((a, p) => (el[p] > el[a] ? p : a)) : -1;
    for (const p of peaks) if (Math.abs(el[p] - T) + 100 < Math.abs(el[top] - T)) top = p;
    const dTop = top >= 0 ? Math.abs(el[top] - T) : Infinity;
    if (dTop + 50 < Math.min(d0, d1)) [goal, why] = [top, 'target: inner summit'];
    else if (Math.min(d0, d1) <= END_MATCH_M && Math.abs(d0 - d1) >= END_CLEAR_M) [goal, why] = [d0 < d1 ? 0 : last, 'target: end'];
    // the start place's end is not the goal (Blauberg st-2180 from the Gemsstock lift: the top station is nearer the
    // target altitude than the summit shoulder the track crosses)
    else if (startEnd !== null && dTop + 50 < (startEnd === 0 ? d1 : d0)) [goal, why] = [top, 'target: inner summit'];
  } else if (inner && el[iMax] - Math.max(el[0], el[last]) > 100) [goal, why] = [iMax, 'inner peak'];
  if (goal === null) {
    if (startEnd !== null) [goal, why] = [startEnd === 0 ? last : 0, 'start place'];
    else if (T) [goal, why] = [Math.abs(el[0] - T) < Math.abs(el[last] - T) ? 0 : last, 'target: nearest end'];
    else [goal, why] = [lowFirst ? last : 0, 'high end'];
  }
  let startAtLast;
  if (goal === 0 || goal === last) startAtLast = goal === 0;
  else if (startEnd !== null) [startAtLast, why] = [startEnd === 1, `${why}, start place`];
  else {
    // SAC ascent metres ≈ DEM climb from the start. Descent metres only for descent variants without an ascent
    // figure: next to the ascent they often describe another start (Tête Blanche st-258: from the Schönbielhütte
    // in the middle of the track) and would outvote it.
    const gA = demGain(el.slice(0, goal + 1)); // climb when starting at sample 0
    const gB = demGain(el.slice(goal).reverse()); // climb when starting at the last sample
    const ref = asc > 0 ? asc : desc;
    const [fitA, fitB] = asc > 0 ? [gA, gB] : [gB, gA];
    const sA = Math.abs(fitA - ref);
    const sB = Math.abs(fitB - ref);
    if (ref > 0 && Math.abs(sA - sB) >= SIDE_MARGIN_M) [startAtLast, why] = [sB < sA, `${why}, SAC ascent`];
    else [startAtLast, why] = [!lowFirst, `${why}, low end first`];
  }
  return { reverse: startAtLast, si: startAtLast ? last - goal : goal, why, targetOk };
}

const TARGET_CONTRADICTS_M = 300;

/**
 * Summit elevation shown for the tour: the SAC target altitude, unless it is implausible or lies more than
 * TARGET_CONTRADICTS_M below the summit sample (then the track's own elevation). A target far ABOVE the track is kept:
 * the source geometry stops short of the summit, but the summit elevation is still right.
 */
function summitElevation(target, targetOk, elSummit) {
  if (!(target > 0)) return { el: Math.round(elSummit), replaced: false };
  if (!targetOk || target < elSummit - TARGET_CONTRADICTS_M) return { el: Math.round(elSummit), replaced: true };
  return { el: Math.round(target), replaced: false };
}

/**
 * TourIndexEntry.rr: every SLF region the track crosses as flat groups [regionIdx, minBand, maxBand] (100 m bands of
 * the samples inside that region), sorted by regionIdx. Same as risk.ts regionRangesFromDetail() on the detail file.
 */
function regionRanges(ri, el) {
  const ranges = new Map();
  for (let i = 0; i < ri.length; i++) {
    if (!(ri[i] >= 0)) continue;
    const band = Math.floor(el[i] / 100);
    const r = ranges.get(ri[i]);
    if (!r) ranges.set(ri[i], [band, band]);
    else {
      r[0] = Math.min(r[0], band);
      r[1] = Math.max(r[1], band);
    }
  }
  const out = [];
  for (const idx of [...ranges.keys()].sort((a, b) => a - b)) out.push(idx, ...ranges.get(idx));
  return out;
}

function pickStations(t, hsStations) {
  const target = t.lo + 0.75 * (t.hi - t.lo); // middle of the upper half of the route
  const c = [];
  for (const s of hsStations) {
    const d = haversineM(t.lat[t.si], t.lon[t.si], s.lat, s.lon) / 1000;
    if (d > STATION_MAX_KM) continue;
    // +1 km per 200 m of elevation difference beyond 300 m → similar-elevation stations win when distances are close
    c.push({ code: s.code, d, score: d + Math.max(0, Math.abs(s.elevation - target) - 300) / 200 });
  }
  c.sort((a, b) => a.score - b.score);
  return c
    .slice(0, 3)
    .sort((a, b) => a.d - b.d)
    .map((x) => x.code);
}

function fingerprint(t, regionIdxMap) {
  const n = t.lat.length;
  const groups = new Map();
  for (let i = 0; i < n; i++) {
    if (t.nc[i] < 1) continue;
    const prev = i > 0 ? t.d[i] - t.d[i - 1] : 0;
    const next = i < n - 1 ? t.d[i + 1] - t.d[i] : 0;
    const w = (prev + next) / 2;
    const ri = t.ri[i] >= 0 ? regionIdxMap.get(t.ri[i]) : -1;
    const key = [ri, Math.floor(t.el[i] / 100), t.asp[i], t.sc[i], t.nc[i]];
    const k = key.join(',');
    const g = groups.get(k);
    if (g) g.m += w;
    else groups.set(k, { key, m: w });
  }
  const list = [...groups.values()].filter((g) => Math.round(g.m) >= 1);
  list.sort((a, b) => {
    for (let j = 0; j < 5; j++) if (a.key[j] !== b.key[j]) return a.key[j] - b.key[j];
    return 0;
  });
  const f = [];
  for (const g of list) f.push(...g.key, Math.round(g.m));
  return f;
}

/**
 * Orientation (sample 0 = start, see orientTrack), summit index si, cumulative distance d, SLF region per sample ri,
 * lo / hi, and the summit region rgi (fallback: the nearest sample with a region within 1 km of track). The same step
 * for tours and network sections (no target, start place or SAC figures: low end → high end or inner peak).
 * tally(key) counts decisions for the report. Returns orientTrack's result.
 */
function orientAndLocate(t, regions, tally = () => {}) {
  const n = t.el.length;
  const o = orientTrack({
    el: t.el,
    target: Number(t.row.target_altitude) || 0,
    asc: Number(t.row.ascent_altitude) || 0,
    desc: Number(t.row.descent_altitude) || 0,
    startEnd: t.startEnd ?? null,
  });
  if (o.reverse) {
    reverseTour(t);
    tally('reversed');
  }
  // a summit on an out-and-back spur is passed twice: the ascent reaches it the first time
  t.si = t.lv95.findIndex((p) => p[0] === t.lv95[o.si][0] && p[1] === t.lv95[o.si][1]);
  t.reversed = o.reverse;
  t.targetOk = o.targetOk;
  if (t.si !== n - 1) tally('summitInsideTrack');
  if (t.el[0] > t.el[t.si]) tally('startAboveSummit');
  t.d = t.lv95.map((p, i) => (i ? Math.hypot(p[0] - t.lv95[i - 1][0], p[1] - t.lv95[i - 1][1]) : 0));
  for (let i = 1; i < n; i++) t.d[i] += t.d[i - 1];
  let hint = -1;
  t.ri = t.lat.map((la, i) => (hint = regionOf(regions, t.lon[i], la, hint)));
  t.lo = Math.min(...t.el);
  t.hi = Math.max(...t.el);
  const si = t.si;
  // summit region (fallback: nearest sample on the track with a region within 1 km)
  let rgi = t.ri[si];
  if (rgi < 0) {
    for (let k = 1; k < n && rgi < 0; k++) {
      for (const j of [si - k, si + k]) {
        if (j >= 0 && j < n && t.ri[j] >= 0 && Math.abs(t.d[j] - t.d[si]) <= 1000) {
          rgi = t.ri[j];
          break;
        }
      }
      if (Math.abs(t.d[Math.max(0, si - k)] - t.d[si]) > 1000 && Math.abs(t.d[Math.min(n - 1, si + k)] - t.d[si]) > 1000) break;
    }
    if (rgi >= 0) tally('summitRegionFallback');
  }
  t.rgi = rgi;
  return o;
}

/** (E, N) → true when a sample of these tracks (t.lv95, LV95 metres) lies closer than radiusM (≤ 100 m grid cell). */
function nearTracks(tracks, radiusM) {
  const grid = new Map();
  const cellKey = (E, N) => `${Math.floor(E / 100)},${Math.floor(N / 100)}`;
  for (const t of tracks)
    for (const [E, N] of t.lv95) {
      const k = cellKey(E, N);
      if (!grid.has(k)) grid.set(k, []);
      grid.get(k).push([E, N]);
    }
  const r2 = radiusM * radiusM;
  return (E, N) => {
    const cx = Math.floor(E / 100);
    const cy = Math.floor(N / 100);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++) for (const [x, y] of grid.get(`${cx + dx},${cy + dy}`) || []) if ((x - E) ** 2 + (y - N) ** 2 < r2) return true;
    return false;
  };
}

/**
 * Name of a network section, without any lookup: "Route near <nearest SAC summit within maxM of its top>", else
 * "Ski route section". summits: [{ lat, lon, n }] (the target names of the SAC routes); the first wins a tie.
 */
function sectionName(lat, lon, summits, maxM = SECTION_NAME_M) {
  let best = null;
  for (const s of summits) {
    if (!s.n) continue;
    const d = haversineM(lat, lon, s.lat, s.lon);
    if (d <= maxM && (!best || d < best.d)) best = { d, n: s.n };
  }
  return best ? `Route near ${best.n}` : 'Ski route section';
}

/**
 * Network sections (sn-<smallest fid>): the unnamed GeoPackage lines that are not listed as tours, chained through
 * their shared ends (chainNetwork), then kept when ≥ SECTION_MIN_LEN_M long, inside the SLF regions (same rule as
 * unnamed tours: ≥ half of the samples and the top) and not already shown by an index tour (< SECTION_MAX_COVERED of
 * the samples within SECTION_COVER_M of any tour's track). They go through the same terrain steps as tours (DEM,
 * orientation, regions, slope classes, aspect, wildlife zones, stations); a section that fails any of them is
 * dropped and counted. tours: ALL final tours of a full build, also in a partial run (which lines are tours, their
 * tracks cover lines, their SAC summits name the sections); --only / --limit pick among the chains that pass the
 * cheap filters (length, regions, coverage), so a chosen section comes out as in a full build.
 * Returns { sections, stats }; stats.fids: the swisstopo fids of each kept section, in track direction.
 */
async function buildSections({ unnamedRaw, tours, regions, hsStations }) {
  const drop = { short: 0, region: 0, covered: 0, dem: 0, summitRegion: 0, slope: 0, wildlife: 0 };
  const st = { unnamedRows: unnamedRaw.length, multiPartRows: unnamedRaw.filter((r) => r.parts.length > 1).length, listedAsTours: 0, candidates: 0, tiny: 0, chains: 0, closedChains: 0, dropped: drop, kept: 0, km: 0, orientation: {}, counts: {}, fids: {} };
  const tally = (k) => (st.counts[k] = (st.counts[k] || 0) + 1); // never in the tours' counts
  const asTour = new Set(tours.filter((t) => !t.named).map((t) => t.fid));
  const features = [];
  for (const { fid, parts } of unnamedRaw) {
    if (asTour.has(fid)) {
      st.listedAsTours++;
      continue;
    }
    st.candidates++;
    for (const p of parts) {
      const q = dedupe(p);
      if (q.length >= 2 && lineLen(q) > 1) features.push({ fid, pts: q });
    }
  }
  const { chains, tiny } = chainNetwork(features, SECTION_SNAP_M);
  st.tiny = tiny.length;
  st.chains = chains.length;
  st.closedChains = chains.filter((c) => c.closed).length;

  let list = [];
  const taken = new Set(); // a multi-part row split over two chains: the id (smallest fid) must stay unique
  for (const c of chains) {
    if (lineLen(c.pts) < SECTION_MIN_LEN_M) {
      drop.short++;
      continue;
    }
    const fid = Math.min(...c.fids);
    if (taken.has(fid)) {
      fail('section id', `sn-${fid}: a second chain with the same smallest fid (multi-part row) dropped`);
      drop.duplicateId = (drop.duplicateId || 0) + 1;
      continue;
    }
    taken.add(fid);
    const s = { fid, id: `sn-${fid}`, named: false, section: true, fids: c.fids.slice(), row: {}, branches: [] };
    setTrack(s, resample(c.pts, STEP_M).pts);
    list.push(s);
  }
  list.sort((a, b) => a.fid - b.fid);

  // inside the SLF regions (≥ half of the samples; the top is checked once it is known), not shown by a tour
  const nearTour = nearTracks(tours, SECTION_COVER_M);
  list = list.filter((s) => {
    let hint = -1;
    const inside = s.lat.filter((la, i) => (hint = regionOf(regions, s.lon[i], la, hint)) >= 0).length;
    if (inside < s.lat.length * 0.5) return drop.region++, false;
    if (s.lv95.filter(([E, N]) => nearTour(E, N)).length >= SECTION_MAX_COVERED * s.lv95.length) return drop.covered++, false;
    return true;
  });
  log(`sections: ${list.length} of ${st.chains} chains left for terrain (dropped: < ${SECTION_MIN_LEN_M} m ${drop.short}, outside regions ${drop.region}, shown by a tour ${drop.covered})`);
  if (ONLY) list = list.filter((s) => ONLY.has(s.id));
  else if (LIMIT) list = list.slice(0, Math.ceil(LIMIT / 4));
  if (ONLY || LIMIT) log(`sections: partial run, ${list.length} of them processed`);
  spatialSort(list);

  // DEM → orientation, regions, top
  const demKeys = new Set();
  for (const s of list) for (let i = 0; i < s.lat.length; i++) demTileKeys(s.lat[i], s.lon[i], demKeys);
  await dem.download(demKeys, 'DEM tiles z12 (sections)');
  list = list.filter((s) => {
    try {
      terrainDem(s);
      return true;
    } catch (e) {
      fail('section dem', `${s.id}: ${e.message}`);
      drop.dem++;
      return false;
    }
  });
  for (const s of list) {
    const o = orientAndLocate(s, regions);
    st.orientation[o.why] = (st.orientation[o.why] || 0) + 1;
  }
  list = list.filter((s) => {
    if (s.rgi < 0 || s.ri.filter((r) => r >= 0).length < s.ri.length * 0.5) return drop.summitRegion++, false;
    return true;
  });

  // slope classes, aspect
  const slopeKeys = new Set();
  for (const s of list) for (let i = 0; i < s.lat.length; i++) slopeTileKeys(s.lat[i], s.lon[i], slopeKeys);
  await slopeOpened.download(slopeKeys, 'slope tiles z14 (sections)'); // also recomputes opened tiles next to new ones
  list = list.filter((s) => {
    try {
      terrainSlope(s);
      terrainAspect(s, tally);
      return true;
    } catch (e) {
      fail('section slope', `${s.id}: ${e.message}`);
      drop.slope++;
      return false;
    }
  });

  // names (no lookups): the nearest SAC summit
  const summits = tours
    .filter((t) => t.named)
    .sort((a, b) => a.fid - b.fid)
    .map((t) => ({ lat: t.lat[t.si], lon: t.lon[t.si], n: cleanTargetName(t.row.target_name) }));
  for (const s of list) s.name = sectionName(s.lat[s.si], s.lon[s.si], summits);

  // wildlife rest zones: a section whose lookup fails is dropped (an empty list would claim it crosses none)
  await runPool(
    list,
    API_CONCURRENCY,
    async (s) => {
      try {
        s.wz = await wildlifeZones(s);
      } catch (e) {
        if (e instanceof BudgetError) throw e;
        fail('section wildlife', `${s.id}: ${e.message}`);
        s.wz = null;
      }
    },
    'wildlife zones (sections)',
  );
  list = list.filter((s) => Array.isArray(s.wz) || (drop.wildlife++, false));

  for (const s of list) s.stations = pickStations(s, hsStations);
  list.sort((a, b) => a.fid - b.fid);
  st.kept = list.length;
  st.km = Math.round(list.reduce((a, s) => a + s.d[s.d.length - 1], 0) / 100) / 10;
  for (const s of list) st.fids[s.id] = s.fids;
  log(`sections: ${st.kept} kept, ${st.km} km (dropped after terrain: DEM ${drop.dem}, top outside regions ${drop.summitRegion}, slope ${drop.slope}, wildlife lookup ${drop.wildlife})`);
  return { sections: list, stats: st };
}

async function build() {
  const prev = previousIndex(); // before anything is written: the region order to keep
  log(
    prev.file
      ? `regions: keeping the order of ${prev.regions.length} regions from ${prev.file.startsWith('HEAD:') ? prev.file : path.relative(ROOT, prev.file)}`
      : 'regions: no previous index, new order',
  );
  const src = await loadSources();
  const regions = prepRegions(src.regionsGeo);
  log(`regions: ${regions.length} micro-regions`);

  // region names: live bulletin first, EAWS names file as fallback
  const regionNamesAll = {};
  if (src.bulletin?.bulletins)
    for (const b of src.bulletin.bulletins) for (const r of b.regions || []) if (r.regionID && r.name) regionNamesAll[r.regionID] = r.name;
  let namesFromEaws = 0;
  for (const r of regions)
    if (!regionNamesAll[r.id] && src.eawsNames[r.id]) {
      regionNamesAll[r.id] = src.eawsNames[r.id];
      namesFromEaws++;
    }
  stats.counts.regionNamesFromBulletin = Object.keys(regionNamesAll).length - namesFromEaws;
  stats.counts.regionNamesFromEaws = namesFromEaws;

  // HS-reporting IMIS stations
  const hsCodes = new Set(src.measurements.filter((m) => m.HS != null).map((m) => m.station_code));
  const hsStations = src.stations.filter(
    (s) => s.lat && s.lon && (hsCodes.has(s.code) || s.type === 'SNOW_FLAT' || s.type === 'SNOW_SLOPE'),
  );
  log(`stations: ${src.stations.length} IMIS, ${hsStations.length} with snow depth (HS)`);

  // ── geometry
  const { rows, dataDate } = await readRoutes(src.gpkg);
  log(`routes: ${rows.length} features in GeoPackage (data ${dataDate})`);
  // A partial run (--only / --limit) still takes every stage that decides WHICH tours exist (DEM, summit spurs, start
  // places, orientation, the unnamed-tour filters and names) on all routes: which unnamed lines are tours, what
  // covers a section and what names it must be those of a full build. Only the steps after that are limited.
  let { tours, unnamedRaw, chainStats } = buildGeometry(rows);
  log(
    `geometry: ${tours.filter((t) => t.named).length} SAC routes + ${tours.filter((t) => !t.named).length} unnamed candidates ≥ ${UNNAMED_MIN_LEN_M} m` +
      ` · multi-part SAC routes ${chainStats.multipart} (branches ${chainStats.branches}, far parts dropped ${chainStats.far})`,
  );
  spatialSort(tours);

  // ── DEM (branch points too: a branch may turn out to be the summit spur)
  const demKeys = new Set();
  for (const t of tours) {
    for (let i = 0; i < t.lat.length; i++) demTileKeys(t.lat[i], t.lon[i], demKeys);
    for (const br of t.branches) for (const [E, N] of br) demTileKeys(...lv95ToWgs84(E, N), demKeys);
  }
  await dem.download(demKeys, 'DEM tiles z12');
  log('terrain: elevation…');
  chainStats.spurs = [];
  for (const t of tours) {
    try {
      terrainDem(t);
      const spur = attachSummitSpur(t);
      if (spur) {
        chainStats.spurs.push(`${t.id} +${spur.rise} m`);
        terrainDem(t);
      }
    } catch (e) {
      fail('dem', `${t.id}: ${e.message}`);
      t.bad = true;
    }
  }
  tours = tours.filter((t) => !t.bad);
  log(`summit spurs attached: ${chainStats.spurs.length}${chainStats.spurs.length ? ` (e.g. ${chainStats.spurs.slice(0, 5).join(', ')})` : ''}`);

  // ── start places (geocoded against the track ends → orientation evidence + start label)
  await runPool(
    tours.filter((t) => t.named),
    API_CONCURRENCY,
    async (t) => {
      try {
        await locateStart(t);
      } catch (e) {
        if (e instanceof BudgetError) throw e;
        fail('geocode', `${t.id}: ${e.message}`);
        t.places = startPlacesFrom(String(t.row.name_de || t.row.name || '')).map((name) => ({ name, end: null }));
        t.startEnd = null;
      }
    },
    'geocode start places',
  );

  // ── orientation, regions, summit
  log('orientation, regions, summit…');
  stats.orientation = {};
  stats.summitElReplaced = [];
  for (const t of tours) {
    const o = orientAndLocate(t, regions, count);
    stats.orientation[o.why] = (stats.orientation[o.why] || 0) + 1;
  }

  // ── unnamed segments: keep real, non-duplicate tours inside the SLF regions
  if (WITH_UNNAMED) {
    const nearNamed = nearTracks(tours.filter((t) => t.named), 60);
    const before = tours.filter((t) => !t.named).length;
    const why = { relief: 0, region: 0, overlap: 0 };
    tours = tours.filter((t) => {
      if (t.named) return true;
      if (t.hi - t.lo < UNNAMED_MIN_RELIEF_M) return why.relief++, false;
      if (t.rgi < 0 || t.ri.filter((r) => r >= 0).length < t.ri.length * 0.5) return why.region++, false;
      const ov = t.lv95.filter(([E, N]) => nearNamed(E, N)).length / t.lv95.length;
      if (ov >= UNNAMED_MAX_OVERLAP) return why.overlap++, false;
      return true;
    });
    const kept = tours.filter((t) => !t.named).length;
    log(`unnamed: ${kept}/${before} kept (dropped: relief<${UNNAMED_MIN_RELIEF_M} m ${why.relief}, outside regions ${why.region}, duplicates of SAC routes ${why.overlap})`);
    stats.counts.unnamedCandidates = before;
    stats.counts.unnamedDropped = why;
  }

  // ── names for unnamed tours
  if (WITH_UNNAMED) {
    const namedSummits = tours.filter((t) => t.named).map((t) => ({ lat: t.lat[t.si], lon: t.lon[t.si], el: Number(t.row.target_altitude) || t.el[t.si], n: cleanTargetName(t.row.target_name) }));
    const unnamed = tours.filter((t) => !t.named);
    await runPool(
      unnamed,
      API_CONCURRENCY,
      async (t) => {
        const sLat = t.lat[t.si];
        const sLon = t.lon[t.si];
        const sEl = t.el[t.si];
        let best = null;
        for (const s of namedSummits) {
          const d = haversineM(sLat, sLon, s.lat, s.lon);
          if (d < 300 && Math.abs(s.el - sEl) < 150 && (!best || d < best.d)) best = { d, name: s.n };
        }
        if (best) t.gname = best.name;
        else {
          const around = await namesAround(sLat, sLon, 1500);
          const peaks = around.filter((x) => x.alt && Math.abs(x.alt - sEl) < 300).sort((a, b) => a.d - b.d);
          if (peaks.length) t.gname = peaks[0].name;
        }
        // start place: nearest name whose altitude fits the start (villages, huts, passes — not a peak above it)
        const startNames = (await namesAround(t.lat[0], t.lon[0], 2500))
          .filter((x) => !x.alt || x.alt - t.el[0] < 500)
          .sort((a, b) => a.d - b.d);
        if (startNames.length && startNames[0].name !== t.gname) t.gstart = startNames[0].name;
      },
      'geocode unnamed',
    );
    const before = tours.length;
    tours = tours.filter((t) => t.named || t.gname);
    stats.counts.unnamedNoName = before - tours.length;
  }

  // ── partial runs: from here on only the chosen tours (the full list still decides the sections below)
  const allTours = tours;
  if (ONLY) tours = tours.filter((t) => ONLY.has(t.id));
  else if (LIMIT) {
    const byFid = [...tours].sort((a, b) => a.fid - b.fid);
    tours = [...byFid.filter((t) => t.named).slice(0, LIMIT), ...byFid.filter((t) => !t.named).slice(0, Math.ceil(LIMIT / 4))];
    spatialSort(tours);
  }
  if (ONLY || LIMIT) log(`partial run: ${tours.length} of ${allTours.length} tours processed`);

  // ── slope classes
  const slopeKeys = new Set();
  for (const t of tours) for (let i = 0; i < t.lat.length; i++) slopeTileKeys(t.lat[i], t.lon[i], slopeKeys);
  await slopeOpened.download(slopeKeys, 'slope tiles z14');
  log('terrain: slope classes, aspect…');
  for (const t of tours) {
    try {
      terrainSlope(t);
      terrainAspect(t);
    } catch (e) {
      fail('slope', `${t.id}: ${e.message}`);
      t.bad = true;
    }
  }
  if (tours.some((t) => t.bad)) throw new Error('slope stage failed for some tours (see failures) — re-run');
  log(`  decoded tiles: DEM ${dem.decoded}, slope ${slope.decoded} (opening radius ${OPEN_RADIUS_PX} px, aspect smoothing ±${ASPECT_SMOOTH})`);

  // ── wildlife rest zones
  let wzFail = 0;
  await runPool(
    tours,
    API_CONCURRENCY,
    async (t) => {
      try {
        t.wz = await wildlifeZones(t);
      } catch (e) {
        if (e instanceof BudgetError) throw e;
        wzFail++;
        fail('wildlife', `${t.id}: ${e.message}`);
        t.wz = [];
      }
    },
    'wildlife zones',
  );
  stats.counts.wildlifeFailures = wzFail;

  // ── stations
  for (const t of tours) t.stations = pickStations(t, hsStations);

  // ── network sections (needs the final tours, all of them also in a partial run: which unnamed lines are tours,
  // their tracks cover lines, their summits name them)
  let sections = [];
  let sectionFids = {};
  stats.sections = null;
  if (WITH_SECTIONS) {
    const sec = await buildSections({ unnamedRaw, tours: allTours, regions, hsStations });
    sections = sec.sections;
    const { fids, ...rest } = sec.stats;
    sectionFids = fids; // written to their own record (sections-fids.json), not into the report
    stats.sections = rest;
  }

  // ── assemble
  tours.sort((a, b) => a.fid - b.fid);
  // one regions list for the tours AND the sections: every ri / regionIdx in every file indexes it. Indexes never
  // move (regionOrder): the previous build's list as it was, then the regions new to this build.
  const usedRegions = new Set();
  for (const t of [...tours, ...sections]) {
    for (const r of t.ri) if (r >= 0) usedRegions.add(r);
    if (t.rgi >= 0) usedRegions.add(t.rgi);
  }
  const regionList = regionOrder(prev.regions, [...usedRegions].map((i) => regions[i].id));
  const regionIdxMap = new Map([...usedRegions].map((i) => [i, regionList.indexOf(regions[i].id)]));
  const appendedRegions = regionList.slice(prev.regions.length);
  log(`regions list: ${regionList.length} (${prev.regions.length} kept in place${appendedRegions.length ? `, appended ${appendedRegions.join(' ')}` : ''})`);
  // names: the current ones (bulletin, EAWS), and the previous build's for a listed region that has none any more
  const regionNames = { ...regionNamesAll };
  for (const id of regionList) if (!regionNames[id] && prev.regionNames[id]) regionNames[id] = prev.regionNames[id];

  const index = [];
  const details = [];
  for (const t of tours) {
    const row = t.row;
    const n = t.lat.length;
    const target = Number(row.target_altitude) || 0;
    const name = t.named ? cleanTargetName(row.target_name) : t.gname;
    const route = t.named ? String(row.name_de || row.name || row.name_en || '').trim() : t.gstart ? `Von ${t.gstart}` : '';
    const se = summitElevation(target, t.targetOk, t.el[t.si]);
    if (se.replaced) stats.summitElReplaced.push(`${t.id} ${Math.round(target)}→${se.el} m`);
    const summitEl = se.el;
    const gain = Number(row.ascent_altitude) > 0 ? Math.round(Number(row.ascent_altitude)) : Math.round(demGain(t.el.slice(0, t.si + 1)) / 10) * 10;
    const elInt = t.el.map((x) => Math.round(x));
    const sc = t.sc;
    const nc = t.nc;
    const riFinal = t.ri.map((r) => (r >= 0 ? regionIdxMap.get(r) : -1));
    t.d = t.d.map((x) => Math.round(x));
    t.el = elInt;
    const km = Math.round(t.d[t.si] / 100) / 10; // ascent distance: start → summit
    const entry = {
      id: t.id,
      n: name,
      r: route,
      d: t.named ? String(row.difficulty_de || '') : '',
      lat: r5(t.lat[t.si]),
      lon: r5(t.lon[t.si]),
      slat: r5(t.lat[0]),
      slon: r5(t.lon[0]),
      el: summitEl,
      g: gain,
      km,
      t: t.named ? timeLabel(row.ascent_time_label) : '',
      lo: Math.min(...elInt),
      hi: Math.max(...elInt),
      rg: t.rgi >= 0 ? regions[t.rgi].id : '',
      mx: Math.max(...sc),
      wz: t.wz.length ? 1 : 0,
      f: fingerprint(t, regionIdxMap),
      rr: regionRanges(riFinal, elInt),
    };
    const st = trackSteps({ sc, d: t.d, lat: t.lat.map(r5), lon: t.lon.map(r5), summit: entry }); // as in the detail file
    if (st) entry.fs = stepGroups({ st, el: elInt, asp: t.asp, sc, ri: riFinal, d: t.d });
    index.push(entry);
    details.push({
      id: t.id,
      name,
      route,
      difficulty: entry.d,
      time: entry.t,
      km,
      gain,
      sacUrl: t.named ? String(row.url_sac_de || '') : '',
      start: { lat: entry.slat, lon: entry.slon, label: t.named ? startLabel(t.places ?? [], t.reversed) : startLabelFrom(route) || 'Start', el: elInt[0] },
      summit: { lat: entry.lat, lon: entry.lon, label: name, el: summitEl },
      lat: t.lat.map(r5),
      lon: t.lon.map(r5),
      el: elInt,
      d: t.d,
      asp: t.asp,
      sc,
      nc,
      ri: riFinal,
      ...(st ? { st } : {}),
      wz: t.wz,
      stations: t.stations,
    });
    // keep a few raw numbers for validation
    t.demSummit = elInt[t.si];
    t.target = target;
  }

  // sections: the same fields as a tour (public entry fields only, no f / rr) + x: 1; no SAC grade, time or link; the
  // route text (r = route) and the detail's joins are generated below from the geometry (scripts/section-text.mjs)
  const sectionIndex = [];
  const sectionDetails = [];
  for (const s of sections) {
    const se = summitElevation(0, false, s.el[s.si]);
    const gain = Math.round(demGain(s.el.slice(0, s.si + 1)) / 10) * 10;
    const elInt = s.el.map((x) => Math.round(x));
    const riFinal = s.ri.map((r) => (r >= 0 ? regionIdxMap.get(r) : -1));
    s.d = s.d.map((x) => Math.round(x));
    s.el = elInt;
    const km = Math.round(s.d[s.si] / 100) / 10;
    const entry = {
      id: s.id,
      n: s.name,
      r: '',
      d: '',
      lat: r5(s.lat[s.si]),
      lon: r5(s.lon[s.si]),
      slat: r5(s.lat[0]),
      slon: r5(s.lon[0]),
      el: se.el,
      g: gain,
      km,
      t: '',
      lo: Math.min(...elInt),
      hi: Math.max(...elInt),
      rg: s.rgi >= 0 ? regions[s.rgi].id : '',
      mx: Math.max(...s.sc),
      wz: s.wz.length ? 1 : 0,
      x: 1,
    };
    sectionIndex.push(entry);
    const st = trackSteps({ sc: s.sc, d: s.d, lat: s.lat.map(r5), lon: s.lon.map(r5), summit: entry });
    sectionDetails.push({
      id: s.id,
      name: s.name,
      route: '',
      difficulty: '',
      time: '',
      km,
      gain,
      sacUrl: '',
      start: { lat: entry.slat, lon: entry.slon, label: 'Low end', el: elInt[0] },
      summit: { lat: entry.lat, lon: entry.lon, label: 'Top', el: se.el },
      lat: s.lat.map(r5),
      lon: s.lon.map(r5),
      el: elInt,
      d: s.d,
      asp: s.asp,
      sc: s.sc,
      nc: s.nc,
      ri: riFinal,
      ...(st ? { st } : {}),
      wz: s.wz,
      stations: s.stations,
    });
  }
  // section texts: one line from the geometry (which described routes, SAC summits or start places its ends touch,
  // heights, the nearest route) = entry r = detail route, and the tours it joins (detail joins, omitted when none).
  // A --limit / --only run describes against its partial set of tours (it only writes to a scratch --out).
  if (sectionIndex.length) {
    const described = describeSections(
      index.map((e, i) => ({ e, d: details[i] })),
      sectionIndex.map((e, i) => ({ e, d: sectionDetails[i] })),
    );
    described.forEach(({ text, joins }, i) => {
      sectionIndex[i].r = text;
      sectionDetails[i].route = text;
      if (joins.length) sectionDetails[i].joins = joins;
    });
  }

  const indexFile = {
    version: 2,
    generatedAt: new Date().toISOString(),
    source:
      `swisstopo ch.swisstopo-karto.skitouren (${dataDate}); terrain: Mapzen/AWS Terrain Tiles; ` +
      'slope classes: swisstopo ch.swisstopo.hangneigung-ueber_30; regions: EAWS/SLF; wildlife rest zones: BAFU; snow stations: SLF IMIS',
    regions: regionList,
    regionNames: Object.fromEntries(Object.entries(regionNames).sort(([a], [b]) => a.localeCompare(b))),
    tours: index,
  };

  // ── write
  if ((LIMIT || ONLY) && IS_REAL_OUT) throw new Error('limited run must not write to public/data'); // see LIMITED_OUT_ERROR
  fs.mkdirSync(path.join(OUT, 'tours'), { recursive: true });
  const allDetails = [...details, ...sectionDetails]; // tours st-*, sections sn-*: both live in tours/
  const keep = new Set(allDetails.map((d) => `${d.id}.json`));
  let removed = 0;
  for (const f of fs.readdirSync(path.join(OUT, 'tours')))
    if (f.endsWith('.json') && !keep.has(f)) {
      fs.rmSync(path.join(OUT, 'tours', f));
      removed++;
    }
  for (const d of allDetails) writeAtomic(path.join(OUT, 'tours', `${d.id}.json`), JSON.stringify(d));
  fs.mkdirSync(path.dirname(FULL_INDEX), { recursive: true });
  writeAtomic(FULL_INDEX, JSON.stringify(indexFile));
  const publicIndex = { ...indexFile, tours: indexFile.tours.map(({ f, rr, fs: _fs, ...rest }) => rest) };
  writeAtomic(path.join(OUT, 'tours-index.json'), JSON.stringify(publicIndex));
  const simp = simplifyRegions(src.regionsGeo);
  writeAtomic(path.join(OUT, 'regions.geojson'), JSON.stringify(simp.geo));
  // map lines: every tour, then every section (contract: TourLinesFile), from the same build as the index; the
  // section tops are the points /api/weather serves besides the tour summits
  const linesFile = { v: 1, generatedAt: indexFile.generatedAt, lines: buildLines(allDetails), sections: sectionIndex };
  writeAtomic(SECTION_SUMMITS, JSON.stringify(sectionSummitsFile(sectionIndex, indexFile.generatedAt)));
  writeAtomic(SECTION_SEARCH, JSON.stringify(sectionSearchFile(sectionIndex, indexFile.generatedAt)));
  writeAtomic(path.join(OUT, 'tour-lines.json'), JSON.stringify(linesFile));
  // which swisstopo fids make up each section (track direction): a build record of its own that validate never touches
  writeAtomic(path.join(RECORDS, 'sections-fids.json'), JSON.stringify({ generatedAt: indexFile.generatedAt, sections: sectionFids }));
  log(
    `wrote ${details.length} tour + ${sectionDetails.length} section detail files (${removed} stale removed), tours-index.json, ` +
      `tour-lines.json (${linesFile.lines.length} lines), section-summits.json, sections-search.json, regions.geojson (${simp.rings} rings, ${simp.fallbacks} unsimplified)`,
  );

  return { tours, sections, chainStats, hsStations, regionsGeoRaw: src.regionsGeo, prevRegions: prev.regions };
}

// ─────────────────────────── validation + report ───────────────────────────

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const median = (a) => {
  if (!a.length) return NaN;
  const s = [...a].sort((x, y) => x - y);
  return s[Math.floor(s.length / 2)];
};

/**
 * Checks of one detail file against its entry, the same for tours and network sections: parallel arrays of equal
 * length (≥ 2 samples), id / name / route / grade / time / gain / summit as in the entry, mx = max sc, the summit is
 * a track sample and km the distance to it, the start is sample 0, integer el / d, nc ≥ sc, every ri an index into
 * the regions list (or -1). Returns the problems found.
 */
function detailProblems(t, d, nRegions) {
  const out = [];
  const L = Array.isArray(d.lat) ? d.lat.length : -1;
  if (L < 2) return [`${t.id}: < 2 samples`];
  for (const k of ['lon', 'el', 'd', 'asp', 'sc', 'nc', 'ri']) if (!Array.isArray(d[k]) || d[k].length !== L) out.push(`${t.id}: array ${k} length ${d[k]?.length} ≠ ${L}`);
  if (out.length) return out;
  if (d.id !== t.id || d.name !== t.n || d.route !== t.r) out.push(`${t.id}: detail/index mismatch`);
  if (d.difficulty !== t.d || d.time !== t.t || d.gain !== t.g || d.summit?.el !== t.el || d.summit?.lat !== t.lat || d.summit?.lon !== t.lon)
    out.push(`${t.id}: detail/index mismatch (grade, time, gain or summit)`);
  out.push(...stepProblems(d));
  if (Math.max(...d.sc) !== t.mx) out.push(`${t.id}: mx mismatch`);
  const si = d.lat.findIndex((la, i) => la === d.summit?.lat && d.lon[i] === d.summit?.lon);
  if (si < 0) out.push(`${t.id}: summit is not a track sample`);
  else if (d.km !== t.km || t.km !== Math.round(d.d[si] / 100) / 10) out.push(`${t.id}: km ≠ distance to the summit`);
  if (d.start?.lat !== t.slat || d.start?.lon !== t.slon || d.start?.lat !== d.lat[0] || d.start?.lon !== d.lon[0]) out.push(`${t.id}: start ≠ first sample`);
  let ints = 0;
  let ncLow = 0;
  let riBad = 0;
  for (let i = 0; i < L; i++) {
    if (!Number.isInteger(d.el[i]) || !Number.isInteger(d.d[i])) ints++;
    if (!(d.nc[i] >= d.sc[i])) ncLow++;
    if (!Number.isInteger(d.ri[i]) || d.ri[i] < -1 || d.ri[i] >= nRegions) riBad++;
  }
  if (ints) out.push(`${t.id}: ${ints} samples with non-integer el/d`);
  if (ncLow) out.push(`${t.id}: nc < sc at ${ncLow} samples`);
  if (riBad) out.push(`${t.id}: ${riBad} ri values outside the regions list`);
  return out;
}

/**
 * sections-search.json: exactly the "Route near <summit>" sections of tour-lines.json (same ids, names and values, in
 * order), every name index valid, from the same run. Read back row by row, not compared with sectionSearchFile.
 */
function sectionSearchProblems(file, sections, generatedAt) {
  const name = path.basename(file);
  let f;
  try {
    f = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return [`${name} missing or does not parse (${e.message.slice(0, 80)})`];
  }
  if (f?.v !== 1 || !Array.isArray(f.names) || !Array.isArray(f.s)) return [`${name}: not { v: 1, names: [], s: [] }`];
  const problems = [];
  if (f.generatedAt !== generatedAt) problems.push(`${name}: generatedAt ≠ tour-lines.json (not from the same run)`);
  if (f.names.some((n) => typeof n !== 'string' || !n)) problems.push(`${name}: empty or non-text names`);
  if (new Set(f.names).size !== f.names.length) problems.push(`${name}: duplicate names`);
  const used = new Set();
  const got = [];
  for (const row of f.s) {
    const ok =
      Array.isArray(row) && row.length === 7 && row.every((v) => typeof v === 'number' && Number.isFinite(v)) &&
      Number.isInteger(row[0]) && Number.isInteger(row[1]) && row[1] >= 0 && row[1] < f.names.length;
    if (!ok) {
      problems.push(`${name}: malformed row or name index ${JSON.stringify(row)?.slice(0, 60)}`);
      continue;
    }
    used.add(row[1]);
    const [n, k, lat, lon, el, lo, g] = row;
    got.push(JSON.stringify([`sn-${n}`, `Route near ${f.names[k]}`, lat, lon, el, lo, g]));
  }
  if (used.size !== f.names.length) problems.push(`${name}: ${f.names.length - used.size} names without a section`);
  const want = sections.filter((s) => /^Route near ./.test(s.n ?? '')).map((s) => JSON.stringify([s.id, s.n, s.lat, s.lon, s.el, s.lo, s.g]));
  if (got.length !== want.length || got.some((r, i) => r !== want[i]))
    problems.push(`${name}: rows do not match the ${want.length} "Route near" sections of tour-lines.json (${f.s.length} rows)`);
  return problems;
}

function validate(buildInfo) {
  const problems = [];
  const idxPath = FULL_INDEX;
  const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
  const pubPath = path.join(OUT, 'tours-index.json');
  const pub = JSON.parse(fs.readFileSync(pubPath, 'utf8'));
  if (pub.tours.length !== idx.tours.length || pub.tours.some((t, i) => t.id !== idx.tours[i].id || 'f' in t || 'rr' in t || 'fs' in t))
    problems.push('public tours-index.json out of sync with the full index (or still contains f / rr / fs)');
  // regions list: one list for both indexes and every detail file; unused regions are fine (indexes never move, see
  // regionOrder), but every listed region needs a name, and ids are unique
  if (!Array.isArray(idx.regions) || idx.regions.some((r) => typeof r !== 'string' || !r)) problems.push('index: regions is not a list of region ids');
  else {
    if (new Set(idx.regions).size !== idx.regions.length) problems.push('index: duplicate ids in the regions list');
    const unnamed = idx.regions.filter((r) => !idx.regionNames?.[r]);
    if (unnamed.length) problems.push(`index: ${unnamed.length} listed regions without a name in regionNames (${unnamed.slice(0, 5).join(', ')})`);
  }
  if (JSON.stringify(pub.regions) !== JSON.stringify(idx.regions) || JSON.stringify(pub.regionNames) !== JSON.stringify(idx.regionNames))
    problems.push('public tours-index.json: regions / regionNames differ from the full index');
  const prevRegions = buildInfo?.prevRegions ?? [];
  if (prevRegions.some((r, i) => idx.regions?.[i] !== r)) problems.push('index: the previous build\'s regions list is not kept in place (region indexes moved)');
  const committed = IS_REAL_OUT ? committedRegions() : null;
  const brk = committed ? prefixBreak(committed, idx.regions) : -1;
  if (brk >= 0) problems.push(`index: the committed regions list is not kept in place (moved at index ${brk}; phones on the deployed index would read the wrong regions)`);
  const regionsPath = path.join(OUT, 'regions.geojson');
  const regionsGeo = JSON.parse(fs.readFileSync(regionsPath, 'utf8'));
  const dir = path.join(OUT, 'tours');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  const fileBytes = new Map(files.map((f) => [f.slice(0, -5), fs.statSync(path.join(dir, f)).size]));
  const linesPath = path.join(OUT, 'tour-lines.json');
  let linesFile = null;
  try {
    linesFile = JSON.parse(fs.readFileSync(linesPath, 'utf8'));
  } catch (e) {
    problems.push(`tour-lines.json missing or does not parse (${e.message.slice(0, 80)})`);
  }
  const sections = Array.isArray(linesFile?.sections) ? linesFile.sections : [];
  if (linesFile && !Array.isArray(linesFile.sections)) problems.push('tour-lines.json: no sections array');
  // section-summits.json: exactly the [lat, lon, el] of every section entry of tour-lines.json (the weather API
  // serves only known points, so a section missing here gets no forecast)
  try {
    const tops = JSON.parse(fs.readFileSync(SECTION_SUMMITS, 'utf8'));
    const want = sectionSummitsFile(sections, linesFile?.generatedAt);
    if (tops.v !== 1 || !Array.isArray(tops.points)) problems.push(`${path.basename(SECTION_SUMMITS)}: not { v: 1, points: [] }`);
    else if (JSON.stringify(tops.points) !== JSON.stringify(want.points))
      problems.push(`${path.basename(SECTION_SUMMITS)}: points do not match the ${sections.length} sections of tour-lines.json (${tops.points.length} points)`);
    if (linesFile && tops.generatedAt !== linesFile.generatedAt) problems.push(`${path.basename(SECTION_SUMMITS)}: generatedAt ≠ tour-lines.json (not from the same run)`);
  } catch (e) {
    problems.push(`${path.basename(SECTION_SUMMITS)} missing or does not parse (${e.message.slice(0, 80)})`);
  }
  problems.push(...sectionSearchProblems(SECTION_SEARCH, sections, linesFile?.generatedAt));
  const sizeOf = (list) => list.reduce((a, t) => a + (fileBytes.get(t.id) || 0), 0);
  const detailBytes = sizeOf(idx.tours);
  const maxDetail = Math.max(0, ...idx.tours.map((t) => fileBytes.get(t.id) || 0));

  // index structure
  if (idx.version !== 2) problems.push('index.version !== 2');
  const KEYS = ['id', 'n', 'r', 'd', 'lat', 'lon', 'slat', 'slon', 'el', 'g', 'km', 't', 'lo', 'hi', 'rg', 'mx', 'wz', 'f', 'rr'];
  const ids = new Set();
  const mxHist = [0, 0, 0, 0, 0, 0];
  let withRegion = 0;
  let wz = 0;
  let elOut = 0;
  let fpGroups = 0;
  const diffMx = {};
  for (const t of idx.tours) {
    for (const k of KEYS) if (!(k in t)) problems.push(`${t.id}: missing key ${k}`);
    if (Object.keys(t).filter((k) => k !== 'fs').length !== KEYS.length) problems.push(`${t.id}: unexpected keys`); // fs: only with a step
    if (ids.has(t.id)) problems.push(`duplicate id ${t.id}`);
    ids.add(t.id);
    if (!t.n) problems.push(`${t.id}: empty name`);
    if (t.f.length % 6) problems.push(`${t.id}: fingerprint length ${t.f.length}`);
    for (let i = 0; i < t.f.length; i += 6) {
      const [ri, band, a, sc, nc, m] = t.f.slice(i, i + 6);
      if (ri < -1 || ri >= idx.regions.length || a < -1 || a > 7 || sc < 0 || sc > 5 || nc < sc || nc < 1 || m < 1 || band < 0 || band > 48)
        problems.push(`${t.id}: bad fingerprint group ${t.f.slice(i, i + 6)}`);
    }
    fpGroups += t.f.length / 6;
    if (t.rg && !idx.regions.includes(t.rg)) problems.push(`${t.id}: rg ${t.rg} not in regions`);
    // rr: crossed regions, sorted; every fingerprint cell and the summit region must lie inside one of its ranges
    const rr = new Map();
    if (!Array.isArray(t.rr) || t.rr.length % 3) problems.push(`${t.id}: rr length ${t.rr?.length}`);
    else
      for (let i = 0; i < t.rr.length; i += 3) {
        const [ri, lo, hi] = t.rr.slice(i, i + 3);
        if (ri < 0 || ri >= idx.regions.length || lo > hi || lo < 0 || hi > 48 || (i && ri <= t.rr[i - 3])) problems.push(`${t.id}: bad rr group ${t.rr.slice(i, i + 3)}`);
        rr.set(ri, [lo, hi]);
      }
    for (let i = 0; i < t.f.length; i += 6) {
      const [ri, band] = t.f.slice(i, i + 2);
      if (ri >= 0 && !(rr.get(ri)?.[0] <= band && band <= rr.get(ri)?.[1])) problems.push(`${t.id}: fingerprint cell ${ri}/${band} outside rr`);
    }
    if (t.rg && !rr.has(idx.regions.indexOf(t.rg))) problems.push(`${t.id}: summit region ${t.rg} not in rr`);
    mxHist[t.mx]++;
    if (t.rg) withRegion++;
    wz += t.wz;
    if (t.lo < 300 || t.hi > 4700) elOut++;
    const dk = t.d || '(none)';
    (diffMx[dk] ||= []).push(t.mx);
  }

  // details
  let samples = 0;
  let anyRegionSamples = 0;
  let outsideSamples = 0;
  let elSampleOut = 0;
  let steepNoAspect = 0;
  let steepSamples = 0;
  const shortOfSummit = [];
  const trackEnds = new Map(); // id → [lat0, lon0, latN, lonN]: the map line must run between them
  const malformed = (p) => / array |< 2 samples/.test(p); // detailProblems that leave nothing else to check
  const readDetail = (id) => {
    const f = path.join(dir, `${id}.json`);
    if (!fs.existsSync(f)) {
      problems.push(`${id}: no detail file`);
      return null;
    }
    try {
      return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
      problems.push(`${id}: detail does not parse`);
      return null;
    }
  };
  for (const t of idx.tours) {
    if (t.el - t.hi > 150) shortOfSummit.push(`${t.id} ${t.hi}/${t.el} m`);
    const d = readDetail(t.id);
    if (!d) continue;
    const dp = detailProblems(t, d, idx.regions.length);
    problems.push(...dp);
    if (dp.some(malformed)) continue;
    if ('joins' in d) problems.push(`${t.id}: joins on a tour (sections only)`);
    const L = d.lat.length;
    trackEnds.set(t.id, [d.lat[0], d.lon[0], d.lat[L - 1], d.lon[L - 1]]);
    if (JSON.stringify(regionRanges(d.ri, d.el)) !== JSON.stringify(t.rr)) problems.push(`${t.id}: rr does not match the track`);
    if (JSON.stringify(stepGroups(d)) !== JSON.stringify(t.fs ?? [])) problems.push(`${t.id}: fs does not match the track`);
    for (let i = 0; i < L; i++) {
      if (d.sc[i] >= 1) {
        steepSamples++;
        if (d.asp[i] < 0) steepNoAspect++;
      }
      if (d.el[i] < 300 || d.el[i] > 4700) elSampleOut++;
      if (d.ri[i] >= 0) anyRegionSamples++;
      else outsideSamples++;
    }
    samples += L;
  }

  // network sections (tour-lines.json): shaped like public tour entries + x: 1, never in the index, each with a
  // detail file that passes the same checks as a tour's
  const SECTION_KEYS = [...KEYS.filter((k) => k !== 'f' && k !== 'rr'), 'x'];
  const sids = new Set();
  let sectionSamples = 0;
  let sectionKm = 0;
  const sectionMx = [0, 0, 0, 0, 0, 0];
  for (const s of sections) {
    for (const k of SECTION_KEYS) if (!(k in s)) problems.push(`${s.id}: missing key ${k}`);
    if (Object.keys(s).length !== SECTION_KEYS.length) problems.push(`${s.id}: unexpected keys`);
    if (s.x !== 1) problems.push(`${s.id}: x !== 1`);
    if (!/^sn-\d+$/.test(String(s.id))) problems.push(`section id ${s.id} does not start with sn-`);
    if (ids.has(s.id)) problems.push(`${s.id}: section listed in the tour index`);
    if (sids.has(s.id)) problems.push(`duplicate section id ${s.id}`);
    sids.add(s.id);
    if (!s.n) problems.push(`${s.id}: empty name`);
    // r: the generated line (scripts/section-text.mjs): non-empty, ≤ 120 characters, no denied word
    if (typeof s.r !== 'string') problems.push(`${s.id}: route text is not a string`);
    else for (const p of sectionTextProblems(s.r)) problems.push(`${s.id}: route text ${p}`);
    if (s.d !== '' || s.t !== '') problems.push(`${s.id}: a section has no grade or time`);
    if (s.rg && !idx.regions.includes(s.rg)) problems.push(`${s.id}: rg ${s.rg} not in regions`);
    sectionMx[s.mx] = (sectionMx[s.mx] || 0) + 1;
    const d = readDetail(s.id);
    if (!d) continue;
    const dp = detailProblems(s, d, idx.regions.length);
    problems.push(...dp);
    if (dp.some(malformed)) continue;
    const L = d.lat.length;
    trackEnds.set(s.id, [d.lat[0], d.lon[0], d.lat[L - 1], d.lon[L - 1]]);
    if (s.rg && Array.isArray(d.ri) && !d.ri.includes(idx.regions.indexOf(s.rg))) problems.push(`${s.id}: summit region ${s.rg} not crossed by the track`);
    if (d.sacUrl !== '') problems.push(`${s.id}: section with a SAC link`);
    // joins (optional, omitted when none): 1–3 distinct ids of index tours
    if ('joins' in d) {
      const j = d.joins;
      if (!Array.isArray(j) || !j.length || j.length > MAX_JOINS || new Set(j).size !== j.length || j.some((id) => typeof id !== 'string' || !ids.has(id)))
        problems.push(`${s.id}: joins must be 1–${MAX_JOINS} distinct ids of index tours (${JSON.stringify(j)?.slice(0, 60)})`);
    }
    sectionSamples += L;
    sectionKm += (d.d?.[L - 1] || 0) / 1000;
  }

  // map lines: every tour and every section has exactly one line (≥ 2 points, between its track's ends), no others
  if (linesFile) {
    if (linesFile.v !== 1) problems.push('tour-lines.json: v !== 1');
    if (!Array.isArray(linesFile.lines)) problems.push('tour-lines.json: no lines array');
    const lineCount = new Map();
    for (const row of linesFile.lines ?? []) {
      if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || typeof row[1] !== 'string') {
        problems.push(`tour-lines.json: malformed line ${JSON.stringify(row)?.slice(0, 40)}`);
        continue;
      }
      const [id, enc] = row;
      lineCount.set(id, (lineCount.get(id) || 0) + 1);
      const pts = decodePolyline(enc);
      if (pts.length < 2) problems.push(`${id}: map line decodes to < 2 points`);
      const e = trackEnds.get(id);
      const off = (a, b) => Math.abs(a - b) > 1e-7;
      if (e && pts.length >= 2 && (off(pts[0][0], e[0]) || off(pts[0][1], e[1]) || off(pts.at(-1)[0], e[2]) || off(pts.at(-1)[1], e[3])))
        problems.push(`${id}: map line does not run between the ends of its track`);
    }
    const expected = new Set([...ids, ...sids]);
    for (const id of expected) if (lineCount.get(id) !== 1) problems.push(`${id}: ${lineCount.get(id) || 0} map lines in tour-lines.json`);
    for (const id of lineCount.keys()) if (!expected.has(id)) problems.push(`tour-lines.json: line ${id} is neither a tour nor a section`);
  }
  if (files.length !== idx.tours.length + sections.length)
    problems.push(`detail files ${files.length} ≠ index tours ${idx.tours.length} + sections ${sections.length}`);
  for (const id of fileBytes.keys()) if (!ids.has(id) && !sids.has(id)) problems.push(`tours/${id}.json is neither a tour nor a section`);

  // regions.geojson validity
  let badRings = 0;
  for (const f of regionsGeo.features) {
    if (!f.properties?.id || Object.keys(f.properties).length !== 1) problems.push('regions.geojson: bad properties');
    for (const poly of f.geometry.coordinates)
      for (const ring of poly) {
        const closed = ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1];
        if (ring.length < 4 || !closed) badRings++;
      }
  }
  if (badRings) problems.push(`regions.geojson: ${badRings} invalid rings`);

  const sizes = {
    index: fs.statSync(pubPath).size,
    indexGzip: zlib.gzipSync(fs.readFileSync(pubPath)).length,
    fullIndex: fs.statSync(idxPath).size,
    regions: fs.statSync(regionsPath).size,
    detailsTotal: detailBytes,
    detailAvg: Math.round(detailBytes / Math.max(1, idx.tours.length)),
    detailMax: maxDetail,
    lines: linesFile ? fs.statSync(linesPath).size : 0,
    linesGzip: linesFile ? zlib.gzipSync(fs.readFileSync(linesPath)).length : 0,
    sectionDetailsTotal: sizeOf(sections),
    sectionDetailMax: Math.max(0, ...sections.map((s) => fileBytes.get(s.id) || 0)),
  };

  // report
  console.log('\n════════════════════════ BUILD REPORT ════════════════════════');
  console.log(`tours: ${idx.tours.length} (SAC routes ${idx.tours.filter((t) => t.d).length}, without SAC difficulty ${idx.tours.filter((t) => !t.d).length})`);
  console.log(`regions referenced: ${idx.regions.length}, region names: ${Object.keys(idx.regionNames).length}`);
  console.log(
    `sizes: tours-index.json ${fmtBytes(sizes.index)} (gzip ${fmtBytes(sizes.indexGzip)}) · full index (server) ${fmtBytes(sizes.fullIndex)} · regions.geojson ${fmtBytes(sizes.regions)} · tours/ ${idx.tours.length} tour files ${fmtBytes(sizes.detailsTotal)} (avg ${fmtBytes(sizes.detailAvg)}, max ${fmtBytes(sizes.detailMax)})`,
  );
  console.log(
    `network sections: ${sections.length} (${Math.round(sectionKm)} km, ${sectionSamples} samples; mx ${sectionMx.map((c, i) => `${i}:${c}`).join(' ')}) · ` +
      `section detail files ${fmtBytes(sizes.sectionDetailsTotal)} (max ${fmtBytes(sizes.sectionDetailMax)}) · ` +
      `tour-lines.json ${linesFile?.lines?.length ?? 0} lines ${fmtBytes(sizes.lines)} (gzip ${fmtBytes(sizes.linesGzip)})`,
  );
  const ss = buildInfo && stats.sections;
  if (ss)
    console.log(
      `sections build: ${ss.unnamedRows} unnamed lines (${ss.multiPartRows} multi-part), ${ss.listedAsTours} listed as tours → ${ss.candidates} candidates (${ss.tiny} shorter than ${SECTION_SNAP_M} m left out) → ` +
        `${ss.chains} chains (${ss.closedChains} closed loops) → ${ss.kept} kept; dropped ${JSON.stringify(ss.dropped)}; orientation ${JSON.stringify(ss.orientation)}; ` +
        `counts ${JSON.stringify(ss.counts)}; fids per section: ${path.relative(ROOT, path.join(RECORDS, 'sections-fids.json'))}`,
    );
  console.log(`fingerprint groups: ${fpGroups} (avg ${(fpGroups / idx.tours.length).toFixed(1)} per tour)`);
  console.log(`mx histogram (max slope class on track): ${mxHist.map((c, i) => `${i}:${c}`).join('  ')}`);
  console.log(`tours with a summit region: ${withRegion} (${((100 * withRegion) / idx.tours.length).toFixed(1)}%)`);
  console.log(`track samples: ${samples}, inside SLF regions ${((100 * anyRegionSamples) / samples).toFixed(1)}%, outside ${outsideSamples}`);
  console.log(`tours crossing wildlife rest zones: ${wz}`);
  console.log(`elevation sanity: tours with lo<300 or hi>4700: ${elOut}, samples outside 300–4700 m: ${elSampleOut}`);
  console.log(`steep samples (sc ≥ 1) without an aspect (ambiguous → rated as any aspect): ${steepNoAspect} of ${steepSamples}`);
  console.log(
    `data warnings (source geometry, not failures): track tops out > 150 m below the summit: ${shortOfSummit.length}${shortOfSummit.length ? ` e.g. ${shortOfSummit.slice(0, 6).join(', ')}` : ''}`,
  );
  if (buildInfo) {
    const diffs = buildInfo.tours.filter((t) => t.target).map((t) => Math.abs(t.demSummit - t.target));
    const signed = buildInfo.tours.filter((t) => t.target).map((t) => t.demSummit - t.target);
    console.log(
      `summit DEM vs dataset target altitude: median |Δ| ${median(diffs)} m, median Δ ${median(signed)} m, |Δ|>150 m: ${diffs.filter((x) => x > 150).length} tours`,
    );
    let missIn = 0;
    let missOut = 0;
    for (const t of buildInfo.tours)
      t.sc.forEach((s, i) => {
        if (s === 0 && t.demSlope[i] >= 35) t.ri[i] >= 0 ? missIn++ : missOut++;
      });
    console.log(`samples with DEM slope ≥35° but slope class 0 (DEM artefacts or slope-layer gaps): ${missIn} inside SLF regions, ${missOut} outside`);
    const trunc = buildInfo.tours.filter((t) => t.named && Number(t.row.ascent_altitude) > 0 && Math.max(...t.el) - Math.min(...t.el) < 0.6 * Number(t.row.ascent_altitude));
    console.log(`SAC routes whose track relief is < 60% of the dataset gain (partial geometry in the source): ${trunc.length}${trunc.length ? ` e.g. ${trunc.slice(0, 4).map((t) => t.id).join(', ')}` : ''}`);
    const cs = buildInfo.chainStats;
    console.log(
      `multi-part SAC routes: ${cs.multipart}; chained gaps median ${Math.round(median(cs.gaps))} m, max ${Math.round(Math.max(0, ...cs.gaps))} m; branches ${cs.branches} (summit spurs attached: ${cs.spurs.length}, the rest dropped); far parts dropped ${cs.far}`,
    );
    console.log(`orientation decided by: ${JSON.stringify(stats.orientation)}`);
    console.log(
      `summit elevation from the track instead of target_altitude (implausible or > ${TARGET_CONTRADICTS_M} m below the summit sample): ${stats.summitElReplaced.length}${stats.summitElReplaced.length ? ` — ${stats.summitElReplaced.slice(0, 8).join(', ')}` : ''}`,
    );
    console.log(`counts: ${JSON.stringify(stats.counts)}`);
  }
  console.log(`failures by stage: ${Object.keys(stats.failures).length ? '' : 'none'}`);
  for (const [k, v] of Object.entries(stats.failures)) console.log(`  ${k}: ${v.count} — e.g. ${v.examples.join(' | ')}`);

  console.log('\nterrain vs SAC difficulty — median metres of track at slope class ≥2 (≥35°), ≥3 (≥40°), ≥4 (≥45°); mean mx:');
  const steepBy = {};
  for (const t of idx.tours) {
    const m = [0, 0, 0];
    for (let i = 0; i < t.f.length; i += 6) for (let c = 2; c <= 4; c++) if (t.f[i + 3] >= c) m[c - 2] += t.f[i + 5];
    (steepBy[t.d || '(none)'] ||= []).push(m);
  }
  const order = ['L', 'L+', 'WS-', 'WS', 'WS+', 'ZS-', 'ZS', 'ZS+', 'S-', 'S', 'S+', 'SS-', 'SS', '(none)'];
  for (const k of order)
    if (diffMx[k]) {
      const a = diffMx[k];
      const m = steepBy[k];
      console.log(
        `  ${k.padEnd(6)} n=${String(a.length).padStart(4)}  ≥35°: ${String(median(m.map((x) => x[0]))).padStart(5)} m  ≥40°: ${String(median(m.map((x) => x[1]))).padStart(5)} m  ≥45°: ${String(median(m.map((x) => x[2]))).padStart(5)} m   mean mx ${(a.reduce((x, y) => x + y, 0) / a.length).toFixed(2)}`,
      );
    }

  const summary = (t) =>
    `${t.id.padEnd(9)} ${`${t.n} — ${t.r}`.slice(0, 60).padEnd(60)} ${String(t.d || '-').padEnd(4)} ${t.el} m, +${t.g} m, ${t.km} km, ${t.t || '-'}, ${t.lo}–${t.hi} m, rg ${t.rg || '-'}, mx ${t.mx}, wz ${t.wz}, f ${t.f.length / 6} grp`;
  console.log('\n10 random tours:');
  const rnd = mulberry32(42);
  const pool = [...idx.tours];
  for (let i = 0; i < Math.min(10, pool.length); i++) console.log(`  ${summary(pool.splice(Math.floor(rnd() * pool.length), 1)[0])}`);

  console.log('\nspot checks — steep (S/S+/SS) tours:');
  for (const t of idx.tours.filter((x) => /^(S\+|SS-?|SS)$/.test(x.d)).slice(0, 6)) console.log(`  ${summary(t)}`);
  console.log('spot checks — easy (L) hut approaches:');
  for (const t of idx.tours.filter((x) => x.d === 'L' && /hütte|cabane|capanna|chamanna|camona/i.test(x.n)).slice(0, 6)) console.log(`  ${summary(t)}`);
  for (const q of [/^Wildhorn$/, /^Piz Palü/, /^Bishorn/, /^Pizzo Centrale/]) {
    const hits = idx.tours.filter((t) => q.test(t.n)).slice(0, 2);
    for (const t of hits) console.log(`  ${summary(t)}`);
  }

  console.log(`\nvalidation: ${problems.length ? `${problems.length} PROBLEMS` : 'OK'}`);
  for (const p of problems.slice(0, 30)) console.log(`  ✗ ${p}`);
  console.log('══════════════════════════════════════════════════════════════\n');
  // A dev run (--out) must not replace the report of the last real build. --validate-only refreshes the validation
  // part and keeps the last build's stats (it has none of its own).
  const reportFile = path.join(RECORDS, 'build-report.json');
  const now = new Date().toISOString();
  let report = { at: now, validatedAt: now, sizes, problems: problems.length, stats, spurs: buildInfo?.chainStats.spurs, shortOfSummit };
  if (!buildInfo) {
    let last = {};
    try {
      last = JSON.parse(fs.readFileSync(reportFile, 'utf8'));
    } catch {
      // no report yet
    }
    report = { ...last, validatedAt: now, sizes, problems: problems.length, shortOfSummit };
  }
  writeAtomic(reportFile, JSON.stringify(report, null, 1));
  return problems.length === 0;
}

// ─────────────────────────── entry ───────────────────────────

// Pure helpers, exported for scripts/build-tours.test.mjs. Importing this module does not run the build.
export {
  OpenedSlope,
  closedAt,
  slopeClassAt,
  slopePixel,
  slopeOpened,
  slopeTileKeys,
  trackSteps,
  regionOrder,
  prefixBreak,
  chainParts,
  chainNetwork,
  sectionName,
  withSpur,
  startPlacesFrom,
  startLabelFrom,
  placeQueries,
  startLabel,
  nearEnd,
  smoothAspect,
  steepAspectFromDem,
  checkSteepAspect,
  targetPlausible,
  orientTrack,
  summitElevation,
  regionRanges,
  sectionSearchProblems,
  LIMITED_OUT_ERROR,
};

const IS_MAIN = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (IS_MAIN) {
  const refusal = LIMITED_OUT_ERROR();
  if (refusal) {
    console.error(refusal);
    process.exit(2);
  }
  try {
    fs.mkdirSync(CACHE, { recursive: true });
    let info = null;
    if (!ARGS['validate-only']) info = await build();
    const ok = validate(info);
    log(ok ? 'done ✓' : 'done with validation problems');
    process.exit(ok ? 0 : 1);
  } catch (e) {
    if (e instanceof BudgetError) {
      log(`⏸  ${e.message} — downloads so far are cached; re-run the same command to continue.`);
      process.exit(75);
    }
    console.error(e);
    process.exit(1);
  }
}
