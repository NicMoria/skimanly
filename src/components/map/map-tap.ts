/**
 * What a tap on the map does when it hit no tour pin, route line or alternative (those are handled first). Pure.
 *
 *  1. a snow station under the finger → its card ('station');
 *  2. else a card on screen (station, snow spot or restricted area) → it closes, and nothing else happens ('closeCard');
 *  3. else, when the tap has something to dismiss in the app — the search, an open tour, a full sheet — it goes to the
 *     app's onMapClick as it did before the snow map existed ('mapClick'), so the snow map never takes that tap away;
 *  4. else a spot with snow map data under the finger → its card ('spot'); with the wildlife and firing areas shown,
 *     the caller also looks for one there (spotLooksForArea) and the card offers its rules (SPOT_AREA_LINE), so an
 *     area under the snow map is never out of reach;
 *  5. else, with the wildlife and firing areas shown, a look for one under the finger ('restricted': the caller checks
 *     the tile and asks geo.admin; when there is none it does what 'mapClick' does);
 *  6. else 'mapClick'.
 */
export type EmptyMapTap = 'station' | 'closeCard' | 'mapClick' | 'spot' | 'restricted';

export function emptyMapTap(o: {
  /** A snow station's hit disc is under the finger. */
  station: boolean;
  /** A station, spot or restricted-area card is on screen (rendered, not merely remembered). */
  cardShown: boolean;
  /** The app has something a map tap dismisses (search open, a tour open, the sheet full). */
  dismisses: boolean;
  /** The snow map has a value (or a known "no value") under the finger. */
  spot: boolean;
  /** The wildlife and firing areas are on and drawn at this zoom. */
  restricted?: boolean;
}): EmptyMapTap {
  if (o.station) return 'station';
  if (o.cardShown) return 'closeCard';
  if (o.dismisses) return 'mapClick';
  if (o.spot) return 'spot';
  return o.restricted ? 'restricted' : 'mapClick';
}

/** The spot card's line when a wildlife or firing area is under the spot: a tap opens that area's card. */
export const SPOT_AREA_LINE = 'Wildlife or firing area here · Rules';

/** Whether a tap also looks for a wildlife or firing area under the finger (its tile pixel) for the spot card. */
export function spotLooksForArea(action: EmptyMapTap, restricted: boolean): boolean {
  return action === 'spot' && restricted;
}
