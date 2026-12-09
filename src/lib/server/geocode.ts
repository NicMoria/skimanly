/**
 * GeoAdmin SearchServer → GeocodeResponse (src/lib/types.ts).
 * https://api3.geo.admin.ch/rest/services/ech/SearchServer?searchText=…&type=locations&sr=4326
 */
import type { GeocodeKind, GeocodeResponse, GeocodeResult } from '@/lib/types';
import { fetchJson } from './http';
import { Memo } from './memo';

export const GEOCODE_MIN = 2;
export const GEOCODE_MAX = 80;
export const GEOCODE_LIMIT = 8;
/** Gazetteer (swissNAMES3D: peaks, huts, passes, places …), municipalities, postcodes. Addresses/parcels are noise here. */
const ORIGINS = 'zipcode,gg25,gazetteer';
/** Feature classes that are never useful for a ski tourer looking for a place. */
const SKIP_CLASSES = new Set(['TLM_STRASSE', 'TLM_EISENBAHN', 'TLM_NUTZUNGSAREAL', 'TLM_EINZELOBJEKT', 'TLM_FREIZEITAREAL']);
const HUT_RE = /h(ü|ue)tte|cabane|capanna|chamanna|rifugio|refuge|biwak|bivacco|bivouac|\bSAC\b|\bCAS\b/i;

export function parseGeocodeQuery(sp: URLSearchParams): { ok: true; q: string } | { ok: false; error: string } {
  const q = (sp.get('q') ?? '').replace(/\s+/g, ' ').trim();
  if (q.length < GEOCODE_MIN) return { ok: false, error: `q must be at least ${GEOCODE_MIN} characters` };
  if (q.length > GEOCODE_MAX) return { ok: false, error: `q must be at most ${GEOCODE_MAX} characters` };
  return { ok: true, q };
}

export function searchUrl(q: string): string {
  const u = new URL('https://api3.geo.admin.ch/rest/services/ech/SearchServer');
  u.searchParams.set('searchText', q);
  u.searchParams.set('type', 'locations');
  u.searchParams.set('origins', ORIGINS);
  u.searchParams.set('limit', '20'); // over-fetch, then filter + de-duplicate down to GEOCODE_LIMIT
  u.searchParams.set('sr', '4326');
  // Feature-type names inside <i>…</i> are localised by Accept-Language; pin German so kindOf() is deterministic.
  u.searchParams.set('lang', 'de');
  return u.toString();
}

interface GeoAdminResult {
  attrs?: {
    label?: string;
    lat?: unknown;
    lon?: unknown;
    origin?: string;
    objectclass?: string;
  };
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };

function decodeEntities(s: string): string {
  return s.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, e: string) => ENTITIES[e] ?? _);
}

/** "<i>Alpiner Gipfel</i> <b>Wildhorn</b> (BE) - Lauenen" → { type: "Alpiner Gipfel", label: "Wildhorn (BE) - Lauenen" } */
export function cleanLabel(raw: string): { type: string; label: string; name: string } {
  const typeMatch = /<i>([\s\S]*?)<\/i>/i.exec(raw);
  const nameMatch = /<b>([\s\S]*?)<\/b>/i.exec(raw);
  const strip = (s: string) =>
    decodeEntities(s.replace(/<[^>]*>/g, ''))
      .replace(/\s+/g, ' ')
      .trim();
  const label = strip(raw.replace(/<i>[\s\S]*?<\/i>/gi, ''))
    .replace(/\(\s*\)/g, '') // "() - " when canton is unknown
    .replace(/\s+-\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { type: typeMatch ? strip(typeMatch[1]) : '', label, name: nameMatch ? strip(nameMatch[1]) : label };
}

export function kindOf(origin: string, objectclass: string, type: string, name: string): GeocodeKind {
  if (origin === 'zipcode') return 'postcode';
  if (origin === 'gg25') return 'municipality';
  const oc = objectclass.toUpperCase();
  const t = type.toLowerCase();
  if (HUT_RE.test(name) && (oc === 'TLM_GEBAEUDE' || oc === 'TLM_FLURNAME' || oc === '')) return 'hut';
  // Type names are German (lang=de); English/French/Italian variants are matched too in case the API ignores it.
  if (/pass|joch|furgga|\bcol\b|passo/.test(t)) return 'pass';
  if (/gipfel|h(ü|ue)gel|felskopf|massiv|peak|summit|hill|sommet|cima|vetta/.test(t)) return 'peak';
  if (/gletscher|glacier|ghiacciaio/.test(t)) return 'glacier';
  if (/\bsee\b|seeteil|weiher|stausee|\blake\b|\blac\b|\blago\b/.test(t) || oc === 'TLM_STEHENDES_GEWAESSER') return 'lake';
  if (oc === 'TLM_SIEDLUNGSNAME') return 'place';
  if (oc === 'TLM_HALTESTELLE') return 'station';
  if (oc === 'TLM_UEBRIGE_BAHN') return 'lift';
  if (oc === 'TLM_GEBAEUDE') return 'building';
  return 'area';
}

/** Lower tier first. Stable sort keeps GeoAdmin's relevance order within a tier. */
const TIER: Record<GeocodeKind, number> = {
  municipality: 0,
  postcode: 0,
  place: 0,
  peak: 0,
  hut: 0,
  pass: 0,
  glacier: 0,
  lake: 1,
  area: 1,
  station: 2,
  lift: 2,
  building: 2,
};

export function toGeocodeResponse(raw: unknown): GeocodeResponse {
  const list: GeoAdminResult[] = Array.isArray((raw as { results?: unknown })?.results)
    ? ((raw as { results: GeoAdminResult[] }).results)
    : [];
  const seen = new Set<string>();
  const results: GeocodeResult[] = [];
  for (const r of list) {
    const a = r?.attrs;
    if (!a || typeof a.label !== 'string') continue;
    const lat = a.lat;
    const lon = a.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const objectclass = typeof a.objectclass === 'string' ? a.objectclass : '';
    if (SKIP_CLASSES.has(objectclass.toUpperCase())) continue;
    const { type, label, name } = cleanLabel(a.label);
    if (!label) continue;
    // swissNAMES3D often lists the same hut twice ("Gebaeude" + "Gebaeude Einzelhaus") a few metres apart.
    const key = `${label.toLowerCase()}|${lat.toFixed(2)}|${lon.toFixed(2)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({
      label,
      lat: Math.round(lat * 1e5) / 1e5,
      lon: Math.round(lon * 1e5) / 1e5,
      kind: kindOf(typeof a.origin === 'string' ? a.origin : '', objectclass, type, name),
    });
  }
  // Cable-car stops and buildings crowd out places and peaks ("Zermatt" → 6 lift stations); push them down.
  results.sort((x, y) => TIER[x.kind] - TIER[y.kind]);
  return { results: results.slice(0, GEOCODE_LIMIT) };
}

const memo = new Memo<GeocodeResponse>({ ttlMs: 6 * 3600_000, staleOnErrorMs: 24 * 3600_000, maxEntries: 300 });

/** `beforeFetch` runs only when GeoAdmin is actually called (not for memo hits); it may throw to refuse. */
export async function geocode(q: string, beforeFetch?: () => void): Promise<GeocodeResponse> {
  return memo.get(q.toLowerCase(), async () => {
    beforeFetch?.();
    return toGeocodeResponse(await fetchJson(searchUrl(q), { timeoutMs: 8_000 }));
  });
}
