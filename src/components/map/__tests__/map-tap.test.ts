import { describe, expect, it } from 'vitest';
import { SNOW_MAP_LAYERS } from '@/lib/types';
import { chipKeyTarget } from '../SnowLayerChips';
import { SPOT_AREA_LINE, emptyMapTap, spotLooksForArea } from '../map-tap';

describe('a tap on empty map with the snow map on', () => {
  const tap = (o: Partial<Parameters<typeof emptyMapTap>[0]>) =>
    emptyMapTap({ cardShown: false, dismisses: false, spot: false, ...o });

  it('still closes the search / the open tour / the full sheet, never opening a spot card instead', () => {
    // before: every tap over Switzerland hit a spot, so onMapClick never ran while the snow map was on
    expect(tap({ dismisses: true, spot: true })).toBe('mapClick');
    expect(tap({ dismisses: true })).toBe('mapClick');
  });

  it('opens a spot card when there is nothing to dismiss', () => {
    expect(tap({ spot: true })).toBe('spot');
    expect(tap({})).toBe('mapClick');
  });

  it('closes a card on screen first, and only that', () => {
    expect(tap({ cardShown: true, spot: true })).toBe('closeCard');
    expect(tap({ cardShown: true, dismisses: true, spot: true })).toBe('closeCard');
  });

  it('a card that is not on screen (its layer failed) does not eat the tap', () => {
    // cardShown is the rendered card, not a remembered spot: with no card shown the tap goes on
    expect(tap({ cardShown: false, dismisses: true, spot: true })).toBe('mapClick');
    expect(tap({ cardShown: false, spot: true })).toBe('spot');
  });

  it('has no station action: stations are not drawn, a tap near one opens the spot card (it names the station)', () => {
    expect(emptyMapTap({ cardShown: false, dismisses: false, spot: true })).toBe('spot');
    // an old caller passing `station` changes nothing
    expect(emptyMapTap({ station: true, cardShown: false, dismisses: false, spot: true } as Parameters<typeof emptyMapTap>[0])).toBe(
      'spot',
    );
  });

  it('with no spot (outside the grid), a wildlife or firing area gets the tap', () => {
    expect(tap({ restricted: true })).toBe('restricted');
    expect(tap({ restricted: true, dismisses: true })).toBe('mapClick');
    expect(tap({ restricted: true, cardShown: true })).toBe('closeCard');
  });

  it('a spot over a wildlife or firing area still reaches the area (regression: the snow map took every such tap)', () => {
    // the snow map has a value nearly everywhere: the spot card opens, and the area under it is looked for as well
    const action = tap({ spot: true, restricted: true });
    expect(action).toBe('spot');
    expect(spotLooksForArea(action, true)).toBe(true);
    // not when the areas are off or not drawn at this zoom, and never for other actions
    expect(spotLooksForArea(action, false)).toBe(false);
    for (const other of ['closeCard', 'mapClick', 'restricted'] as const) expect(spotLooksForArea(other, true)).toBe(false);
    expect(SPOT_AREA_LINE).toBe('Wildlife or firing area here · Rules');
  });
});

describe('snow layer chips keyboard (radio group)', () => {
  it('moves with the arrow keys and wraps, Home / End jump to the ends', () => {
    expect(chipKeyTarget('depth', 'ArrowRight')).toBe('past24');
    expect(chipKeyTarget('depth', 'ArrowDown')).toBe('past24');
    expect(chipKeyTarget('depth', 'ArrowLeft')).toBe('next48');
    expect(chipKeyTarget('next48', 'ArrowRight')).toBe('depth');
    expect(chipKeyTarget('past72', 'ArrowUp')).toBe('past24');
    expect(chipKeyTarget('past72', 'Home')).toBe(SNOW_MAP_LAYERS[0]);
    expect(chipKeyTarget('past72', 'End')).toBe(SNOW_MAP_LAYERS[SNOW_MAP_LAYERS.length - 1]);
    expect(chipKeyTarget('past72', 'Enter')).toBeNull();
    expect(chipKeyTarget('past72', 'Tab')).toBeNull();
  });
});
