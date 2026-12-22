/**
 * GPX 1.1 export of a static tour (TourDetail → .gpx string). Isomorphic: no DOM / Node APIs,
 * so the client can build a Blob and download it directly.
 *
 *   const gpx = tourToGpx(detail);
 *   const url = URL.createObjectURL(new Blob([gpx], { type: 'application/gpx+xml' }));
 *   // <a href={url} download={gpxFileName(detail)}>
 */
import type { TourDetail } from '@/lib/types';

export const GPX_MIME = 'application/gpx+xml';

/** Escape text for XML element content and attribute values; drops characters illegal in XML 1.0. */
export function xmlEscape(s: string): string {
  return String(s)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

const coord = (v: number) => (Math.round(v * 1e6) / 1e6).toString();
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function wpt(lat: number, lon: number, el: number | undefined, name: string, sym: string, type: string): string {
  return (
    `  <wpt lat="${coord(lat)}" lon="${coord(lon)}">\n` +
    (isNum(el) ? `    <ele>${Math.round(el)}</ele>\n` : '') +
    `    <name>${xmlEscape(name)}</name>\n` +
    `    <sym>${sym}</sym>\n` +
    `    <type>${type}</type>\n` +
    `  </wpt>\n`
  );
}

/** Full title, e.g. "Wildhorn – Von der Iffigenalp". */
export function tourTitle(detail: Pick<TourDetail, 'name' | 'route'>): string {
  const name = (detail.name || 'Tour').trim();
  const route = (detail.route || '').trim();
  return route ? `${name} – ${route}` : name;
}

/** `turnaround`: the track ends where you turn around (your own version of the tour), not at the summit. */
export function tourToGpx(detail: TourDetail, opts: { turnaround?: boolean } = {}): string {
  const title = tourTitle(detail);
  const descParts = [
    detail.difficulty && `SAC ${detail.difficulty}`,
    isNum(detail.gain) && detail.gain > 0 && `${Math.round(detail.gain)} m ascent`,
    isNum(detail.km) && detail.km > 0 && `${detail.km} km`,
    detail.time && detail.time,
  ].filter(Boolean);
  const desc = descParts.join(' · ');

  const n = Math.min(detail.lat?.length ?? 0, detail.lon?.length ?? 0);
  let pts = '';
  for (let i = 0; i < n; i++) {
    const lat = detail.lat[i];
    const lon = detail.lon[i];
    if (!isNum(lat) || !isNum(lon)) continue;
    const el = detail.el?.[i];
    pts += isNum(el)
      ? `      <trkpt lat="${coord(lat)}" lon="${coord(lon)}"><ele>${Math.round(el)}</ele></trkpt>\n`
      : `      <trkpt lat="${coord(lat)}" lon="${coord(lon)}"/>\n`;
  }

  const link = detail.sacUrl && /^https?:\/\//i.test(detail.sacUrl) ? detail.sacUrl : '';
  const start = detail.start;
  const summit = detail.summit;

  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<gpx version="1.1" creator="Shredtopia" xmlns="http://www.topografix.com/GPX/1/1" ` +
    `xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" ` +
    `xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">\n` +
    `  <metadata>\n` +
    `    <name>${xmlEscape(title)}</name>\n` +
    (desc ? `    <desc>${xmlEscape(desc)}</desc>\n` : '') +
    `    <copyright author="swisstopo"/>\n` +
    (link ? `    <link href="${xmlEscape(link)}"><text>SAC Tourenportal</text></link>\n` : '') +
    `  </metadata>\n` +
    (start && isNum(start.lat) && isNum(start.lon)
      ? wpt(start.lat, start.lon, start.el, start.label || 'Start', 'Flag, Green', 'start')
      : '') +
    (summit && isNum(summit.lat) && isNum(summit.lon)
      ? opts.turnaround
        ? wpt(summit.lat, summit.lon, summit.el, summit.label || 'Turn around', 'Flag, Red', 'turnaround')
        : wpt(summit.lat, summit.lon, summit.el, summit.label || detail.name || 'Summit', 'Summit', 'summit')
      : '') +
    `  <trk>\n` +
    `    <name>${xmlEscape(title)}</name>\n` +
    (desc ? `    <desc>${xmlEscape(desc)}</desc>\n` : '') +
    `    <type>ski touring</type>\n` +
    `    <trkseg>\n` +
    pts +
    `    </trkseg>\n` +
    `  </trk>\n` +
    `</gpx>\n`
  );
}

/**
 * ASCII-safe file name, e.g. "wildhorn-von-der-iffigenalp.gpx". `suffix` (e.g. "turn around at 2400 m") is added
 * after the title is shortened, so it is never cut off.
 */
export function gpxFileName(detail: Pick<TourDetail, 'name' | 'route' | 'id'>, suffix?: string): string {
  const base = slug(tourTitle(detail)).slice(0, 80).replace(/-+$/g, '');
  const tail = suffix ? slug(suffix) : '';
  const name = base || (detail.id ? String(detail.id).replace(/[^a-z0-9-]/gi, '') : '') || 'skitour';
  return `${tail ? `${name}-${tail}` : name}.gpx`;
}

function slug(s: string): string {
  return s
    .replace(/[äÄ]/g, (c) => (c === 'ä' ? 'ae' : 'Ae'))
    .replace(/[öÖ]/g, (c) => (c === 'ö' ? 'oe' : 'Oe'))
    .replace(/[üÜ]/g, (c) => (c === 'ü' ? 'ue' : 'Ue'))
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
