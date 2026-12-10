'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { DangerLevel, MapAltRoute, RiskClass, TourDetail, TourIndexEntry, TourMapProps } from '@/lib/types';
import { MAP_BACKGROUND, USER_BLUE } from './colors';
import {
  CH_CENTER,
  EMPTY_FC,
  altRoutesFC,
  type Stops,
  bearingBetween,
  dangerColorExpression,
  initialZoomFor,
  maxBoundsFor,
  minZoomFor,
  pointFC,
  rampExpression,
  routeLineFeatures,
  sectionIds,
  solidStops,
  toursToGeoJSON,
  trackBounds,
  trackLine,
  trackStops,
} from './geo';
import { MapUnavailable } from '../Overlays';
import { DONUT_PREFIX, PIXEL_RATIO, drawDonut } from './images';
import SnowMapPanel, { popupInFront } from './SnowMapPanel';
import { dailySnowState, snowToGeoJSON } from './snow-layer';
import {
  GLYPH_PREFIX,
  L,
  NET_MIN_ZOOM,
  OVERLAY_LAYERS,
  S,
  SLF_ATTR,
  TAP_LAYERS,
  TERRAIN_EXAGGERATION,
  buildStyle,
  snowSelFilter,
} from './style';

/** Height of the floating search bar the shell draws over the top of the map. */
const TOP_INSET = 90;
const SIDE_INSET = 56;
const ROUTE_DRAW_MS = 1300;
const PITCH_3D = 55;
const REGIONS_URL = '/data/regions.geojson';
/** Route lines handed to the map worker per idle slot (see the route network effect). */
const LINES_BATCH = 400;

type GeoJSONSource = maplibregl.GeoJSONSource;
const NO_ALTS: MapAltRoute[] = [];
const NO_STATIONS: TourMapProps['snowStations'] = [];
type CameraTarget = { id: string; detail: TourDetail };

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

function sameRecord<T>(a: Record<string, T> | null, b: Record<string, T>): boolean {
  if (a === b) return true;
  if (!a) return false;
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (a[k] !== b[k]) return false;
  return true;
}

/** Keeps a record's identity stable while its contents are unchanged (shell may rebuild it every render). */
function useStableRecord<T>(value: Record<string, T>): Record<string, T> {
  const ref = useRef<Record<string, T> | null>(null);
  if (!sameRecord(ref.current, value)) ref.current = value;
  return ref.current as Record<string, T>;
}

/** White verdict glyph for "verdict-{cls}-{s|l}" (s: inside tour points, l: inside the selected summit). */
function drawVerdictGlyph(id: string): ImageData | null {
  const m = new RegExp(`^${GLYPH_PREFIX}(green|orange|red|unknown)-([sl])$`).exec(id);
  if (!m || typeof document === 'undefined') return null;
  const size = (m[2] === 'l' ? 14 : 9) * PIXEL_RATIO;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  const u = size / 2;
  const P = (x: number, y: number): [number, number] => [u + x * u, u + y * u];
  ctx.strokeStyle = ctx.fillStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.lineWidth = size * 0.17;
  const dot = (y: number) => {
    ctx.beginPath();
    ctx.arc(...P(0, y), size * 0.1, 0, Math.PI * 2);
    ctx.fill();
  };
  ctx.beginPath();
  if (m[1] === 'green') {
    ctx.moveTo(...P(-0.6, 0.02));
    ctx.lineTo(...P(-0.18, 0.44));
    ctx.lineTo(...P(0.6, -0.44));
    ctx.stroke();
  } else if (m[1] === 'red') {
    ctx.moveTo(...P(-0.46, -0.46));
    ctx.lineTo(...P(0.46, 0.46));
    ctx.moveTo(...P(0.46, -0.46));
    ctx.lineTo(...P(-0.46, 0.46));
    ctx.stroke();
  } else if (m[1] === 'orange') {
    ctx.moveTo(...P(0, -0.66));
    ctx.lineTo(...P(0, 0.16));
    ctx.stroke();
    dot(0.62);
  } else {
    ctx.arc(...P(0, -0.3), u * 0.34, Math.PI, Math.PI * 2.4);
    ctx.lineTo(...P(0, 0.2));
    ctx.stroke();
    dot(0.64);
  }
  return ctx.getImageData(0, 0, size, size);
}

const clampBottom = (pb: number, h: number) =>
  Math.max(0, Math.min(Number.isFinite(pb) ? pb : 0, Math.max(0, h - TOP_INSET - 80)));

export default function TourMap(props: TourMapProps) {
  const {
    tours,
    selectedId,
    selected,
    overlays,
    terrain3d,
    userLocation,
    focus,
    bottomPadding,
  } = props;
  const ratings = useStableRecord<RiskClass>(props.ratings);
  const alternatives = props.alternatives ?? NO_ALTS;
  const regionLevels = useStableRecord<DangerLevel>(props.regionLevels);
  const snowStations = props.snowStations ?? NO_STATIONS;

  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  // The map instance whose style has loaded. Effects only touch the map when it is still the
  // live instance (a StrictMode / Fast Refresh remount re-runs effects before the new map loads).
  const [loadedMap, setLoadedMap] = useState<maplibregl.Map | null>(null);
  // No WebGL (blocklisted GPU, hardened browser…): MapLibre throws; the rest of the app must keep working.
  const [failed, setFailed] = useState(false);
  const getLive = () => (loadedMap && mapRef.current === loadedMap ? loadedMap : null);

  // Latest props for event handlers registered once.
  const propsRef = useRef(props);
  propsRef.current = props;

  const tourById = useMemo(() => {
    const m = new Map<string, TourIndexEntry>();
    for (const t of tours) m.set(t.id, t);
    return m;
  }, [tours]);
  const tourByIdRef = useRef(tourById);
  tourByIdRef.current = tourById;

  // Route / camera bookkeeping (refs: never trigger React renders from map activity).
  const routeRef = useRef<CameraTarget | null>(null);
  const stopsRef = useRef<Stops>([]);
  const animRef = useRef<{ raf: number; timer: ReturnType<typeof setTimeout> | null }>({ raf: 0, timer: null });
  const userMovedRef = useRef(false);
  const fitTokenRef = useRef(0); // invalidates pending 3D refinements when a new fit starts
  const terrainRef = useRef<boolean | null>(null);
  const focusKeyRef = useRef<string | null>(null);
  const regionsStateRef = useRef<'idle' | 'loading' | 'done'>('idle');
  const userMarkerRef = useRef<maplibregl.Marker | null>(null);
  const pendingPaddingRef = useRef<(() => void) | null>(null);
  // Snow station whose card is open (code). The ref serves the map's tap handler, registered once.
  const [snowSel, setSnowSel] = useState<string | null>(null);
  const snowSelRef = useRef(snowSel);
  snowSelRef.current = snowSel;

  // ─────────────── helpers bound to the live map ───────────────

  const cancelRouteAnimation = () => {
    const a = animRef.current;
    if (a.raf) cancelAnimationFrame(a.raf);
    if (a.timer) clearTimeout(a.timer);
    a.raf = 0;
    a.timer = null;
  };

  const applyRamp = (progress: number) => {
    const map = mapRef.current;
    if (!map || !map.getLayer(L.routeLine)) return;
    const colored = rampExpression(stopsRef.current, progress);
    map.setPaintProperty(L.routeLine, 'line-gradient', colored);
    map.setPaintProperty(L.routeGlow, 'line-gradient', colored);
    map.setPaintProperty(L.routeCasing, 'line-gradient', rampExpression(solidStops('#ffffff'), progress));
  };

  const drawRoute = (delay: number) => {
    cancelRouteAnimation();
    if (prefersReducedMotion()) {
      applyRamp(1);
      return;
    }
    applyRamp(0);
    const a = animRef.current;
    a.timer = setTimeout(() => {
      a.timer = null;
      let t0 = -1;
      const step = (now: number) => {
        if (t0 < 0) t0 = now;
        const k = Math.min(1, (now - t0) / ROUTE_DRAW_MS);
        applyRamp(1 - Math.pow(1 - k, 3));
        a.raf = k < 1 ? requestAnimationFrame(step) : 0;
      };
      a.raf = requestAnimationFrame(step);
    }, delay);
  };

  /** Padding for fitting a route, on top of the map-level padding (which already holds bottomPadding). */
  const fitPadding = (map: maplibregl.Map) => {
    const h = map.getContainer().clientHeight;
    const w = map.getContainer().clientWidth;
    const pb = map.getPadding().bottom ?? 0;
    const free = h - pb;
    const top = free > TOP_INSET + 160 ? TOP_INSET : Math.max(12, Math.round(free * 0.15));
    const side = w > 2 * SIDE_INSET + 120 ? SIDE_INSET : 12;
    return { top, bottom: 44, left: side, right: side };
  };

  /** Is the point inside the unobstructed part of the screen? */
  const inSafeArea = (map: maplibregl.Map, lon: number, lat: number) => {
    const c = map.getContainer();
    const pb = map.getPadding().bottom ?? 0;
    const p = map.project([lon, lat]);
    return p.x > 24 && p.x < c.clientWidth - 24 && p.y > TOP_INSET * 0.8 && p.y < c.clientHeight - pb - 16;
  };

  /**
   * Camera move that also lands right on 3D terrain.
   *
   * MapLibre keeps the centre elevation frozen during programmatic moves (and the destination DEM is
   * often still loading), so a flight aimed at a 3000 m summit is computed as if the ground were at
   * the start elevation and ends far too close to the mountain. With `freezeElevation` MapLibre
   * re-derives centre + zoom from the real ground once the move ends; we pre-compensate the target
   * for the expected ground height `groundEl` (exaggerated metres) so that result is the framing we want.
   */
  const moveCamera = (
    map: maplibregl.Map,
    target: { center: maplibregl.LngLat; zoom: number; bearing: number; pitch: number },
    groundEl: number | null,
    opts: { duration?: number; fly?: boolean; speed?: number; maxDuration?: number },
  ) => {
    let { center, zoom } = target;
    const terrainOn = !!map.getTerrain();
    if (terrainOn && groundEl !== null && Number.isFinite(groundEl)) {
      const dE = groundEl - map.getCenterElevation();
      const p = (target.pitch * Math.PI) / 180;
      const latR = (center.lat * Math.PI) / 180;
      const tr = (map as unknown as { transform?: { cameraToCenterDistance?: number } }).transform;
      const camPx = tr?.cameraToCenterDistance ?? 1.5 * map.getContainer().clientHeight;
      const pxPerM = (512 * Math.pow(2, zoom)) / (40075016.686 * Math.cos(latR));
      const ratio = 1 + dE / (Math.cos(p) * (camPx / pxPerM));
      if (ratio > 0.25) zoom -= Math.log2(ratio);
      // The view ray meets raised ground before the sea-level centre: aim beyond it.
      const shift = dE * Math.tan(p);
      const b = (target.bearing * Math.PI) / 180;
      center = new maplibregl.LngLat(
        center.lng + (shift * Math.sin(b)) / (111320 * Math.cos(latR)),
        center.lat + (shift * Math.cos(b)) / 111320,
      );
    }
    // Only pass timing keys that are set: flyTo treats a present-but-undefined `duration` as NaN.
    const o: maplibregl.FlyToOptions = { ...target, center, zoom, freezeElevation: terrainOn };
    if (opts.duration !== undefined) o.duration = opts.duration;
    if (opts.fly) {
      o.curve = 1.42;
      if (opts.speed !== undefined) o.speed = opts.speed;
      if (opts.maxDuration !== undefined) o.maxDuration = opts.maxDuration;
      map.flyTo(o);
    } else {
      map.easeTo(o);
    }
  };

  /** Rendered (exaggerated) ground height near a point of the track, from the static track data. */
  const trackGroundEl = (detail: TourDetail, lon: number, lat: number): number | null => {
    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < detail.lat.length; i++) {
      const d = (detail.lat[i] - lat) ** 2 + (detail.lon[i] - lon) ** 2;
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    const el = best >= 0 ? detail.el[best] : NaN;
    return Number.isFinite(el) ? el * TERRAIN_EXAGGERATION : null;
  };

  /** Ground height at a point if the terrain already knows it (0 / null = not loaded yet). */
  const knownGroundEl = (map: maplibregl.Map, lon: number, lat: number): number | null => {
    const q = map.queryTerrainElevation([lon, lat]);
    return q ? q : null;
  };

  /**
   * 3D only: after the flight has landed (and the DEM is there), measure where the track actually
   * appears on screen and nudge pan/zoom so it fills the free frame. This absorbs what a flat
   * bounds-fit cannot know: perspective, terrain relief and the exaggerated elevations.
   * Finer DEM tiles arriving later shift the camera's ground height, so it re-checks when idle.
   */
  const refineRoute3d = (
    map: maplibregl.Map,
    detail: TourDetail,
    token: number,
    step: { tries: number; pass: number; idle: number } = { tries: 0, pass: 0, idle: 0 },
  ) => {
    const again = (next: Partial<typeof step>) => refineRoute3d(map, detail, token, { ...step, ...next });
    const stale = () =>
      mapRef.current !== map || fitTokenRef.current !== token || !map.getTerrain() || userMovedRef.current;
    if (stale()) return;
    if (map.isMoving()) {
      map.once('moveend', () => again({}));
      return;
    }
    const n = detail.lat.length;
    if (n < 2) return;
    if (!map.queryTerrainElevation([detail.summit.lon, detail.summit.lat]) && step.tries < 12) {
      setTimeout(() => again({ tries: step.tries + 1 }), 250);
      return;
    }
    const recheckWhenIdle = () => {
      if (step.idle < 3) map.once('idle', () => again({ tries: 0, pass: 0, idle: step.idle + 1 }));
    };
    const c = map.getContainer();
    const w = c.clientWidth;
    const h = c.clientHeight;
    const pb = map.getPadding().bottom ?? 0;
    const pad = fitPadding(map);
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    const stepN = Math.max(1, Math.floor(n / 48));
    for (let i = 0; i < n; i += stepN) {
      const q = map.project([detail.lon[i], detail.lat[i]]);
      x0 = Math.min(x0, q.x);
      x1 = Math.max(x1, q.x);
      y0 = Math.min(y0, q.y);
      y1 = Math.max(y1, q.y);
    }
    const last = map.project([detail.lon[n - 1], detail.lat[n - 1]]);
    x0 = Math.min(x0, last.x);
    x1 = Math.max(x1, last.x);
    y0 = Math.min(y0, last.y);
    y1 = Math.max(y1, last.y);
    if (!Number.isFinite(x0 + y0 + x1 + y1)) return recheckWhenIdle();
    const frame = { l: pad.left, r: w - pad.right, t: pad.top, b: h - pb - pad.bottom };
    const fw = frame.r - frame.l;
    const fh = frame.b - frame.t;
    if (fw < 40 || fh < 40) return recheckWhenIdle();
    const scale = Math.min(fw / Math.max(1, x1 - x0), fh / Math.max(1, y1 - y0));
    const dz = Math.max(-1.5, Math.min(1.5, Math.log2(scale) * 0.9));
    const dx = (x0 + x1) / 2 - (frame.l + frame.r) / 2;
    const dy = (y0 + y1) / 2 - (frame.t + frame.b) / 2;
    if ((Math.abs(dz) < 0.12 && Math.abs(dx) < 24 && Math.abs(dy) < 24) || step.pass >= 3) return recheckWhenIdle();
    const cx = w / 2;
    const cy = (h - pb) / 2;
    map.easeTo({
      center: map.unproject([cx + dx, cy + dy]),
      zoom: Math.min(15.5, map.getZoom() + dz),
      duration: step.pass || step.idle ? 450 : 650,
      freezeElevation: true,
    });
    // Perspective is non-linear: a follow-up pass or two converges on the frame.
    map.once('moveend', () => again({ tries: 0, pass: step.pass + 1 }));
  };

  /** Fit the camera to the selected route. Returns true if the camera had to travel. */
  const fitRoute = (animate: boolean): boolean => {
    const map = mapRef.current;
    const route = routeRef.current;
    if (!map || !route) return false;
    const c = map.getContainer();
    if (c.clientWidth < 60 || c.clientHeight < 60) return false;
    const { detail } = route;
    const b = trackBounds(detail);
    if (!b) return false;
    const three = !!propsRef.current.terrain3d;
    const bearing = three
      ? bearingBetween(detail.start.lat, detail.start.lon, detail.summit.lat, detail.summit.lon)
      : 0;
    const cam = map.cameraForBounds(b, { padding: fitPadding(map), bearing, maxZoom: 15.5 });
    if (!cam || cam.zoom === undefined || !cam.center) return false;
    let center = maplibregl.LngLat.convert(cam.center);
    let zoom = cam.zoom;
    if (three) {
      // A pitched camera magnifies the near (lower) half of the screen: back off a little and
      // nudge the centre towards the start so the whole ascent stays in frame.
      zoom -= 0.25;
      center = new maplibregl.LngLat(
        center.lng + (detail.start.lon - center.lng) * 0.1,
        center.lat + (detail.start.lat - center.lat) * 0.1,
      );
    }
    const travelled =
      Math.abs(map.getZoom() - zoom) > 0.6 ||
      !inSafeArea(map, detail.start.lon, detail.start.lat) ||
      !inSafeArea(map, detail.summit.lon, detail.summit.lat) ||
      Math.abs(map.getPitch() - (three ? PITCH_3D : 0)) > 5;
    const target = { center, zoom, bearing, pitch: three ? PITCH_3D : 0 };
    const ground = three ? trackGroundEl(detail, center.lng, center.lat) : null;
    moveCamera(map, target, ground, { duration: animate ? (travelled ? 1200 : 700) : 0, fly: animate });
    userMovedRef.current = false;
    const token = ++fitTokenRef.current;
    if (three) map.once('moveend', () => refineRoute3d(map, detail, token));
    return travelled;
  };

  const setInteractivity3d = (map: maplibregl.Map, on: boolean) => {
    if (on) {
      map.dragRotate.enable();
      map.touchZoomRotate.enableRotation();
      map.touchPitch.enable();
      map.keyboard.enableRotation();
    } else {
      map.dragRotate.disable();
      map.touchZoomRotate.disableRotation();
      map.touchPitch.disable();
      map.keyboard.disableRotation();
    }
  };

  // ─────────────── create the map (once) ───────────────

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const p = propsRef.current;
    const w = el.clientWidth || window.innerWidth;
    const h = el.clientHeight || window.innerHeight;
    const pb = clampBottom(p.bottomPadding, h);
    const minZoom = minZoomFor(w, h);

    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container: el,
        style: buildStyle(p.overlays),
        center: CH_CENTER,
        zoom: Math.max(minZoom, initialZoomFor(w, h, TOP_INSET / 2, pb)),
        minZoom,
        maxZoom: 18,
        maxPitch: 72,
        maxBounds: maxBoundsFor(w, h, minZoom),
        attributionControl: false,
        renderWorldCopies: false,
        pixelRatio: Math.min(window.devicePixelRatio || 1, 2),
        fadeDuration: 200,
        pitchWithRotate: false,
        dragRotate: false,
        touchPitch: false,
      });
    } catch (err) {
      console.error('[TourMap] the map could not start', err);
      setFailed(true);
      return;
    }
    mapRef.current = map;
    map.setPadding({ top: 0, bottom: pb, left: 0, right: 0 });
    setInteractivity3d(map, false);
    map.getCanvas().setAttribute('aria-label', 'Map of ski tours in Switzerland');
    map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: SLF_ATTR }), 'bottom-left');

    const coarse = !!window.matchMedia?.('(pointer: coarse)').matches;
    const canHover = !!window.matchMedia?.('(hover: hover)').matches;

    // Canvas-drawn images, created the first time a layer asks for them.
    map.on('styleimagemissing', (e: { id: string }) => {
      if (map.hasImage(e.id)) return;
      const img = e.id.startsWith(GLYPH_PREFIX)
        ? drawVerdictGlyph(e.id)
        : e.id.startsWith(DONUT_PREFIX)
          ? drawDonut(e.id)
          : null;
      if (img) map.addImage(e.id, img, { pixelRatio: PIXEL_RATIO });
    });

    // Tile / network failures (offline, edge tiles, missing optional data) stay silent.
    map.on('error', (e: { error?: Error; sourceId?: string; tile?: unknown }) => {
      if (process.env.NODE_ENV === 'production' || e.sourceId || e.tile) return;
      const msg = e.error?.message ?? '';
      if (/fetch|network|ajax|load|tile|40\d|50\d/i.test(msg)) return;
      console.warn('[TourMap]', msg);
    });

    const emitViewport = () => {
      const cb = propsRef.current.onViewportChange;
      if (!cb) return;
      const b = map.getBounds();
      cb([b.getWest(), b.getSouth(), b.getEast(), b.getNorth()], map.getZoom());
    };

    map.on('movestart', (e: { originalEvent?: Event }) => {
      if (e.originalEvent) userMovedRef.current = true;
    });
    map.on('moveend', () => {
      emitViewport();
      const pending = pendingPaddingRef.current;
      if (pending) {
        pendingPaddingRef.current = null;
        pending();
      }
    });
    map.on('resize', () => {
      const c = map.getContainer();
      const mz = minZoomFor(c.clientWidth, c.clientHeight);
      map.setMaxBounds(maxBoundsFor(c.clientWidth, c.clientHeight, mz));
      map.setMinZoom(mz);
    });

    const hitBox = (pt: maplibregl.Point, r: number): [maplibregl.PointLike, maplibregl.PointLike] => [
      [pt.x - r, pt.y - r],
      [pt.x + r, pt.y + r],
    ];
    const tapLayers = () => TAP_LAYERS.filter((id) => map.getLayer(id));
    const linesOn = () =>
      !!map.getLayer(L.netHit) &&
      map.getLayoutProperty(L.netHit, 'visibility') !== 'none' &&
      map.getZoom() >= NET_MIN_ZOOM;

    /**
     * A tap on the route network: the line(s) right under the finger (a tighter box than for points, so a tap
     * next to a line still counts as an empty-map tap). One route opens directly; several (shared approaches)
     * go to the picker. Tapping only the open route keeps it open.
     */
    const tapLines = (pt: maplibregl.Point): boolean => {
      if (!linesOn()) return false;
      const feats = map.queryRenderedFeatures(hitBox(pt, coarse ? 6 : 2), { layers: [L.netHit] });
      const ids: string[] = [];
      for (const f of feats) {
        const id = f.properties?.id;
        if (typeof id === 'string' && !ids.includes(id)) ids.push(id);
      }
      if (!ids.length) return false;
      const p = propsRef.current;
      if (ids.length === 1) {
        if (ids[0] !== p.selectedId) p.onSelectTour(ids[0]);
        return true;
      }
      if (p.onPickRoutes) p.onPickRoutes(ids);
      else p.onSelectTour(ids.find((id) => id !== p.selectedId) ?? ids[0]);
      return true;
    };

    /** The open route right under the finger: it wins over a snow station. */
    const onOpenRoute = (pt: maplibregl.Point): boolean =>
      !!routeRef.current &&
      !!map.getLayer(L.routeCasing) &&
      map.queryRenderedFeatures(hitBox(pt, coarse ? 6 : 2), { layers: [L.routeCasing] }).length > 0;

    /** The snow station under the finger (its invisible 44 px hit disc), the nearest if several; null if none / off. */
    const tapStation = (pt: maplibregl.Point): string | null => {
      if (!map.getLayer(L.snowHit) || map.getLayoutProperty(L.snowHit, 'visibility') === 'none') return null;
      let best: string | null = null;
      let bestD = Infinity;
      for (const f of map.queryRenderedFeatures(pt, { layers: [L.snowHit] })) {
        const code = f.properties?.code;
        if (typeof code !== 'string' || f.geometry.type !== 'Point') continue;
        const q = map.project(f.geometry.coordinates as [number, number]);
        const d = Math.hypot(q.x - pt.x, q.y - pt.y);
        if (d < bestD) {
          bestD = d;
          best = code;
        }
      }
      return best;
    };

    map.on('click', (e: maplibregl.MapMouseEvent) => {
      const feats = map.queryRenderedFeatures(hitBox(e.point, coarse ? 18 : 7), {
        layers: tapLayers().filter((id) => id !== L.netHit),
      });
      if (!feats.length) {
        // Tour pins, route lines and the open route win over snow stations.
        if (tapLines(e.point)) {
          setSnowSel(null);
          return;
        }
        const station = onOpenRoute(e.point) ? null : tapStation(e.point);
        if (station) {
          setSnowSel(station);
          return;
        }
        // A tap elsewhere closes an open station card, and only that.
        if (snowSelRef.current) {
          setSnowSel(null);
          return;
        }
        propsRef.current.onMapClick?.();
        return;
      }
      setSnowSel(null);
      // Nearest feature wins; on a tie prefer selected > summit > other route > cluster.
      let best = feats[0];
      let bestScore = Infinity;
      for (const f of feats) {
        let dist: number;
        if (f.geometry.type === 'Point') {
          const [lon, lat] = f.geometry.coordinates as [number, number];
          const q = map.project([lon, lat]);
          dist = Math.hypot(q.x - e.point.x, q.y - e.point.y);
        } else if (f.layer.id === L.altHit) {
          dist = 12; // the line runs under the finger (hit area is finger-wide)
        } else continue;
        const score = dist + TAP_LAYERS.indexOf(f.layer.id as never) * 4;
        if (score < bestScore) {
          bestScore = score;
          best = f;
        }
      }
      const props = best.properties ?? {};
      if (best.layer.id === L.cluster) {
        const src = map.getSource(S.tours) as GeoJSONSource | undefined;
        const coords = (best.geometry as GeoJSON.Point).coordinates as [number, number];
        if (!src || typeof props.cluster_id !== 'number') return;
        src
          .getClusterExpansionZoom(props.cluster_id)
          .then((z) => {
            if (mapRef.current !== map) return;
            fitTokenRef.current++;
            // A deliberate move away from the route: sheet padding changes must not fly back to it.
            userMovedRef.current = true;
            map.easeTo({ center: coords, zoom: Math.min(Math.max(z + 0.3, map.getZoom() + 1), 16), duration: 650 });
          })
          .catch(() => undefined);
        return;
      }
      if (typeof props.id === 'string') propsRef.current.onSelectTour(props.id);
    });

    if (canHover) {
      let last = false;
      map.on('mousemove', (e: maplibregl.MapMouseEvent) => {
        const layers = [...tapLayers(), ...(map.getLayer(L.snowCircle) ? [L.snowCircle] : [])];
        const hit = map.queryRenderedFeatures(hitBox(e.point, 4), { layers }).length > 0;
        if (hit !== last) {
          map.getCanvas().style.cursor = hit ? 'pointer' : '';
          last = hit;
        }
      });
      map.on('mouseout', () => {
        map.getCanvas().style.cursor = '';
        last = false;
      });
    }

    map.on('load', () => {
      if (mapRef.current !== map) return;
      // Start with the attribution folded into its (i) button; it stays one tap away.
      const attrib = el.querySelector('.maplibregl-ctrl-attrib');
      if (attrib?.classList.contains('maplibregl-compact-show')) {
        attrib.classList.remove('maplibregl-compact-show');
        attrib.setAttribute('open', '');
      }
      setLoadedMap(map);
      emitViewport();
    });

    return () => {
      cancelRouteAnimation();
      userMarkerRef.current?.remove();
      userMarkerRef.current = null;
      routeRef.current = null;
      terrainRef.current = null;
      focusKeyRef.current = null;
      regionsStateRef.current = 'idle';
      pendingPaddingRef.current = null;
      mapRef.current = null;
      setLoadedMap(null);
      map.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─────────────── tours (clustered markers) ───────────────

  const toursFC = useMemo(() => toursToGeoJSON(tours, ratings), [tours, ratings]);
  useEffect(() => {
    const map = getLive();
    if (!map) return;
    (map.getSource(S.tours) as GeoJSONSource | undefined)?.setData(toursFC);
  }, [loadedMap, toursFC]);

  // ─────────────── selected summit marker + dimming ───────────────

  const selectedRoute = selected && selectedId && selected.detail.id === selectedId ? selected : null;

  useEffect(() => {
    const map = getLive();
    if (!map) return;
    const src = map.getSource(S.selected) as GeoJSONSource | undefined;
    const t = selectedId ? tourById.get(selectedId) : undefined;
    const d = selectedRoute?.detail;
    if (selectedId && (t || d)) {
      // Same verdict as the tour card: the full-track rating first, the list rating while the track has none.
      const trackCls = selectedRoute?.track?.risk?.cls;
      const cls: RiskClass = trackCls && trackCls !== 'unknown' ? trackCls : ratings[selectedId] ?? 'unknown';
      const lon = t?.lon ?? d!.summit.lon;
      const lat = t?.lat ?? d!.summit.lat;
      src?.setData(
        pointFC(lon, lat, {
          id: selectedId,
          name: t?.n ?? d?.name ?? '',
          el: Math.round(t?.el ?? d?.summit.el ?? 0) || '',
          cls,
        }),
      );
    } else {
      src?.setData(EMPTY_FC);
    }
    // The selected summit has its own, larger label.
    map.setFilter(
      L.tourLabel,
      selectedId
        ? ['all', ['!', ['has', 'point_count']], ['!=', ['get', 'id'], selectedId]]
        : ['!', ['has', 'point_count']],
    );
    const dim = selectedId ? 0.5 : 1;
    map.setPaintProperty(L.tourPoint, 'circle-opacity', dim);
    map.setPaintProperty(L.tourPoint, 'circle-stroke-opacity', dim);
    map.setPaintProperty(L.tourShadow, 'circle-opacity', dim);
    map.setPaintProperty(L.tourGlyph, 'icon-opacity', dim);
    map.setPaintProperty(L.cluster, 'icon-opacity', selectedId ? 0.65 : 1);
    map.setPaintProperty(L.cluster, 'text-opacity', selectedId ? 0.65 : 1);
  }, [loadedMap, selectedId, tourById, ratings, selectedRoute]);

  // If the track takes a moment to load, bring an off-screen selection into view anyway.
  useEffect(() => {
    if (!getLive() || !selectedId) return;
    const timer = setTimeout(() => {
      const map = mapRef.current;
      const p = propsRef.current;
      if (!map || p.selectedId !== selectedId) return;
      if (p.selected && p.selected.detail.id === selectedId) return;
      const t = tourByIdRef.current.get(selectedId);
      if (!t || inSafeArea(map, t.lon, t.lat)) return;
      fitTokenRef.current++;
      map.easeTo({ center: [t.lon, t.lat], zoom: Math.max(map.getZoom(), 11), duration: 700 });
    }, 450);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedMap, selectedId]);

  // ─────────────── other routes to the selected summit ───────────────

  useEffect(() => {
    const map = getLive();
    if (!map) return;
    const src = map.getSource(S.alts) as GeoJSONSource | undefined;
    src?.setData(selectedId ? altRoutesFC(alternatives, selectedId) : EMPTY_FC);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedMap, alternatives, selectedId]);

  // ─────────────── route network ───────────────

  // The ~6,000 lines go to the map worker in small batches when the page is idle: one setData of all of them is a
  // single long main-thread task (decode + structured clone, ~70 ms on a laptop, several times that on a phone).
  const lines = props.lines;
  useEffect(() => {
    const map = getLive();
    const src = map?.getSource(S.lines) as GeoJSONSource | undefined;
    if (!src) return;
    src.setData(EMPTY_FC);
    if (!lines || !Array.isArray(lines.lines)) return;
    const rows = lines.lines;
    const sections = sectionIds(lines);
    let next = 0;
    let cancelled = false;
    let handle: number | undefined;
    const ric = typeof window.requestIdleCallback === 'function';
    const later = (cb: () => void) => {
      handle = ric ? window.requestIdleCallback(cb, { timeout: 500 }) : window.setTimeout(cb, 40);
    };
    const step = async () => {
      if (cancelled) return;
      // The worker is still busy with the last update: wait. updateData's promise alone doesn't ensure that (it
      // resolves at once when an update is already in flight, and MapLibre then merges the queued batches into one).
      if (!src.loaded()) {
        later(step);
        return;
      }
      const features = routeLineFeatures(rows, next, next + LINES_BATCH, sections);
      next += LINES_BATCH;
      try {
        if (features.length) await src.updateData({ add: features }, true);
      } catch (e) {
        console.error('[skitour] route lines', e);
      }
      if (!cancelled && next < rows.length) later(step);
    };
    later(step);
    return () => {
      cancelled = true;
      if (handle !== undefined) (ric ? window.cancelIdleCallback(handle) : window.clearTimeout(handle));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedMap, lines]);

  // With a route open, the network steps back so the open route and its alternatives stand out.
  useEffect(() => {
    const map = getLive();
    if (!map) return;
    const k = selectedId ? 0.45 : 1;
    map.setPaintProperty(L.netLine, 'line-opacity', ['interpolate', ['linear'], ['zoom'], 10, 0.55 * k, 12, 0.9 * k]);
    map.setPaintProperty(L.netCasing, 'line-opacity', ['interpolate', ['linear'], ['zoom'], 10, 0.35 * k, 12, 0.7 * k]);
  }, [loadedMap, selectedId]);

  // ─────────────── selected route ───────────────

  useEffect(() => {
    const map = getLive();
    if (!map) return;
    const routeSrc = map.getSource(S.route) as GeoJSONSource | undefined;
    const startSrc = map.getSource(S.routeStart) as GeoJSONSource | undefined;
    const turnSrc = map.getSource(S.routeTurn) as GeoJSONSource | undefined;

    if (!selectedRoute) {
      if (routeRef.current) {
        cancelRouteAnimation();
        routeRef.current = null;
        stopsRef.current = [];
        routeSrc?.setData(EMPTY_FC);
        startSrc?.setData(EMPTY_FC);
        turnSrc?.setData(EMPTY_FC);
        applyRamp(0); // empty stops → fully transparent ramp
      }
      return;
    }

    const { detail, track, range } = selectedRoute;
    stopsRef.current = trackStops(detail, track?.samples);

    // A turnaround marker where you turn before the top.
    const n = detail.lat.length;
    const i1 = range ? Math.max(0, Math.min(n - 1, range[1])) : n - 1;
    startSrc?.setData(
      pointFC(detail.start.lon, detail.start.lat, {
        name: detail.start.label || 'Start',
        el: Math.round(detail.start.el) || '',
      }),
    );
    turnSrc?.setData(
      range && i1 < n - 1
        ? pointFC(detail.lon[i1], detail.lat[i1], { name: 'Turn around', el: Math.round(detail.el[i1]) || '' })
        : EMPTY_FC,
    );

    if (routeRef.current?.id === detail.id) {
      // Same tour, new colours (bulletin refreshed, your turnaround moved): recolour in place, no refit.
      if (!animRef.current.raf && !animRef.current.timer) applyRamp(1);
      return;
    }

    routeRef.current = { id: detail.id, detail };
    routeSrc?.setData(trackLine(detail));
    const travelled = fitRoute(true);
    drawRoute(travelled ? 650 : 120);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedMap, selectedRoute]);

  // ─────────────── overlays ───────────────

  const { slope, skiRoutes, wildlife, danger, snow } = overlays;
  useEffect(() => {
    const map = getLive();
    if (!map) return;
    const state: Record<keyof typeof OVERLAY_LAYERS, boolean> = { slope, skiRoutes, wildlife, danger, snow };
    (Object.keys(OVERLAY_LAYERS) as (keyof typeof OVERLAY_LAYERS)[]).forEach((k) => {
      for (const id of OVERLAY_LAYERS[k]) map.setLayoutProperty(id, 'visibility', state[k] ? 'visible' : 'none');
    });

    // Region polygons are only fetched the first time the danger overlay is switched on.
    if (danger && regionsStateRef.current === 'idle') {
      regionsStateRef.current = 'loading';
      fetch(REGIONS_URL)
        .then((r) => (r.ok ? r.json() : null))
        .then((fc: GeoJSON.FeatureCollection | null) => {
          if (mapRef.current !== map) return;
          if (fc && fc.type === 'FeatureCollection') {
            (map.getSource(S.regions) as GeoJSONSource | undefined)?.setData(fc);
            regionsStateRef.current = 'done';
          } else {
            regionsStateRef.current = 'idle';
          }
        })
        .catch(() => {
          if (mapRef.current === map) regionsStateRef.current = 'idle';
        });
    }
  }, [loadedMap, slope, skiRoutes, wildlife, danger, snow]);

  useEffect(() => {
    const map = getLive();
    if (!map) return;
    map.setPaintProperty(L.dangerFill, 'fill-color', dangerColorExpression(regionLevels));
  }, [loadedMap, regionLevels]);

  // ─────────────── snow depth (SLF stations) ───────────────

  // A clock for the snow layer while it is on: ages ("25 min ago"), stations turning too old, SLF's daily data going
  // out of date. It is set afresh while rendering when the overlay comes on, so the first frame never judges ages by
  // an old clock, and when the page comes back (background timers sleep).
  const [now, setNow] = useState(() => Date.now());
  const [clockOn, setClockOn] = useState(snow);
  if (clockOn !== snow) {
    setClockOn(snow);
    if (snow) setNow(Date.now());
  }
  useEffect(() => {
    if (!snow) return;
    const tick = () => setNow(Date.now());
    const onVisible = () => {
      if (document.visibilityState === 'visible') tick();
    };
    const id = window.setInterval(tick, 60_000);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('pageshow', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('pageshow', tick);
    };
  }, [snow]);

  // SLF's daily new snow counts only while current. Missing (didn't load, or not passed) or out of date: "+N" is the
  // measured change only, and the legend and card say so (SnowMapPanel dailyNotice).
  const { current: dailyCurrent, lastDate: dailyLastDate } = dailySnowState(props.snowDailyDates, now);
  const snowFC = useMemo(
    () => snowToGeoJSON(snowStations, { now, dailyCurrent }),
    [snowStations, now, dailyCurrent],
  );
  // The clock ticks every minute: hand the map new data only when what it draws changes.
  const snowSig = useMemo(
    () =>
      snowFC.features
        .map((f) => `${f.properties?.code}|${f.properties?.cls}|${f.properties?.label}|${f.properties?.fresh}`)
        .join(';'),
    [snowFC],
  );
  useEffect(() => {
    const map = getLive();
    if (!map) return;
    (map.getSource(S.snow) as GeoJSONSource | undefined)?.setData(snowFC);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedMap, snowStations, snowSig]);

  // The station card: closed when the overlay goes off or the station drops out of the data.
  const selStation = useMemo(
    () => (snow && snowSel ? snowStations.find((s) => s.code === snowSel) ?? null : null),
    [snow, snowSel, snowStations],
  );
  useEffect(() => {
    if (snowSel && !selStation) setSnowSel(null);
  }, [snowSel, selStation]);
  useEffect(() => {
    const map = getLive();
    if (!map) return;
    map.setFilter(L.snowSel, snowSelFilter(selStation ? selStation.code : null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedMap, selStation]);
  // Escape closes the card (capture + preventDefault: not the open tour as well). A modal, menu or search in front
  // closes first: they handle their own Escape.
  useEffect(() => {
    if (!selStation) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (popupInFront(document)) return;
      e.preventDefault();
      setSnowSel(null);
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [selStation]);

  // ─────────────── 3D terrain ───────────────

  useEffect(() => {
    const map = getLive();
    if (!map) return;
    const first = terrainRef.current === null;
    if (terrainRef.current === terrain3d) return;
    terrainRef.current = terrain3d;
    setInteractivity3d(map, terrain3d);
    if (terrain3d) {
      map.setTerrain({ source: S.terrain, exaggeration: TERRAIN_EXAGGERATION });
      if (routeRef.current) fitRoute(true);
      else {
        const c = map.getCenter();
        moveCamera(
          map,
          { center: c, zoom: map.getZoom(), bearing: map.getBearing(), pitch: PITCH_3D },
          knownGroundEl(map, c.lng, c.lat),
          { duration: 1000 },
        );
      }
    } else {
      map.setTerrain(null);
      if (first) return;
      if (routeRef.current && !userMovedRef.current) fitRoute(true);
      else map.easeTo({ pitch: 0, bearing: 0, duration: 700 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedMap, terrain3d]);

  // ─────────────── fly-to requests ───────────────

  const fLat = focus?.lat;
  const fLon = focus?.lon;
  const fZoom = focus?.zoom;
  const fKey = focus?.key;
  useEffect(() => {
    const map = getLive();
    if (!map || fLat === undefined || fLon === undefined) return;
    if (!Number.isFinite(fLat) || !Number.isFinite(fLon)) return;
    const sig = `${fKey}|${fLat}|${fLon}|${fZoom ?? ''}`;
    if (focusKeyRef.current === sig) return;
    focusKeyRef.current = sig;
    fitTokenRef.current++;
    // Search pick / my location: the next sheet padding change must keep this view, not re-frame the route.
    userMovedRef.current = true;
    moveCamera(
      map,
      {
        center: new maplibregl.LngLat(fLon, fLat),
        zoom: fZoom ?? Math.max(map.getZoom(), 12),
        bearing: map.getBearing(),
        pitch: map.getPitch(),
      },
      knownGroundEl(map, fLon, fLat),
      { fly: true, speed: 1.3, maxDuration: 2500 },
    );
  }, [loadedMap, fKey, fLat, fLon, fZoom]);

  // ─────────────── user location ───────────────

  const uLat = userLocation?.lat;
  const uLon = userLocation?.lon;
  useEffect(() => {
    const map = getLive();
    if (!map) return;
    if (uLat === undefined || uLon === undefined || !Number.isFinite(uLat) || !Number.isFinite(uLon)) {
      userMarkerRef.current?.remove();
      userMarkerRef.current = null;
      return;
    }
    if (!userMarkerRef.current) {
      const el = document.createElement('div');
      el.className = 'skt-user';
      el.setAttribute('aria-label', 'Your location');
      el.innerHTML = '<span class="skt-user__pulse"></span><span class="skt-user__dot"></span>';
      userMarkerRef.current = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([uLon, uLat]).addTo(map);
    } else {
      userMarkerRef.current.setLngLat([uLon, uLat]);
    }
  }, [loadedMap, uLat, uLon]);

  // ─────────────── bottom sheet padding ───────────────

  useEffect(() => {
    const map = getLive();
    const el = containerRef.current;
    if (!map || !el) return;
    const h = el.clientHeight;
    const pb = clampBottom(bottomPadding, h);

    // Keep the attribution just above the sheet.
    const ctrl = el.querySelector<HTMLElement>('.maplibregl-ctrl-bottom-left');
    if (ctrl) ctrl.style.transform = `translateY(${-pb}px)`;

    const apply = () => {
      const cur = map.getPadding();
      if (Math.abs((cur.bottom ?? 0) - pb) < 1) return;
      const next = { top: cur.top ?? 0, bottom: pb, left: cur.left ?? 0, right: cur.right ?? 0 };
      if (routeRef.current && !userMovedRef.current) {
        // A route is on screen and the user hasn't moved: re-frame it above the sheet.
        map.setPadding(next);
        fitRoute(true);
        return;
      }
      // Otherwise keep the content still: the point now at the new visual centre becomes the centre.
      const w = el.clientWidth;
      const centre = map.unproject([w / 2 + (next.left - next.right) / 2, (h + next.top - pb) / 2]);
      map.jumpTo({ center: centre, padding: next });
    };
    if (map.isMoving()) pendingPaddingRef.current = apply;
    else apply();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedMap, bottomPadding]);

  return (
    <div
      className="skt-map relative h-full w-full overflow-hidden"
      style={
        {
          background: MAP_BACKGROUND,
          '--skt-snow-pb': `${Number.isFinite(bottomPadding) ? Math.max(0, bottomPadding) : 0}px`,
        } as React.CSSProperties
      }
    >
      {/* inline position: maplibre-gl.css sets .maplibregl-map { position: relative } */}
      <div ref={containerRef} style={{ position: 'absolute', inset: 0 }} />
      {snow && !failed ? (
        <SnowMapPanel
          stations={snowStations}
          now={now}
          dailyCurrent={dailyCurrent}
          dailyLastDate={dailyLastDate}
          fetchedAt={props.snowFetchedAt}
          status={props.snowStatus}
          onRetry={props.onRetrySnow}
          selected={selStation}
          onCloseStation={() => setSnowSel(null)}
          tour={selectedId}
        />
      ) : null}
      {failed ? <MapUnavailable text="The map can’t start on this device. The tour list still works." /> : null}
      <style>{MAP_CSS}</style>
    </div>
  );
}

const MAP_CSS = `
.skt-map .maplibregl-canvas:focus-visible { outline: 2px solid ${USER_BLUE}; outline-offset: -2px; }
.skt-map .maplibregl-ctrl-bottom-left { transition: transform 280ms cubic-bezier(.2,.8,.2,1); }
.skt-map .maplibregl-ctrl-bottom-left .maplibregl-ctrl { margin: 0 0 8px 8px; }
.skt-map .maplibregl-ctrl-attrib {
  font-size: 10.5px; line-height: 1.45; color: #334155;
  background: rgba(255,255,255,0.78);
  -webkit-backdrop-filter: blur(10px) saturate(1.4); backdrop-filter: blur(10px) saturate(1.4);
  border-radius: 12px; box-shadow: 0 1px 3px rgba(15,23,42,0.12);
}
.skt-map .maplibregl-ctrl-attrib a { color: inherit; }
.skt-map .maplibregl-ctrl-attrib.maplibregl-compact { min-height: 24px; padding: 2px 26px 2px 8px; }
.skt-map .maplibregl-ctrl-attrib.maplibregl-compact:not(.maplibregl-compact-show) { padding: 0; min-width: 24px; }
.skt-map .maplibregl-ctrl-attrib-button { width: 24px; height: 24px; border-radius: 12px; background-color: transparent; }
.skt-map .maplibregl-ctrl-bottom-left .maplibregl-ctrl-attrib.maplibregl-compact .maplibregl-ctrl-attrib-button { left: 0; }
.skt-map .maplibregl-ctrl-bottom-left .maplibregl-ctrl-attrib.maplibregl-compact-show { padding: 2px 8px 2px 26px; }
/* Snow legend + station card: top left, under the phone search bar (top 10 + 48 px), clear of the map buttons on the
   right (12 + 48 px) and above the bottom sheet (--skt-snow-pb). Wide screens have no search bar over the map. */
.skt-snow {
  position: absolute; z-index: 10; pointer-events: none;
  top: calc(env(safe-area-inset-top, 0px) + 70px);
  left: calc(env(safe-area-inset-left, 0px) + 12px);
  width: min(288px, calc(100% - 84px - env(safe-area-inset-left, 0px) - env(safe-area-inset-right, 0px)));
  max-height: calc(100% - env(safe-area-inset-top, 0px) - 82px - var(--skt-snow-pb, 0px));
}
@media (min-width: 768px) {
  .skt-snow {
    top: calc(env(safe-area-inset-top, 0px) + 12px);
    max-height: calc(100% - env(safe-area-inset-top, 0px) - 24px - var(--skt-snow-pb, 0px));
  }
}
.skt-user { position: relative; width: 18px; height: 18px; pointer-events: none; }
.skt-user__dot { position: absolute; inset: 0; border-radius: 50%; background: ${USER_BLUE};
  border: 3px solid #fff; box-shadow: 0 1px 4px rgba(15,23,42,0.35); }
.skt-user__pulse { position: absolute; inset: 0; border-radius: 50%; background: rgba(37,99,235,0.35);
  animation: skt-pulse 2.4s cubic-bezier(.2,.6,.3,1) infinite; }
@keyframes skt-pulse { 0% { transform: scale(1); opacity: .75; } 100% { transform: scale(3.6); opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  .skt-user__pulse { animation: none; transform: scale(2.2); opacity: .22; }
  .skt-map .maplibregl-ctrl-bottom-left { transition: none; }
}
`;
