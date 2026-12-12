import type { MapOverlays, SnowMapLayerId } from '@/lib/types';
import { isSnowMapLayer } from './snowmap-data';

/** The map's saved choices (localStorage STORAGE_KEYS.layers): overlays, 3D, and the snow map's layer. */
export interface LayerPrefs {
  /** 2 = saved since the route lines became tappable (an older skiRoutes value was only the old default). */
  v: 2;
  overlays: MapOverlays;
  terrain3d: boolean;
  /** The snow map's layer (shown while overlays.snow is on). */
  snowLayer: SnowMapLayerId;
}

export const DEFAULT_LAYERS: LayerPrefs = {
  v: 2,
  overlays: { danger: true, slope: false, skiRoutes: true, restricted: true, access: true, snow: false },
  terrain3d: false,
  snowLayer: 'depth',
};

/** Repairs a stored value: unknown or missing fields fall back to the defaults. */
export function validateLayers(v: unknown): LayerPrefs {
  const o = (v ?? {}) as Partial<LayerPrefs>;
  // Winter map only: an old saved base map choice (summer / aerial) is ignored.
  const ov = (o.overlays ?? {}) as Partial<MapOverlays>;
  const b = (x: unknown, d: boolean) => (typeof x === 'boolean' ? x : d);
  return {
    v: 2,
    overlays: {
      danger: b(ov.danger, true),
      slope: b(ov.slope, false),
      // On by default (tappable route lines). Before v2 every layer change also saved the old default (off), so
      // only a choice made since then is kept.
      skiRoutes: o.v === 2 ? b(ov.skiRoutes, true) : true,
      // New keys, on by default. The old `wildlife` switch (off by default, saved with every layer change) is
      // ignored: a saved value here is a choice made on this switch.
      restricted: b(ov.restricted, true),
      access: b(ov.access, true),
      snow: b(ov.snow, false),
    },
    terrain3d: b(o.terrain3d, false),
    snowLayer: isSnowMapLayer(o.snowLayer) ? o.snowLayer : DEFAULT_LAYERS.snowLayer,
  };
}
