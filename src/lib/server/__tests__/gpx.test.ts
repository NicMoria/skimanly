import { describe, expect, it } from 'vitest';
import { gpxFileName, tourToGpx, xmlEscape } from '../../gpx';
import type { TourDetail } from '../../types';

const detail: TourDetail = {
  id: 'st-123',
  name: 'Wildhorn & Co <Test>',
  route: 'Von der Iffigenalp über "Chilchli"',
  difficulty: 'WS+',
  time: '5 h',
  km: 12.3,
  gain: 1664,
  sacUrl: 'https://www.sac-cas.ch/de/huetten-und-touren/sac-tourenportal/wildhorn-123/?a=1&b=2',
  start: { lat: 46.3889, lon: 7.4167, label: 'Iffigenalp', el: 1584 },
  summit: { lat: 46.35475540161133, lon: 7.360815525054932, label: 'Wildhorn', el: 3248 },
  lat: [46.3889, 46.375, 46.35475540161133],
  lon: [7.4167, 7.4, 7.360815525054932],
  el: [1584, 2065.4, 3248],
  d: [0, 1800, 12300],
  asp: [0, 1, 2],
  sc: [0, 1, 2],
  nc: [0, 1, 2],
  ri: [0, 0, 0],
  wz: [],
  stations: [],
};

describe('gpx', () => {
  it('escapes XML', () => {
    expect(xmlEscape(`a&b<c>"d"'e'\u0001`)).toBe('a&amp;b&lt;c&gt;&quot;d&quot;&apos;e&apos;');
  });

  it('produces GPX 1.1 with metadata, start/summit waypoints and a track with elevations', () => {
    const gpx = tourToGpx(detail);
    expect(gpx.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Shredtopia"')).toBe(true);
    expect(gpx).toContain('<name>Wildhorn &amp; Co &lt;Test&gt; – Von der Iffigenalp über &quot;Chilchli&quot;</name>');
    expect(gpx).toContain('<wpt lat="46.3889" lon="7.4167">\n    <ele>1584</ele>\n    <name>Iffigenalp</name>');
    expect(gpx).toContain('<wpt lat="46.354755" lon="7.360816">\n    <ele>3248</ele>\n    <name>Wildhorn</name>');
    expect(gpx.match(/<trkpt /g)).toHaveLength(3);
    expect(gpx).toContain('<trkpt lat="46.375" lon="7.4"><ele>2065</ele></trkpt>');
    expect(gpx).toContain('<link href="https://www.sac-cas.ch/de/huetten-und-touren/sac-tourenportal/wildhorn-123/?a=1&amp;b=2">');
    expect(gpx).toContain('<desc>SAC WS+ · 1664 m ascent · 12.3 km · 5 h</desc>');
    expect(gpx.trim().endsWith('</gpx>')).toBe(true);
    // Element order inside metadata must follow the GPX 1.1 schema: name, desc, author, copyright, link.
    const meta = gpx.slice(gpx.indexOf('<metadata>'), gpx.indexOf('</metadata>'));
    expect(meta.indexOf('<name>')).toBeLessThan(meta.indexOf('<desc>'));
    expect(meta.indexOf('<desc>')).toBeLessThan(meta.indexOf('<copyright'));
    expect(meta.indexOf('<copyright')).toBeLessThan(meta.indexOf('<link'));
  });

  it('handles an empty track and missing elevations', () => {
    const gpx = tourToGpx({ ...detail, lat: [46.1], lon: [7.1], el: [], sacUrl: '' });
    expect(gpx).toContain('<trkpt lat="46.1" lon="7.1"/>');
    expect(gpx).not.toContain('<link');
  });

  it('builds an ASCII file name', () => {
    expect(gpxFileName({ id: 'st-1', name: 'Piz Kesch', route: 'Von der Kesch-Hütte über den Porchabellagletscher' })).toBe(
      'piz-kesch-von-der-kesch-huette-ueber-den-porchabellagletscher.gpx',
    );
    expect(gpxFileName({ id: 'st-2', name: 'Dent Blanche', route: 'Cabane de la Tsa (Évolène)' })).toBe(
      'dent-blanche-cabane-de-la-tsa-evolene.gpx',
    );
    expect(gpxFileName({ id: 'st-3', name: '—', route: '' })).toBe('st-3.gpx');
  });
});
