/**
 * Google encoded polylines (precision 1e-5°), the format of the route lines in /data/tour-lines.json
 * (written by scripts/lines.mjs). Returns [lon, lat] pairs, ready for GeoJSON. Malformed input stops early
 * instead of throwing, so one bad line can't take the map down.
 */
export function decodePolyline(str: string): [number, number][] {
  const out: [number, number][] = [];
  const len = str.length;
  let i = 0;
  let lat = 0;
  let lon = 0;
  const next = (): number | null => {
    let shift = 0;
    let result = 0;
    let b: number;
    do {
      if (i >= len) return null;
      b = str.charCodeAt(i++) - 63;
      if (b < 0 || b > 63) return null;
      result |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && shift < 35);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < len) {
    const dLat = next();
    const dLon = next();
    if (dLat === null || dLon === null) break;
    lat += dLat;
    lon += dLon;
    out.push([lon / 1e5, lat / 1e5]);
  }
  return out;
}
