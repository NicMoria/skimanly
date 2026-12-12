import type { SnowMapGrid, SnowMapLayerId } from '@/lib/types';

/** base64 of raw bytes. */
export const b64 = (bytes: readonly number[]): string => Buffer.from(Uint8Array.from(bytes)).toString('base64');

/** Synthetic grid bbox: one degree square over the Bernese Oberland. */
export const BBOX: [number, number, number, number] = [7, 46, 8, 47];

/**
 * A synthetic SnowMapGrid (default 4×3 over BBOX). `bytes` row by row from the north-west corner; unit 2 cm for
 * depth, 1 cm for new snow, like the API.
 */
export function makeGrid(layer: SnowMapLayerId, bytes: readonly number[], extra: Partial<SnowMapGrid> = {}): SnowMapGrid {
  const w = extra.w ?? 4;
  const h = extra.h ?? 3;
  const past = layer === 'past24' || layer === 'past72';
  return {
    layer,
    w,
    h,
    bbox: BBOX,
    values: b64(bytes),
    unitCm: layer === 'depth' ? 2 : 1,
    from: '2026-12-10T16:00:00Z',
    to: '2026-12-12T16:00:00Z',
    source: past ? 'slf-bulletin' : layer === 'depth' ? 'meteoswiss-kenda-ch1' : 'meteoswiss-icon-ch2',
    fetchedAt: '2026-12-12T10:05:00Z',
    ...extra,
  };
}
