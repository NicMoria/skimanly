/**
 * Shared data contract for Skitour v2.
 *
 * STATIC  (built once by scripts/build-tours.mjs, committed to public/data/):
 *   - tours-index.json   → TourIndexFile   (all tours, small, for map + list + risk)
 *   - tours/{id}.json    → TourDetail      (one file per tour, loaded on tap)
 *   - regions.geojson    → SLF/EAWS micro-region polygons (properties.id = "CH-1243")
 *
 * LIVE (fetched at runtime through our API routes, CDN-cached):
 *   - /api/bulletin  → BulletinSummary   (SLF avalanche bulletin, compacted)
 *   - /api/weather   → WeatherForecast   (Open-Meteo, per tour summit or network-section top)
 *   - /api/snow      → SnowReport        (SLF IMIS stations, latest snow depth)
 *   - /api/guide     → streamed text     (optional Claude briefing; GET → GuideStatus)
 */

// ─────────────────────────── basics ───────────────────────────

export type Aspect = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';
/** Index order used everywhere an aspect is stored as a number: N=0, NE=1 … NW=7. -1 = flat, or ambiguous on steep
 * ground (opposed faces, e.g. a ridge or gully); the risk engine rates -1 as ANY aspect. */
export const ASPECTS: Aspect[] = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

/**
 * Slope classes, identical to swisstopo layer ch.swisstopo.hangneigung-ueber_30
 * (derived from swissALTI3D, 10 m):
 *   0 = < 30°, 1 = 30–35°, 2 = 35–40°, 3 = 40–45°, 4 = 45–50°, 5 = > 50°
 */
export type SlopeClass = 0 | 1 | 2 | 3 | 4 | 5;
export const SLOPE_CLASS_LABEL: Record<SlopeClass, string> = {
  0: '< 30°',
  1: '30–35°',
  2: '35–40°',
  3: '40–45°',
  4: '45–50°',
  5: '> 50°',
};

export interface LatLon {
  lat: number;
  lon: number;
}

// ─────────────────────────── static tours ───────────────────────────

/**
 * One tour of the index. Short keys keep the file small. The index is written twice by scripts/build-tours.mjs:
 *   public/data/tours-index.json      — sent to the browser, WITHOUT `f`
 *   src/data/tours-index.full.json    — server-only, WITH `f`; /api/ratings rates every tour from it
 *
 * Terrain fingerprint `f` — flat number array, groups of 6:
 *   [regionIdx, elevBand, aspectIdx, sc, nc, meters]
 *   regionIdx : index into TourIndexFile.regions (SLF micro-region id), -1 if outside all regions
 *   elevBand  : Math.floor(elevation_m / 100)   (band midpoint = elevBand*100 + 50)
 *   aspectIdx : 0..7 (see ASPECTS), -1 flat or ambiguous (rated as any aspect)
 *   sc        : slope class ON the track (max class within ~8 m of the track, after removing steep
 *               features narrower than ~33 m, e.g. road cuts and stream banks)
 *   nc        : slope class NEAR the track (max class within ~75 m) — exposure to steep slopes nearby; nc >= sc
 *   meters    : track length (m) falling in this cell
 * Only samples with nc >= 1 are included (gentle terrain is implied by the rest of the route).
 */
export interface TourIndexEntry {
  id: string; // stable id, "st-<fid>"
  n: string; // name of the summit/goal WITHOUT altitude, e.g. "Wildhorn"
  r: string; // route description, e.g. "Von der Iffigenalp"
  d: string; // SAC ski difficulty, e.g. "WS+" ("" if unknown)
  lat: number; // summit / goal
  lon: number;
  slat: number; // start
  slon: number;
  el: number; // summit elevation (m)
  g: number; // elevation gain (m)
  km: number; // ascent distance (km, 1 decimal)
  t: string; // SAC time label, e.g. "3 h" ("" if unknown)
  lo: number; // min track elevation (m)
  hi: number; // max track elevation (m)
  rg: string; // SLF micro-region id containing the summit, "" if none
  mx: SlopeClass; // max slope class on the track (sc)
  wz: 0 | 1; // 1 if the route crosses a wildlife rest zone (Wildruhezone)
  f?: number[]; // terrain fingerprint (see above); only in the server-side full index
  /**
   * Every SLF region the track crosses, as flat groups of 3: [regionIdx, minBand, maxBand] (100 m bands of the
   * track inside that region), sorted by regionIdx. Lets the engine see the danger level of regions the route
   * crosses only on gentle terrain (absent from `f`). Only in the server-side full index.
   */
  rr?: number[];
  /**
   * 1 = a network section: a swisstopo ski-route line without a route description (no SAC tour, grade or time).
   * Sections are not tours: they live in /data/tour-lines.json, never in the tour list, and open from the map.
   */
  x?: 1;
}

export interface TourIndexFile {
  version: 2;
  generatedAt: string; // ISO
  source: string; // attribution, e.g. "swisstopo ch.swisstopo-karto.skitouren (2026-11-10)"
  regions: string[]; // SLF micro-region ids referenced by regionIdx, e.g. ["CH-1111", ...]
  regionNames: Record<string, string>; // "CH-1243" → "Schreckhorn" (best effort)
  tours: TourIndexEntry[];
}

/**
 * public/data/tour-lines.json — every route as one simplified line (Douglas–Peucker ~10 m, Google encoded
 * polyline 1e-5°), so the map can draw the whole route network and open whichever line is tapped.
 */
export interface TourLinesFile {
  v: 1;
  generatedAt: string; // ISO
  /** [id, encoded polyline] for every tour of the index and every section below. */
  lines: [string, string][];
  /** Network sections (x = 1): entries shaped like tours, so a tapped section opens like a tour. */
  sections: TourIndexEntry[];
}

/**
 * public/data/tours/{id}.json — densified ascent track (~30 m spacing), parallel arrays of equal length.
 */
export interface TourDetail {
  id: string;
  name: string; // same as index n
  route: string; // same as index r
  difficulty: string;
  time: string;
  km: number;
  gain: number;
  sacUrl: string; // SAC Tourenportal link ("" if none)
  start: LatLon & { label: string; el: number };
  summit: LatLon & { label: string; el: number };
  lat: number[];
  lon: number[];
  el: number[]; // elevation (m, integer)
  d: number[]; // cumulative distance from start (m, integer)
  asp: number[]; // aspect index 0..7, -1 flat or ambiguous (rated as any aspect)
  sc: SlopeClass[]; // slope class on track (~20 m)
  nc: SlopeClass[]; // slope class near track (~75 m)
  ri: number[]; // region index into TourIndexFile.regions, -1 outside
  wz: string[]; // names of wildlife rest zones crossed ([] if none)
  stations: string[]; // up to 3 nearest SLF IMIS snow station codes, nearest first
}

// ─────────────────────────── live: avalanche bulletin ───────────────────────────

export type DangerLevel = 1 | 2 | 3 | 4 | 5;
export type DangerSubdivision = 'minus' | 'neutral' | 'plus';
export type ValidPeriod = 'all_day' | 'earlier' | 'later';

export type ProblemType =
  | 'new_snow'
  | 'wind_slab'
  | 'persistent_weak_layers'
  | 'wet_snow'
  | 'gliding_snow'
  | 'cornices'
  | 'no_distinct_avalanche_problem'
  | 'favourable_situation';

/** Elevation bounds in metres. SLF sometimes says "treeline" — normalised to 2000 with treeline=true. */
export interface ElevationBounds {
  lo?: number; // applies at/above this elevation
  hi?: number; // applies below this elevation
  treeline?: boolean;
}

export interface DangerRating extends ElevationBounds {
  level: DangerLevel;
  sub?: DangerSubdivision; // SLF "3-", "3=", "3+"
  period: ValidPeriod;
  aspects?: Aspect[]; // rarely set; undefined = all aspects
}

export interface AvalancheProblem extends ElevationBounds {
  type: ProblemType;
  aspects: Aspect[]; // [] = all aspects
  period: ValidPeriod;
  level?: DangerLevel; // dangerRatingValue if given
  sub?: DangerSubdivision;
  coreText?: string; // SLF customData coreZoneText, e.g. 'Danger level "high" (4-) in …'
  comment?: string; // plain text (HTML stripped)
}

export interface RegionBulletin {
  key: string; // bulletinID
  danger: DangerRating[];
  problems: AvalancheProblem[];
  highlights?: string;
  snowpack?: string; // snowpack structure comment, plain text
  weather?: string; // weather forecast comment, plain text
  tendency?: string; // tendency comment, plain text
  unscheduled?: boolean;
}

export interface BulletinSummary {
  source: 'SLF';
  lang: string;
  fetchedAt: string;
  publicationTime: string;
  validFrom: string;
  validTo: string;
  nextUpdate?: string;
  regionToBulletin: Record<string, string>; // "CH-1243" → bulletin key
  regionNames: Record<string, string>; // "CH-1243" → "Schreckhorn"
  bulletins: Record<string, RegionBulletin>;
}

// ─────────────────────────── risk engine output ───────────────────────────

export type RiskClass = 'green' | 'orange' | 'red' | 'unknown';

export interface RiskReason {
  severity: RiskClass;
  text: string; // one short human sentence, e.g. "180 m of 35–40° N-facing slopes above 2400 m in the core zone (wind slab)"
}

export interface TourRisk {
  cls: RiskClass;
  score: number; // 0..100, higher = riskier; for sorting
  level: DangerLevel | 0; // highest bulletin level touching the route (0 = no bulletin)
  sub?: DangerSubdivision;
  redM: number; // metres of track rated red
  orangeM: number; // metres rated orange
  problems: ProblemType[]; // problems whose core zone the route enters
  reasons: RiskReason[]; // most severe first, max ~5
  /** cls is 'unknown' only because part of the route is not covered by today's bulletin (rule 1); the level and
   *  problems then come from the covered part and must not be shown as the route's own. */
  uncovered?: true;
  /** cls is 'unknown' only because this is a network section whose own terrain fits today's limits: the way to and
   *  from it isn't rated (see src/lib/section.ts). Never shown as Favourable. */
  partial?: true;
}

/** GET /api/ratings — every tour's verdict against the live bulletin, computed server-side from the full index. */
export interface TourRatings {
  publicationTime: string;
  validFrom: string;
  validTo: string;
  fetchedAt: string;
  indexGeneratedAt: string; // TourIndexFile.generatedAt of the index the ratings were computed from
  ratings: Record<string, RiskClass>; // tour id → verdict
}

/** Per-sample result for drawing the coloured route + elevation profile. */
export interface TrackRisk {
  risk: TourRisk;
  samples: RiskClass[]; // same length as TourDetail.lat
  core: boolean[]; // sample inside a bulletin core zone (aspect + elevation of a problem)
}

// ─────────────────────────── live: weather & snow ───────────────────────────

export interface DayWeather {
  date: string; // YYYY-MM-DD (Europe/Zurich)
  tMin: number;
  tMax: number;
  snowfallCm: number;
  precipMm: number;
  windMax: number; // km/h at 10 m
  gustMax: number; // km/h
  freezingLevelMax: number; // m
  weatherCode: number; // WMO
  sunrise: string; // ISO local
  sunset: string;
}

export interface WeatherForecast {
  lat: number;
  lon: number;
  elevation: number; // elevation the forecast was downscaled to
  fetchedAt: string;
  days: DayWeather[]; // 7 days, first = today
  hourly: {
    time: string[]; // ISO local, hourly for the 7 days
    temp: number[];
    wind: number[];
    gust: number[];
    freezingLevel: number[];
    snowfall: number[]; // cm
    cloud: number[]; // %
    weatherCode: number[];
    /** Precipitation (mm water, rain + snow) in the preceding hour. Optional: older cached responses lack it. */
    precip?: number[];
    /** Sunshine in the preceding hour (0–1 h). Optional: older cached responses lack it. */
    sun?: number[];
  };
  /**
   * Model hours of the 3 days before today (Open-Meteo `past_days=3`, same point and elevation), oldest first, for the
   * snow-quality estimate. Not measurements. Optional: older cached responses lack it.
   */
  past?: {
    time: string[]; // ISO local, hourly, the 72 h before today 00:00
    temp: number[];
    gust: number[];
    freezingLevel: number[];
    snowfall: number[]; // cm (Open-Meteo's fixed 0.7 cm per mm of water: under-reads cold powder)
    precip: number[]; // mm water
    sun: number[]; // h of sunshine in the hour (0–1)
  };
}

export interface ConditionFlag {
  severity: RiskClass;
  text: string; // e.g. "Strong wind: gusts up to 75 km/h at the summit"
}

export interface SnowStation {
  code: string;
  label: string;
  lat: number;
  lon: number;
  elevation: number;
  hs: number | null; // snow depth now (cm)
  hs24: number | null; // change in snow depth over the last 24 h (cm, + = new snow)
  ta: number | null; // air temperature (°C)
  vw: number | null; // wind speed mean (km/h)
  vwMax: number | null; // wind gust max (km/h)
  time: string | null; // ISO of latest measurement
  /** IMIS station type: 'SNOW_FLAT' (flat field), 'SNOW_SLOPE' (on a slope: not used for estimates), 'FLOWCAPT'. */
  type?: string;
  /**
   * New snow per day (cm), aligned with SnowReport.dailyDates: SLF's SNOWPACK model at the station (`HN_1D`), the 24 h
   * to ≈07:00 local of that date. Values under 2 cm come as 0. null = no value (never read it as 0).
   */
  hn?: (number | null)[];
  /** Highest snow-surface temperature in the last 24 h (°C, clamped to ≤ 0; null without a sensor or under 5 cm of snow). */
  tssMax?: number | null;
  /** Highest air temperature in the last 24 h (°C). */
  taMax?: number | null;
  /** Highest gust in the last 24 h (km/h; flat, sheltered station: ridge wind is stronger). */
  gustMax?: number | null;
}

export interface SnowReport {
  fetchedAt: string;
  stations: SnowStation[];
  /** 'YYYY-MM-DD', oldest first (7 days): the dates of SnowStation.hn. Absent when SLF's daily snow didn't load. */
  dailyDates?: string[];
}

/**
 * Network sections for search (public/data/sections-search.json, written with tour-lines.json from the same run).
 * Only sections named "Route near <summit>"; `names` holds the summit names. Opening a row opens tour id `sn-<n>`.
 */
export interface SectionSearchFile {
  v: 1;
  generatedAt: string; // = TourLinesFile.generatedAt of the same run
  names: string[]; // summit names (the X of "Route near X")
  /** [n, nameIdx, lat, lon, el, lo, g]: id `sn-<n>`, top lat/lon (= entry lat/lon), top el, lowest el, gain (m). */
  s: [number, number, number, number, number, number, number][];
}

// ─────────────────────────── live: place search (GET /api/geocode?q=) ───────────────────────────

export type GeocodeKind =
  | 'peak'
  | 'pass'
  | 'hut'
  | 'glacier'
  | 'lake'
  | 'place'
  | 'municipality'
  | 'postcode'
  | 'station'
  | 'lift'
  | 'building'
  | 'area';

export interface GeocodeResult {
  label: string; // e.g. "Wildhorn (BE) - Lauenen", "3920 - Zermatt", "Davos (GR)"
  lat: number;
  lon: number;
  kind: GeocodeKind;
}

export interface GeocodeResponse {
  results: GeocodeResult[]; // max 8, GeoAdmin relevance order
}

// ─────────────────────────── AI guide (optional) ───────────────────────────

export interface GuideStatus {
  available: boolean; // false unless GUIDE_ENABLED=1 and ANTHROPIC_API_KEY are both set (off by default)
  model?: string;
}

/** Body of POST /api/guide. The client sends the context it already has; the server only formats + calls Claude. */
export interface GuideRequest {
  question?: string; // optional follow-up from the user (max 500 chars, server truncates)
  tour: {
    id: string;
    name: string;
    route: string;
    difficulty: string;
    summitEl: number;
    gain: number;
    km: number;
    lo: number;
    hi: number;
    regionName?: string;
  };
  risk: TourRisk;
  day?: DayWeather;
  flags?: ConditionFlag[];
  bulletin?: { validFrom: string; validTo: string; region?: RegionBulletin };
  snow?: SnowStation[];
  /**
   * The day the weather is for. When it is not covered by the bulletin (a future day), `risk` is still the verdict
   * from the latest bulletin and `note` says so; the guide must treat the avalanche picture as unknown for that day.
   */
  forecastDay?: { date: string; coveredByBulletin: boolean; note?: string };
}

// ─────────────────────────── UI contract: map component ───────────────────────────

export interface MapOverlays {
  slope: boolean; // swisstopo slope classes ≥30° (ch.swisstopo.hangneigung-ueber_30)
  skiRoutes: boolean; // swisstopo ski touring routes (ch.swisstopo-karto.skitouren)
  wildlife: boolean; // wildlife rest zones (ch.bafu.wrz-wildruhezonen_portal)
  danger: boolean; // SLF danger-level fill per micro-region (our regions.geojson + bulletin)
  snow: boolean; // SLF IMIS snow stations with snow depth
}

/** Props of the default export of src/components/map/TourMap.tsx (client-only, load via next/dynamic ssr:false). */
/** Another route to the selected tour's summit, drawn as a tappable line so the user can switch routes on the map. */
export interface MapAltRoute {
  id: string;
  label: string; // route description, e.g. "Von Les Rousses"
  cls: RiskClass;
  lat: number[];
  lon: number[];
}

export interface TourMapProps {
  tours: TourIndexEntry[];
  ratings: Record<string, RiskClass>; // tour id → class (missing = 'unknown')
  selectedId: string | null;
  /**
   * Route to draw (null while loading / none). `range` = the samples you travel, [0, your turnaround], if you set one;
   * track.samples then colour your part only, while track.risk stays the full tour's (the summit marker shows it).
   */
  selected: { detail: TourDetail; track: TrackRisk; range?: [number, number] } | null;
  alternatives?: MapAltRoute[]; // other routes to the selected summit (tap → onSelectTour)
  /** Every route line (tours + network sections): the tappable "Ski touring routes" layer. null = not loaded. */
  lines?: TourLinesFile | null;
  overlays: MapOverlays;
  terrain3d: boolean;
  regionLevels: Record<string, DangerLevel>; // SLF region id → max danger level, for the danger overlay
  snowStations: SnowStation[];
  /**
   * SnowReport.dailyDates of the report behind snowStations (optional). SLF's daily new snow counts in the map's
   * 24 h new snow only while it is current (conditions.ts dailySnowCurrent); without it only the measured change does.
   */
  snowDailyDates?: readonly string[] | null;
  /** SnowReport.fetchedAt (optional): the snow legend's time line when no station has a measurement time. */
  snowFetchedAt?: string | null;
  /** Where the snow report stands (optional), for the snow legend while the overlay is on and there are no stations. */
  snowStatus?: 'loading' | 'ok' | 'error';
  /** Reload the snow report (optional): the snow legend offers "Try again" when it failed. */
  onRetrySnow?: () => void;
  userLocation: LatLon | null;
  /** Fly-to request. A new object (or new key) triggers a camera move. */
  focus: { lat: number; lon: number; zoom?: number; key: number } | null;
  /** Pixels at the bottom covered by the bottom sheet; routes/fly-tos must stay visible above it. */
  bottomPadding: number;
  onSelectTour: (id: string) => void;
  /** A tap landed on several route lines at once (shared approaches): let the user pick one. */
  onPickRoutes?: (ids: string[]) => void;
  onMapClick?: () => void; // tap on empty map
  onViewportChange?: (bbox: [number, number, number, number], zoom: number) => void; // [west, south, east, north]
}
