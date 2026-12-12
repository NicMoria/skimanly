// MapLibre's own bbox maths for {bbox-epsg-3857} (a maplibre-gl dependency; ships without types)
// @ts-expect-error no type declarations
import { getTileBBox } from '@mapbox/whoots-js';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import RestrictedCard from '../RestrictedCard';
import {
  RESTRICTED_LAYERS,
  RESTRICTED_MIN_ZOOM,
  alphaHit,
  areaLine,
  areaName,
  firstSentences,
  geoAdminMapUrl,
  identifyUrl,
  lv95,
  lookupRestricted,
  nextFiring,
  parseIdentify,
  protectionDates,
  restrictedTileFor,
  restrictedTileTemplate,
  tileBBox,
} from '../restricted';

// Trimmed from real api3.geo.admin.ch identify answers (12 Dec 2026; contact fields left out).
const WILDLIFE_ZONE = {
  layerBodId: 'ch.bafu.wrz-wildruhezonen_portal',
  layerName: 'Designated wildlife areas',
  featureId: 32059,
  attributes: {
    wrz_name: 'Engelberg (Nr. 21.Hofad-Bödmerbeg)',
    schutzs_de: 'rechtsverbindlich',
    bestimmung: 'R70',
    best_de: 'Zutrittsverbot abseits der eingezeichneten Wege, Leinenpflicht',
    schutzzeit: '01.12. - 30.04.',
    kanton: 'OW',
    url_kanton: 'https://www.ow.ch/de/verwaltung/dienstleistungen/?dienst_id=2069',
    label: 'Engelberg (Nr. 21.Hofad-Bödmerbeg)',
  },
};
const RESERVE = {
  layerBodId: 'ch.bafu.wrz-jagdbanngebiete_select',
  layerName: 'Wildlife reserves',
  featureId: 1237,
  attributes: {
    jb_name: 'Kärpf (Nr. 12.00)',
    schutzs_de: 'rechtsverbindlich',
    bestimmung: 'R170',
    best_de: 'Schneesportarten verboten ausserhalb markierter Pisten, Routen und Loipen',
    schutzzeit: '01.01.-31.12.',
    kanton: 'GL',
    url_kanton: 'https://www.bafu.admin.ch/jagdbanngebiete',
    label: 'Kärpf (Nr. 12.00)',
  },
};
const RESERVE_ROUTE = {
  layerBodId: 'ch.bafu.wrz-jagdbanngebiete_select',
  featureId: 47746,
  attributes: { weg_id: 59, wegtyp_de: 'Erlaubter Weg / Route', einschraenkungen: null, label: 59 },
};
const RECOMMENDED = {
  layerBodId: 'ch.bafu.wrz-wildruhezonen_portal',
  featureId: 1,
  attributes: {
    wrz_name: 'Gross Schiahorn',
    schutzs_de: 'empfohlen',
    bestimmung: 'E30',
    best_de: 'Bitte nicht betreten, durchqueren nur auf eingezeichneter Route, Hunde an der Leine führen',
    schutzzeit: '20.12. - 30.04.',
  },
};
const FIRING_UNDATED = {
  layerBodId: 'ch.vbs.schiessanzeigen',
  layerName: 'Published shooting range bulletins, hazard zones',
  featureId: '3103.080.01',
  attributes: {
    wochentag: null,
    belplan_id: '3103.080',
    bezeichnung: 'Chlialp',
    bezeichnung_ort: 'Spl Chlialp',
    url_de: 'https://www.armee.ch/schiessanzeigen/3103.080',
    url_en: 'https://www.armee.ch/shootingrangebulletin/3103.080',
    belegungsdatum: null,
    zeit_von: null,
    zeit_bis: null,
    kein_schiessen: null,
    label: 'Chlialp',
  },
};
const FIRING_DATED = (id: string) => ({
  layerBodId: 'ch.vbs.schiessanzeigen',
  featureId: id,
  attributes: {
    belplan_id: '1202.160',
    bezeichnung: 'Hinterrhein',
    url_en: 'https://www.armee.ch/shootingrangebulletin/1202.160',
    belegungsdatum: ['12.12.2026', '13.12.2026', '14.12.2026', '15.12.2026'],
    zeit_von: ['', '', '0730', '0730'],
    zeit_bis: ['', '', '1800', '2200'],
    wochentag: [6, 7, 1, 2],
    kein_schiessen: [true, true, false, false],
    pdf_en: ['https://api.zensa.vbs.admin.ch/en/1202.160/19315.pdf'],
  },
});

const NOW = new Date('2026-12-12T10:30:00Z'); // Sat 12 Dec, 11:30 in Zurich

describe('restricted areas: what a tap shows (identify results)', () => {
  it('reads a wildlife rest zone: rule in plain English, its dates and the canton’s page', () => {
    const [a] = parseIdentify({ results: [WILDLIFE_ZONE] }, NOW);
    expect(a).toEqual({
      kind: 'wildlifeZone',
      title: 'Wildlife rest zone',
      name: 'Engelberg (Hofad-Bödmerbeg)',
      rule: 'Keep to marked paths',
      note: null,
      dates: '1 Dec – 30 Apr',
      link: 'https://www.ow.ch/de/verwaltung/dienstleistungen/?dienst_id=2069',
      linkText: 'Rules',
    });
    expect(areaLine(a)).toBe('Keep to marked paths · 1 Dec – 30 Apr');
  });

  it('reads a wildlife reserve (all year), skipping the paths and routes through it', () => {
    const areas = parseIdentify({ results: [RESERVE_ROUTE, RESERVE, RESERVE_ROUTE] }, NOW);
    expect(areas).toHaveLength(1);
    expect(areas[0]).toMatchObject({
      kind: 'wildlifeReserve',
      title: 'Wildlife reserve',
      name: 'Kärpf',
      rule: 'Snow sports only on marked pistes, routes and trails',
      dates: 'All year',
    });
  });

  it('says when a zone is only recommended', () => {
    const [a] = parseIdentify({ results: [RECOMMENDED] }, NOW);
    expect(a.title).toBe('Wildlife rest zone (recommended)');
    expect(a.rule).toBe('Please keep out; cross only on the marked route');
    expect(areaLine(a)).toBe('Please keep out; cross only on the marked route · 20 Dec – 30 Apr');
    expect(a.link).toBeNull();
  });

  it('a firing area: check the published dates, the next firing day when listed, the VBS notice', () => {
    const [plain] = parseIdentify({ results: [FIRING_UNDATED] }, NOW);
    expect(plain).toMatchObject({
      kind: 'firing',
      title: 'Military firing area',
      name: 'Chlialp',
      rule: 'Check the published firing dates before you go.',
      dates: null,
      nextFiring: null,
      link: 'https://www.armee.ch/shootingrangebulletin/3103.080',
      linkText: 'Firing notice',
    });
    // the same zone in several parts: once
    const dated = parseIdentify({ results: [FIRING_DATED('1202.160.01'), FIRING_DATED('1202.160.03')] }, NOW);
    expect(dated).toHaveLength(1);
    expect(dated[0].nextFiring).toBe('Mon 14 Dec, 07:30–18:00');
  });

  it('puts firing first, then wildlife zones, then reserves', () => {
    const kinds = parseIdentify({ results: [RESERVE, WILDLIFE_ZONE, FIRING_UNDATED] }, NOW).map((a) => a.kind);
    expect(kinds).toEqual(['firing', 'wildlifeZone', 'wildlifeReserve']);
  });

  it('gives nothing for anything else, and never a link that isn’t https', () => {
    expect(parseIdentify(null, NOW)).toEqual([]);
    expect(parseIdentify({ results: 'x' }, NOW)).toEqual([]);
    expect(parseIdentify({ results: [{ layerBodId: 'ch.other', attributes: {} }, { attributes: null }, 3] }, NOW)).toEqual([]);
    const evil = { ...WILDLIFE_ZONE, attributes: { ...WILDLIFE_ZONE.attributes, url_kanton: 'javascript:alert(1)' } };
    expect(parseIdentify({ results: [evil] }, NOW)[0].link).toBeNull();
    // a code without English here: FOEN's own words, not a vaguer line; without them, the generic one
    const unknownCode = { ...WILDLIFE_ZONE, attributes: { ...WILDLIFE_ZONE.attributes, bestimmung: 'R999' } };
    expect(parseIdentify({ results: [unknownCode] }, NOW)[0].rule).toBe(WILDLIFE_ZONE.attributes.best_de);
    const bare = { ...WILDLIFE_ZONE, attributes: { ...WILDLIFE_ZONE.attributes, bestimmung: 'R999', best_de: ' ' } };
    expect(parseIdentify({ results: [bare] }, NOW)[0].rule).toBe('Rules apply: check them before you go');
  });

  it('knows the no-entry codes R40 and R140 (regression: they fell back to "Rules apply")', () => {
    const zone = (bestimmung: string, best_de: string) => ({
      ...WILDLIFE_ZONE,
      attributes: { ...WILDLIFE_ZONE.attributes, bestimmung, best_de },
    });
    const [r40] = parseIdentify({ results: [zone('R40', 'Zutrittsverbot, durchqueren auf eingezeichneter Route gestattet')] }, NOW);
    expect(r40.rule).toBe('No entry; crossing on the marked route allowed');
    const [r140] = parseIdentify({ results: [zone('R140', 'Wintersportverbot')] }, NOW);
    expect(r140.rule).toBe('No winter sports');
  });

  it('"other rules" zones: may be no entry, the canton’s own words, and a map link where the canton gives none (regression)', () => {
    // Bedra- und Steinschlagwald, Flüela (Davos): R900, no canton page, the rule is in zusatzinformation (12 Dec 2026)
    const BEDRA = {
      layerBodId: 'ch.bafu.wrz-wildruhezonen_portal',
      featureId: 31551,
      attributes: {
        wrz_name: 'Bedra- und Steinschlagwald, Flüela',
        schutzs_de: 'rechtsverbindlich',
        bestimmung: 'R900',
        best_de: 'Andere Bestimmung',
        schutzzeit: '20.12. - 30.04.',
        zusatzinformation: 'Zutrittsverbot, durchqueren auf Wanderweg zu Fuss ohne Schneesportgeräte erlaubt',
        kanton: 'GR',
        url_kanton: null,
      },
    };
    const SPOT = { lon: 9.86976, lat: 46.80989 };
    const [a] = parseIdentify({ results: [BEDRA] }, NOW, SPOT);
    expect(a.rule).toBe('Special rules, may be no entry: check them before you go');
    expect(a.note).toBe('Zutrittsverbot, durchqueren auf Wanderweg zu Fuss ohne Schneesportgeräte erlaubt');
    expect(a.dates).toBe('20 Dec – 30 Apr');
    // the tapped spot on map.geo.admin.ch with the zone's layer (LV95, swisstopo's formulas, ~1 m)
    expect(a.link).toBe(
      'https://map.geo.admin.ch/#/map?lang=en&center=2785529,1187178&z=8&layers=ch.bafu.wrz-wildruhezonen_portal&crosshair=marker',
    );
    expect(a.linkText).toBe('Details on map.geo.admin.ch');
    // with a canton page: that one
    const withUrl = { ...BEDRA, attributes: { ...BEDRA.attributes, url_kanton: 'https://www.gr.ch/wildruhe' } };
    expect(parseIdentify({ results: [withUrl] }, NOW, SPOT)[0]).toMatchObject({ link: 'https://www.gr.ch/wildruhe', linkText: 'Rules' });
    // without the spot (or a canton page): no link, and nothing made up
    expect(parseIdentify({ results: [BEDRA] }, NOW)[0].link).toBeNull();
    // codes with English rules carry no note
    expect(parseIdentify({ results: [WILDLIFE_ZONE] }, NOW)[0].note).toBeNull();
    // the card shows the note
    const card = renderToStaticMarkup(createElement(RestrictedCard, { result: { state: 'found', areas: [a] }, onClose: () => undefined }));
    expect(card).toContain('Zutrittsverbot, durchqueren auf Wanderweg');
    expect(card).toContain('Details on map.geo.admin.ch');
  });

  it('shortens the canton’s text to its first sentence (two if the first is short), never at a date or abbreviation', () => {
    expect(firstSentences('Zutrittsverbot vom 20. Dezember – 30. April. Davon ausgenommen sind die im Plan gekennzeichneten Routen.')).toBe(
      'Zutrittsverbot vom 20. Dezember – 30. April.',
    );
    expect(
      firstSentences('Allgemeine Schutzbestimmungen.  Wegegebot vom 01.12. bis 30.04., Leinenpflicht für Hunde. Campieren verboten.'),
    ).toBe('Allgemeine Schutzbestimmungen. Wegegebot vom 01.12. bis 30.04., Leinenpflicht für Hunde.');
    expect(firstSentences('Divieto di arramp (B), Divieto arramp. ult. 3 l. (A), divieto gen. apertura nuove vie.  ')).toBe(
      'Divieto di arramp (B), Divieto arramp. ult. 3 l. (A), divieto gen. apertura nuove vie.',
    );
    const long = firstSentences('Wort '.repeat(80));
    expect(long!.length).toBeLessThanOrEqual(200);
    expect(long!.endsWith('…')).toBe(true);
    expect(firstSentences(' ')).toBeNull();
    expect(firstSentences(null)).toBeNull();
  });

  it('converts WGS84 to LV95 as swisstopo’s formulas do (their worked example, within 1 m)', () => {
    const [e, n] = lv95(8 + 43 / 60 + 49.79 / 3600, 46 + 2 / 60 + 38.87 / 3600);
    expect(Math.abs(e - 2700000)).toBeLessThan(1);
    expect(Math.abs(n - 1100000)).toBeLessThan(1);
    expect(geoAdminMapUrl('x', NaN, 46)).toBeNull();
  });

  it('reads the protection periods SLF-style in plain English, or not at all', () => {
    expect(protectionDates('20.12. - 30.04.')).toBe('20 Dec – 30 Apr');
    expect(protectionDates('01.12. – 30.04.')).toBe('1 Dec – 30 Apr');
    expect(protectionDates('16.12 - 31.03.')).toBe('16 Dec – 31 Mar');
    expect(protectionDates('01.01. - 30.04..')).toBe('1 Jan – 30 Apr');
    expect(protectionDates('01.01.-31.12.')).toBe('All year');
    expect(protectionDates('16.12. bis Ende Skisaison.')).toBe('16 Dec – end of ski season');
    expect(protectionDates('01.12. bis Ostern.')).toBe('1 Dec – Easter');
    expect(protectionDates('Skisaison.')).toBe('Ski season');
    expect(protectionDates('En cas de neige.')).toBe('When there is snow');
    expect(protectionDates('ganzjährig/Wintersport: während Betriebszeiten der Bahn.')).toBeNull();
    expect(protectionDates('32.13. - 30.04.')).toBeNull();
    expect(protectionDates(null)).toBeNull();
  });

  it('names areas without their register number', () => {
    expect(areaName('Kärpf (Nr. 12.00)')).toBe('Kärpf');
    expect(areaName('Engelberg (Nr. 21.Hofad-Bödmerbeg)')).toBe('Engelberg (Hofad-Bödmerbeg)');
    expect(areaName('Piz Ela')).toBe('Piz Ela');
    expect(areaName(undefined)).toBe('');
  });

  it('finds the next firing day from today (Zurich), skipping days without firing', () => {
    const a = FIRING_DATED('x').attributes;
    expect(nextFiring(a, NOW)).toBe('Mon 14 Dec, 07:30–18:00');
    expect(nextFiring(a, new Date('2026-12-14T06:00:00Z'))).toBe('Today, 07:30–18:00');
    expect(nextFiring(a, new Date('2026-12-15T23:30:00Z'))).toBeNull(); // 16 Dec in Zurich: nothing listed after
    // today's firing is over (Mon 14 Dec, 19:00 in Zurich): the next one is shown, never the finished one
    expect(nextFiring(a, new Date('2026-12-14T16:59:00Z'))).toBe('Today, 07:30–18:00');
    expect(nextFiring(a, new Date('2026-12-14T18:00:00Z'))).toBe('Tue 15 Dec, 07:30–22:00');
    expect(nextFiring(a, new Date('2026-12-15T21:30:00Z'))).toBeNull(); // Tue 22:30: the last listed day is over
    // no end time: today stays listed all day
    expect(nextFiring({ ...a, zeit_bis: null }, new Date('2026-12-14T20:00:00Z'))).toBe('Today');
    expect(nextFiring({ ...a, zeit_von: null }, NOW)).toBe('Mon 14 Dec');
    expect(nextFiring({ belegungsdatum: null }, NOW)).toBeNull();
  });
});

describe('restricted areas: tiles and the identify request', () => {
  it('asks one WMS image per tile with the three layers, firing zones on top', () => {
    const t = restrictedTileTemplate();
    expect(t).toMatch(/^https:\/\/wms\.geo\.admin\.ch\/\?/);
    expect(t).toContain('BBOX={bbox-epsg-3857}');
    expect(t).toContain(`LAYERS=${RESTRICTED_LAYERS.join(',')}`);
    expect(RESTRICTED_LAYERS.at(-1)).toBe('ch.vbs.schiessanzeigen');
    expect(t).toContain('CRS=EPSG%3A3857');
    expect(t).toContain('WIDTH=256&HEIGHT=256');
    expect(t).toContain('TRANSPARENT=true');
    // from where the danger fill under them is a faint tint (map-cleanup.test.ts checks the colours)
    expect(RESTRICTED_MIN_ZOOM).toBe(11.5);
  });

  it('computes a tile’s bbox exactly as MapLibre does (same URL: the browser cache and CDN hit)', () => {
    for (const [x, y, z] of [
      [0, 0, 0],
      [1070, 720, 11],
      [4288, 2885, 13],
      [137150, 92271, 18],
    ]) {
      expect(tileBBox(x, y, z)).toBe(getTileBBox(x, y, z));
    }
  });

  it('finds the tile MapLibre shows (256 px raster: round(zoom + 1)) and the pixel under a point', () => {
    const t = restrictedTileFor(9.83, 46.8, 12.4)!;
    expect(t.z).toBe(13);
    // the point lies inside the tile's bbox, at its pixel
    const [x0, y0, x1, y1] = tileBBox(t.x, t.y, t.z).split(',').map(Number);
    const R = 6378137;
    const mx = (R * 9.83 * Math.PI) / 180;
    const my = R * Math.log(Math.tan(Math.PI / 4 + (46.8 * Math.PI) / 360));
    expect(Math.floor(((mx - x0) / (x1 - x0)) * 256)).toBe(t.px);
    expect(Math.floor(((y1 - my) / (y1 - y0)) * 256)).toBe(t.py);
    expect(restrictedTileFor(9.83, 46.8, 30)!.z).toBe(18);
    expect(restrictedTileFor(NaN, 46.8, 12)).toBeNull();
  });

  it('hits an area pixel within a finger’s couple of pixels, not a blank one', () => {
    const w = 8;
    const img = new Uint8ClampedArray(w * w * 4);
    img[(3 * w + 6) * 4 + 3] = 160; // one drawn pixel at (6, 3)
    expect(alphaHit(img, w, w, 6, 3)).toBe(true);
    expect(alphaHit(img, w, w, 4, 3)).toBe(true); // 2 px away
    expect(alphaHit(img, w, w, 2, 3)).toBe(false);
    expect(alphaHit(img, w, w, 0, 0)).toBe(false);
    img[(3 * w + 6) * 4 + 3] = 10; // antialiasing dust
    expect(alphaHit(img, w, w, 6, 3)).toBe(false);
  });

  it('asks identify for the point only, the three layers, in English, without geometry', () => {
    const u = new URL(identifyUrl(9.8, 46.8, { bounds: [9.7, 46.7, 9.9, 46.9], width: 375, height: 812 }));
    expect(u.origin + u.pathname).toBe('https://api3.geo.admin.ch/rest/services/all/MapServer/identify');
    const q = Object.fromEntries(u.searchParams);
    expect(q).toEqual({
      geometryType: 'esriGeometryPoint',
      geometry: '9.8,46.8',
      sr: '4326',
      layers: `all:${RESTRICTED_LAYERS.join(',')}`,
      mapExtent: '9.7,46.7,9.9,46.9',
      imageDisplay: '375,812,96',
      tolerance: '4',
      returnGeometry: 'false',
      lang: 'en',
    });
  });
});

describe('restricted areas: a tap', () => {
  const AT = { lon: 9.8, lat: 46.8, zoom: 12, bounds: [9.7, 46.7, 9.9, 46.9] as [number, number, number, number], width: 375, height: 812 };
  /** The browser's image decoding, with every tile pixel drawn (alpha) or blank. */
  const browserTile = (alpha: number) => {
    // like the browser's: close() sets the size to 0
    vi.stubGlobal('createImageBitmap', async () => {
      const bmp = { width: 256, height: 256, close: () => Object.assign(bmp, { width: 0, height: 0 }) };
      return bmp;
    });
    vi.stubGlobal('document', {
      createElement: () => ({
        getContext: () => ({
          drawImage: () => undefined,
          getImageData: () => ({ data: new Uint8ClampedArray(256 * 256 * 4).fill(alpha) }),
        }),
      }),
    });
  };
  const fetchWith = (identify: () => Promise<Response>) => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
      calls.push(url);
      if (url.startsWith('https://wms.geo.admin.ch/')) return Promise.resolve(new Response(new Blob(['png'])));
      return new Promise<Response>((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        identify().then(resolve, reject);
      });
    });
    return calls;
  };
  afterEach(() => vi.unstubAllGlobals());

  it('asks nothing more where no area is drawn', async () => {
    browserTile(0);
    const calls = fetchWith(async () => Response.json({ results: [WILDLIFE_ZONE] }));
    const onArea = vi.fn();
    expect(await lookupRestricted(AT, { onArea })).toEqual({ state: 'none' });
    expect(calls).toHaveLength(1); // the tile only
    expect(onArea).not.toHaveBeenCalled();
  });

  it('shows the area’s rules when geo.admin answers', async () => {
    browserTile(255);
    const calls = fetchWith(async () => Response.json({ results: [WILDLIFE_ZONE] }));
    const onArea = vi.fn();
    const r = await lookupRestricted(AT, { onArea, now: NOW });
    expect(onArea).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ state: 'found', areas: [{ title: 'Wildlife rest zone', rule: 'Keep to marked paths' }] });
    expect(calls[1]).toMatch(/^https:\/\/api3\.geo\.admin\.ch\/rest\/services\/all\/MapServer\/identify\?/);
  });

  it('says "restricted area, check the rules on site" when the details fail or take too long', async () => {
    browserTile(255);
    fetchWith(async () => new Response('', { status: 500 }));
    expect(await lookupRestricted(AT)).toEqual({ state: 'unknown' });
    fetchWith(() => new Promise<Response>(() => undefined)); // never answers
    const t0 = Date.now();
    expect(await lookupRestricted(AT, { timeoutMs: 30 })).toEqual({ state: 'unknown' });
    expect(Date.now() - t0).toBeLessThan(1000);
    fetchWith(async () => Response.json({ results: [] }));
    expect(await lookupRestricted(AT)).toEqual({ state: 'unknown' });
  });

  it('without the tile, only what identify finds (nothing → a plain tap)', async () => {
    // no image decoding (server, old browser): the pixel can't tell
    const calls = fetchWith(async () => Response.json({ results: [] }));
    expect(await lookupRestricted(AT)).toEqual({ state: 'none' });
    expect(calls).toHaveLength(1);
    fetchWith(async () => Response.json({ results: [FIRING_UNDATED] }));
    expect(await lookupRestricted(AT, { now: NOW })).toMatchObject({ state: 'found', areas: [{ kind: 'firing' }] });
  });

  it('stops when the tap is superseded', async () => {
    browserTile(255);
    fetchWith(() => new Promise<Response>(() => undefined));
    const ctrl = new AbortController();
    const p = lookupRestricted(AT, { signal: ctrl.signal });
    setTimeout(() => ctrl.abort(), 10);
    expect((await p).state).not.toBe('found');
  });
});
