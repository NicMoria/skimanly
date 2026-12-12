/**
 * "Wildlife and firing areas" (LayerPrefs overlays.restricted): wildlife rest zones (FOEN, ch.bafu.wrz-wildruhezonen_portal),
 * wildlife reserves (FOEN, ch.bafu.wrz-jagdbanngebiete_select) and military firing zones (Swiss Armed Forces,
 * ch.vbs.schiessanzeigen). The map draws them as one geo.admin WMS image per tile; a tap on one opens a small card with
 * what it is and its rules, from geo.admin's identify API (keyless, CORS open, fetched only on tap).
 *
 * A tap first reads the tile's pixel under the finger (the same WMS image the map shows, usually from the browser's
 * cache): only a tap that lands on an area asks identify, and when identify fails the card can still say there is a
 * restricted area there. Pure except lookupRestricted / tilePixelHit (network, canvas).
 */

/** The three layers, bottom to top in the WMS image (firing zones on top). */
export const RESTRICTED_LAYERS = [
  'ch.bafu.wrz-jagdbanngebiete_select',
  'ch.bafu.wrz-wildruhezonen_portal',
  'ch.vbs.schiessanzeigen',
] as const;

/**
 * The areas show (and answer taps) from this map zoom: where the danger fill under them is a faint tint (style.ts
 * DANGER_FILL_CARRIES_LEVEL), so their danger-like colours never change the level it shows. Zoomed out, the danger
 * fill carries the level and the areas would be specks anyway; zoom in to see them.
 */
export const RESTRICTED_MIN_ZOOM = 11.5;
/** The highest tile zoom the map requests (beyond it MapLibre scales the z18 image). */
export const RESTRICTED_MAX_TILE_ZOOM = 18;
/** identify waits this long before the card says "check the rules on site". */
export const IDENTIFY_TIMEOUT_MS = 6000;
/** The tile behind a tap gets this long (it is normally cached); then identify answers alone. */
export const TILE_TIMEOUT_MS = 2500;

const WMS = 'https://wms.geo.admin.ch/';
const IDENTIFY = 'https://api3.geo.admin.ch/rest/services/all/MapServer/identify';

/**
 * The WMS GetMap URL of one 256 px tile, `bbox` in EPSG:3857 (MapLibre fills `{bbox-epsg-3857}`). The parameters are
 * fixed, so the same tile is the same URL for the map, the browser cache and the CDN.
 */
export function restrictedTileTemplate(bbox = '{bbox-epsg-3857}'): string {
  return (
    `${WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&FORMAT=image%2Fpng&TRANSPARENT=true` +
    `&LAYERS=${RESTRICTED_LAYERS.join(',')}&STYLES=&CRS=EPSG%3A3857&BBOX=${bbox}&WIDTH=256&HEIGHT=256`
  );
}

/** A tile's EPSG:3857 bbox "minx,miny,maxx,maxy", computed exactly as MapLibre does (@mapbox/whoots-js getTileBBox). */
export function tileBBox(x: number, y: number, z: number): string {
  const yy = Math.pow(2, z) - y - 1;
  const merc = (px: number, py: number) => {
    const res = (2 * Math.PI * 6378137) / 256 / Math.pow(2, z);
    return [px * res - (2 * Math.PI * 6378137) / 2.0, py * res - (2 * Math.PI * 6378137) / 2.0];
  };
  const min = merc(x * 256, yy * 256);
  const max = merc((x + 1) * 256, (yy + 1) * 256);
  return min[0] + ',' + min[1] + ',' + max[0] + ',' + max[1];
}

/**
 * The 256 px tile the map shows at a map zoom (MapLibre rounds zoom + 1 for 256 px raster tiles) and the pixel of
 * lon/lat in it. null outside the Web Mercator range.
 */
export function restrictedTileFor(
  lon: number,
  lat: number,
  mapZoom: number,
): { z: number; x: number; y: number; px: number; py: number } | null {
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(mapZoom) || Math.abs(lat) >= 85) return null;
  const z = Math.max(0, Math.min(RESTRICTED_MAX_TILE_ZOOM, Math.round(mapZoom + 1)));
  const n = Math.pow(2, z);
  const fx = ((lon + 180) / 360) * n;
  const s = Math.sin((lat * Math.PI) / 180);
  const fy = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n;
  const x = Math.min(n - 1, Math.max(0, Math.floor(fx)));
  const y = Math.min(n - 1, Math.max(0, Math.floor(fy)));
  return { z, x, y, px: Math.floor((fx - x) * 256), py: Math.floor((fy - y) * 256) };
}

/** Whether any pixel within `r` of (px, py) of an RGBA image is drawn (alpha ≥ minAlpha). */
export function alphaHit(rgba: ArrayLike<number>, w: number, h: number, px: number, py: number, r = 2, minAlpha = 24): boolean {
  for (let y = Math.max(0, py - r); y <= Math.min(h - 1, py + r); y++) {
    for (let x = Math.max(0, px - r); x <= Math.min(w - 1, px + r); x++) {
      if (rgba[(y * w + x) * 4 + 3] >= minAlpha) return true;
    }
  }
  return false;
}

/** The identify request for a tap: the map's view (bounds, CSS size) sets how many metres `tolerance` pixels are. */
export function identifyUrl(
  lon: number,
  lat: number,
  view: { bounds: [number, number, number, number]; width: number; height: number },
  tolerance = 4,
): string {
  const q = new URLSearchParams({
    geometryType: 'esriGeometryPoint',
    geometry: `${lon},${lat}`,
    sr: '4326',
    layers: `all:${RESTRICTED_LAYERS.join(',')}`,
    mapExtent: view.bounds.join(','),
    imageDisplay: `${Math.max(1, Math.round(view.width))},${Math.max(1, Math.round(view.height))},96`,
    tolerance: String(tolerance),
    returnGeometry: 'false',
    lang: 'en',
  });
  return `${IDENTIFY}?${q}`;
}

// ─────────────── identify results → card ───────────────

export type RestrictedKind = 'firing' | 'wildlifeZone' | 'wildlifeReserve';

/** One restricted area under the finger, in short plain English. */
export interface RestrictedArea {
  kind: RestrictedKind;
  /** "Wildlife rest zone", "Wildlife reserve", "Military firing area". */
  title: string;
  /** The area's name ("Kärpf", "Engelberg (Hofad-Bödmerbeg)"), '' if none. */
  name: string;
  /**
   * What it asks of you: "Keep to marked paths", "No entry", "Check the published firing dates before you go." A code
   * we have no English for gives FOEN's German wording verbatim rather than a vaguer line.
   */
  rule: string;
  /**
   * The canton's own words for "other rules" zones (R900 / E900, `zusatzinformation`), in their language, shortened to
   * a sentence or two: often "no entry" (Zutrittsverbot). null if none.
   */
  note?: string | null;
  /** When: "20 Dec – 30 Apr", "All year"; null when unknown (or for firing areas). */
  dates: string | null;
  /** Firing areas: the next published firing day ("Mon 14 Dec, 07:30–18:00"), null if none is listed. */
  nextFiring?: string | null;
  /**
   * The official page (canton / FOEN rules, the VBS firing notice); without one, map.geo.admin.ch at the tapped spot
   * with the area's layer (its full rules are a tap away there). null if neither.
   */
  link: string | null;
  linkText: string;
}

/** The rules of the wildlife layers by their code (FOEN "bestimmung": R = legally binding, E = recommended). */
const RULES: Record<string, string> = {
  R10: 'No entry',
  R20: 'No entry, on foot or on skis',
  R30: 'No entry; crossing on the marked path allowed',
  R40: 'No entry; crossing on the marked route allowed',
  R70: 'Keep to marked paths',
  R80: 'Keep to marked paths',
  R90: 'Keep to marked paths',
  R100: 'Keep to marked paths and routes',
  R110: 'Keep to pistes, trails and marked routes',
  R120: 'Keep to pistes, trails and marked routes',
  R130: 'No entry; descent only through the marked corridor',
  R140: 'No winter sports',
  R150: 'No winter sports off marked routes',
  R170: 'Snow sports only on marked pistes, routes and trails',
  R900: 'Special rules, may be no entry: check them before you go',
  E10: 'Please keep out',
  E20: 'Please keep out; cross only on the marked route',
  E30: 'Please keep out; cross only on the marked route',
  E50: 'Please keep to marked routes and paths',
  E900: 'Special rules, may be no entry: check them before you go',
};

/** "Other rules" codes: the canton's text (`zusatzinformation`) says what they are. */
const OTHER_RULES = new Set(['R900', 'E900']);

/** The longest canton note on the card (characters, cut at a word). */
const NOTE_MAX = 200;

/**
 * The first sentence of a canton's free text (two if the first is short), at most NOTE_MAX characters; null if blank.
 * A sentence ends at ". " after a word of three or more letters (not a digit: "20. Dezember"; not "St.") before a
 * capital letter, so abbreviations ("arramp. ult.") and dates don't cut it.
 */
export function firstSentences(raw: unknown): string | null {
  const s = str(raw).replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const ends: number[] = [];
  const re = /\p{L}{3}[.!?](?= \p{Lu})/gu;
  for (let m = re.exec(s); m; m = re.exec(s)) ends.push(m.index + 4);
  let out = s;
  if (ends.length) out = s.slice(0, ends[0] < 40 && ends.length > 1 ? ends[1] : ends[0]);
  if (out.length > NOTE_MAX) {
    const cut = out.lastIndexOf(' ', NOTE_MAX - 1);
    out = `${out.slice(0, cut > NOTE_MAX / 2 ? cut : NOTE_MAX - 1).replace(/[\s,;:]+$/, '')}…`;
  }
  return out;
}

/**
 * Swiss LV95 coordinates (EPSG:2056, metres) of a WGS84 point: swisstopo's approximate formulas (about 1 m off),
 * enough to centre map.geo.admin.ch on a tap.
 */
export function lv95(lon: number, lat: number): [number, number] {
  const p = (lat * 3600 - 169028.66) / 10000;
  const l = (lon * 3600 - 26782.5) / 10000;
  const e = 2600072.37 + 211455.93 * l - 10938.51 * l * p - 0.36 * l * p * p - 44.54 * l * l * l;
  const n = 1200147.07 + 308807.95 * p + 3745.25 * l * l + 76.63 * p * p - 194.56 * l * l * p + 119.79 * p * p * p;
  return [e, n];
}

/** map.geo.admin.ch centred on a spot (a marker there) with one layer shown: its features' details are a tap away. */
export function geoAdminMapUrl(layer: string, lon: number, lat: number): string | null {
  if (!Number.isFinite(lon) || !Number.isFinite(lat)) return null;
  const [e, n] = lv95(lon, lat);
  return `https://map.geo.admin.ch/#/map?lang=en&center=${Math.round(e)},${Math.round(n)}&z=8&layers=${layer}&crosshair=marker`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const url = (v: unknown): string | null => {
  const s = str(v);
  return /^https:\/\/[^\s"'<>]+$/.test(s) ? s : null;
};

/** "1 Dec" of day / month numbers, '' if they are not a date. */
function dayMonth(d: string, m: string): string {
  const dd = Number(d);
  const mm = Number(m);
  if (!Number.isInteger(dd) || !Number.isInteger(mm) || dd < 1 || dd > 31 || mm < 1 || mm > 12) return '';
  return `${dd} ${MONTHS[mm - 1]}`;
}

/**
 * The protection period ("schutzzeit", e.g. "20.12. - 30.04.", "01.01.-31.12.", "16.12. bis Ende Skisaison.") in
 * plain English: "20 Dec – 30 Apr", "All year", "16 Dec – end of ski season". null when it can't be read (the card
 * then leaves the dates to the official page).
 */
export function protectionDates(raw: unknown): string | null {
  const s = str(raw).replace(/\s+/g, ' ');
  if (!s) return null;
  const range = /^(\d{1,2})\.(\d{1,2})\.*\s*(?:-|–|bis)\s*(\d{1,2})\.(\d{1,2})\.*$/.exec(s);
  if (range) {
    const [, d1, m1, d2, m2] = range;
    if (Number(d1) === 1 && Number(m1) === 1 && Number(d2) === 31 && Number(m2) === 12) return 'All year';
    const a = dayMonth(d1, m1);
    const b = dayMonth(d2, m2);
    return a && b ? `${a} – ${b}` : null;
  }
  const toEnd = /^(\d{1,2})\.(\d{1,2})\.*\s*bis Ende (?:der )?Skisaison\.?$/i.exec(s);
  if (toEnd) {
    const a = dayMonth(toEnd[1], toEnd[2]);
    return a ? `${a} – end of ski season` : null;
  }
  const toEaster = /^(\d{1,2})\.(\d{1,2})\.*\s*bis Ostern\.?$/i.exec(s);
  if (toEaster) {
    const a = dayMonth(toEaster[1], toEaster[2]);
    return a ? `${a} – Easter` : null;
  }
  if (/^Skisaison\.?$/i.test(s)) return 'Ski season';
  if (/^En cas de neige\.?$/i.test(s)) return 'When there is snow';
  return null;
}

/** An area name without its register number: "Kärpf (Nr. 12.00)" → "Kärpf", "Engelberg (Nr. 21.Hofad)" → "Engelberg (Hofad)". */
export function areaName(raw: unknown): string {
  return str(raw)
    .replace(/\s*\(Nr\.?\s*[\d.]*\s*([^)]*)\)/i, (_, rest: string) => (rest.trim() ? ` (${rest.trim()})` : ''))
    .trim();
}

/** Zurich date "YYYY-MM-DD" of a time (the firing calendar is in Swiss days). */
function zurichDay(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** "HH:MM" (24 h) in Europe/Zurich. */
function zurichTime(now: Date): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Zurich', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(
    now,
  );
}

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null ? [] : [v]);
const hhmm = (v: unknown): string => {
  const m = /^(\d{1,2}):?(\d{2})$/.exec(str(v));
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
};

/**
 * The next published firing day of a firing area (attributes belegungsdatum "DD.MM.YYYY"[], zeit_von / zeit_bis
 * "0730"[], kein_schiessen boolean[]), from today (Zurich) on: "Today, 07:30–18:00", "Mon 14 Dec, 07:30–18:00".
 * Today's firing counts until its end time (without one, all day), so a finished one never hides the next day.
 * null when none is listed.
 */
export function nextFiring(a: Record<string, unknown>, now: Date): string | null {
  const days = arr(a.belegungsdatum);
  const from = arr(a.zeit_von);
  const to = arr(a.zeit_bis);
  const none = arr(a.kein_schiessen);
  const today = zurichDay(now);
  const nowTime = zurichTime(now);
  let best: { iso: string; text: string } | null = null;
  days.forEach((d, i) => {
    const m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(str(d));
    if (!m || none[i] === true) return;
    const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    if (iso < today || (best && best.iso <= iso)) return;
    const dt = new Date(`${iso}T12:00:00Z`);
    if (Number.isNaN(dt.getTime())) return;
    const day = iso === today ? 'Today' : `${WEEKDAYS[dt.getUTCDay()]} ${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()]}`;
    const t1 = hhmm(from[i]);
    const t2 = hhmm(to[i]);
    if (iso === today && t2 && t2 !== '00:00' && t2 <= nowTime) return; // today's firing is over
    best = { iso, text: t1 && t2 ? `${day}, ${t1}–${t2}` : day };
  });
  return (best as { text: string } | null)?.text ?? null;
}

const ORDER: Record<RestrictedKind, number> = { firing: 0, wildlifeZone: 1, wildlifeReserve: 2 };

/**
 * The areas of an identify response (`{ results: [{ layerBodId, attributes }] }`), firing areas first, each area once.
 * Paths and routes inside the wildlife layers (features with `weg_id`) are not areas and are skipped. Anything
 * unreadable is skipped; a response that isn't one gives []. `spot` (the tapped point) gives a wildlife area without a
 * canton page a link to map.geo.admin.ch there.
 */
export function parseIdentify(json: unknown, now: Date, spot?: { lon: number; lat: number }): RestrictedArea[] {
  const results = (json as { results?: unknown } | null)?.results;
  if (!Array.isArray(results)) return [];
  const out: RestrictedArea[] = [];
  const seen = new Set<string>();
  for (const r of results) {
    const layer = str((r as { layerBodId?: unknown })?.layerBodId);
    const a = (r as { attributes?: unknown })?.attributes;
    if (!a || typeof a !== 'object') continue;
    const at = a as Record<string, unknown>;
    let area: RestrictedArea | null = null;
    if (layer === 'ch.vbs.schiessanzeigen') {
      const name = str(at.bezeichnung) || str(at.label);
      area = {
        kind: 'firing',
        title: 'Military firing area',
        name,
        rule: 'Check the published firing dates before you go.',
        dates: null,
        nextFiring: nextFiring(at, now),
        link: url(at.url_en) ?? url(at.url_de),
        linkText: 'Firing notice',
      };
    } else if (layer === 'ch.bafu.wrz-wildruhezonen_portal' || layer === 'ch.bafu.wrz-jagdbanngebiete_select') {
      if ('weg_id' in at) continue; // a path or route through the area, not the area
      const reserve = layer === 'ch.bafu.wrz-jagdbanngebiete_select';
      const name = areaName(reserve ? at.jb_name ?? at.label : at.wrz_name ?? at.label);
      const binding = str(at.schutzs_de) !== 'empfohlen';
      const code = str(at.bestimmung).toUpperCase();
      // a code without English here: FOEN's own (German) words, never a vaguer line
      const rule =
        RULES[code] ?? (str(at.best_de) || (binding ? 'Rules apply: check them before you go' : 'Please respect the rules on site'));
      const canton = url(at.url_kanton);
      const map = canton ? null : spot ? geoAdminMapUrl(layer, spot.lon, spot.lat) : null;
      area = {
        kind: reserve ? 'wildlifeReserve' : 'wildlifeZone',
        title: reserve ? 'Wildlife reserve' : binding ? 'Wildlife rest zone' : 'Wildlife rest zone (recommended)',
        name,
        rule,
        note: OTHER_RULES.has(code) ? firstSentences(at.zusatzinformation) : null,
        dates: protectionDates(at.schutzzeit),
        link: canton ?? map,
        linkText: canton ? 'Rules' : map ? 'Details on map.geo.admin.ch' : 'Rules',
      };
    }
    if (!area) continue;
    const key = `${area.kind}|${area.name}|${area.rule}|${area.dates}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(area);
  }
  return out.sort((x, y) => ORDER[x.kind] - ORDER[y.kind]);
}

/** The card's line under an area's title: "Keep to marked routes · 20 Dec – 30 Apr". */
export function areaLine(a: Pick<RestrictedArea, 'rule' | 'dates'>): string {
  return a.dates ? `${a.rule} · ${a.dates}` : a.rule;
}

// ─────────────── the tap lookup (browser) ───────────────

/** What a tap on the restricted layer found. */
export type RestrictedResult =
  | { state: 'none' }
  /** An area is drawn under the finger; its details are on their way. */
  | { state: 'loading' }
  | { state: 'found'; areas: RestrictedArea[] }
  /** An area is drawn under the finger, but its details didn't load. */
  | { state: 'unknown' };

/**
 * Whether the restricted layer's tile has a drawn pixel under lon/lat (within 2 px): true / false, or null when the
 * tile can't be read (no canvas, network). Browser only.
 */
export async function tilePixelHit(lon: number, lat: number, mapZoom: number, signal?: AbortSignal): Promise<boolean | null> {
  const t = restrictedTileFor(lon, lat, mapZoom);
  if (!t || typeof createImageBitmap !== 'function' || typeof document === 'undefined') return null;
  try {
    const res = await fetch(restrictedTileTemplate(tileBBox(t.x, t.y, t.z)), { signal });
    if (!res.ok) return null;
    const bmp = await createImageBitmap(await res.blob());
    // read the size first: close() sets an ImageBitmap's width and height to 0
    const { width: w, height: h } = bmp;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0);
    bmp.close?.();
    const sx = w / 256;
    const img = ctx.getImageData(0, 0, w, h);
    return alphaHit(img.data, w, h, Math.floor(t.px * sx), Math.floor(t.py * sx), Math.ceil(2 * sx));
  } catch {
    return null;
  }
}

/**
 * A tap on the restricted layer: the tile pixel first (no area drawn → 'none', no request to identify), then identify
 * (with a timeout). `onArea` fires as soon as the pixel says there is an area (the card can show "loading"). An area
 * whose details fail → 'unknown' ("check the rules on site"); if the tile couldn't be read either, there's no telling
 * → 'none'.
 */
export async function lookupRestricted(
  at: { lon: number; lat: number; zoom: number; bounds: [number, number, number, number]; width: number; height: number },
  opts: { signal?: AbortSignal; now?: Date; onArea?: () => void; timeoutMs?: number } = {},
): Promise<RestrictedResult> {
  // The tile is usually in the browser's cache already (the map just drew it); a slow one doesn't hold the tap up.
  const tileCtrl = new AbortController();
  const tileAbort = () => tileCtrl.abort();
  opts.signal?.addEventListener('abort', tileAbort);
  const tileTimer = setTimeout(tileAbort, TILE_TIMEOUT_MS);
  const pixel = await tilePixelHit(at.lon, at.lat, at.zoom, tileCtrl.signal).finally(() => {
    clearTimeout(tileTimer);
    opts.signal?.removeEventListener('abort', tileAbort);
  });
  if (pixel === false || opts.signal?.aborted) return { state: 'none' };
  if (pixel) opts.onArea?.();
  const ctrl = new AbortController();
  const abort = () => ctrl.abort();
  opts.signal?.addEventListener('abort', abort);
  const timer = setTimeout(abort, opts.timeoutMs ?? IDENTIFY_TIMEOUT_MS);
  try {
    const res = await fetch(identifyUrl(at.lon, at.lat, at), { signal: ctrl.signal });
    if (!res.ok) throw new Error(`identify ${res.status}`);
    const areas = parseIdentify(await res.json(), opts.now ?? new Date(), { lon: at.lon, lat: at.lat });
    if (areas.length) return { state: 'found', areas };
    return pixel ? { state: 'unknown' } : { state: 'none' };
  } catch {
    return pixel ? { state: 'unknown' } : { state: 'none' };
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', abort);
  }
}
