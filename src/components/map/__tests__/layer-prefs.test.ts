import { describe, expect, it } from 'vitest';
import { DEFAULT_LAYERS, validateLayers } from '../layer-prefs';

describe('saved map layers: the new switches', () => {
  it('turns wildlife and firing areas and lifts, huts and stops on by default', () => {
    expect(DEFAULT_LAYERS.overlays).toEqual({
      danger: true,
      slope: false,
      skiRoutes: true,
      restricted: true,
      access: true,
      snow: false,
    });
    expect(validateLayers(undefined).overlays).toEqual(DEFAULT_LAYERS.overlays);
    expect(validateLayers(null)).toEqual(DEFAULT_LAYERS);
  });

  it('does not carry the old wildlife switch (off by default, saved with every change) into the new one', () => {
    // a phone that saved the old prefs: wildlife off was only the old default
    const old = validateLayers({
      v: 2,
      overlays: { danger: true, slope: true, skiRoutes: true, wildlife: false, snow: false },
      terrain3d: false,
      snowLayer: 'depth',
    });
    expect(old.overlays.restricted).toBe(true);
    expect(old.overlays.access).toBe(true);
    expect(old.overlays.slope).toBe(true); // the other choices stay
    expect('wildlife' in old.overlays).toBe(false);
    // and the old switch on maps to nothing either: the new one is on anyway
    expect(validateLayers({ v: 2, overlays: { wildlife: true } }).overlays.restricted).toBe(true);
    // prefs from before v2
    expect(validateLayers({ overlays: { wildlife: false } }).overlays).toMatchObject({ restricted: true, access: true });
  });

  it('keeps a choice made on the new switches, and repairs anything that isn’t one', () => {
    const off = validateLayers({ v: 2, overlays: { restricted: false, access: false } });
    expect(off.overlays.restricted).toBe(false);
    expect(off.overlays.access).toBe(false);
    for (const bad of ['false', 0, null, {}]) {
      const v = validateLayers({ v: 2, overlays: { restricted: bad, access: bad } });
      expect(v.overlays.restricted, String(bad)).toBe(true);
      expect(v.overlays.access, String(bad)).toBe(true);
    }
  });
});
