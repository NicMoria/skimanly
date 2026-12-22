/** Hand a file to another app through the phone's share sheet (Web Share). */

type Nav = Partial<Pick<Navigator, 'canShare' | 'share'>>;

/** Safari can share any file; Chrome on Android refuses GPX, and most computers have no share sheet. */
export function canShareFile(file: File, nav: Nav): boolean {
  try {
    return !!nav.canShare?.({ files: [file] });
  } catch {
    return false;
  }
}

/** Call straight from a tap: browsers refuse a share without one. */
export async function shareFile(file: File, nav: Nav): Promise<'shared' | 'cancelled' | 'failed'> {
  try {
    if (!nav.share) return 'failed';
    await nav.share({ files: [file] });
    return 'shared';
  } catch (err) {
    return (err as { name?: string } | null)?.name === 'AbortError' ? 'cancelled' : 'failed';
  }
}
