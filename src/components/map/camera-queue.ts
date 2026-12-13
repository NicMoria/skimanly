/**
 * Camera work that waits for the map to stop moving (the sheet's padding, the 3D route refinement).
 *
 * MapLibre fires 'moveend' synchronously from inside its own `_stop()` when a new camera animation interrupts a
 * running one. A camera move started right there is nested inside the interrupting call, which then overwrites the
 * nested animation's frame id and leaves an orphan render task behind. The next drag cancels only the current frame;
 * the orphan then throws ("this._onEaseFrame is not a function"), MapLibre's task queue stays "already running" and
 * the map never redraws again. So nothing that can move the camera runs inside a 'moveend' handler itself: it runs on
 * a microtask, after the interrupting call has finished.
 */

/** The part of a MapLibre map this needs. */
export interface MovingMap {
  isMoving(): boolean;
}

export type Schedule = (cb: () => void) => void;

const microtask: Schedule = (cb) => queueMicrotask(cb);

/** Runs `fn` once the current call (MapLibre's own _stop / 'moveend' included) has returned, if `alive()` then. */
export function afterCameraEvent(fn: () => void, alive: () => boolean = () => true, schedule: Schedule = microtask): void {
  schedule(() => {
    if (alive()) fn();
  });
}

/**
 * The 'moveend' side of a queued "once the map is still" callback (`pending`): taken off the queue now, run on a
 * microtask if the map is still by then. If a new move started meanwhile (the 'moveend' came from an animation being
 * interrupted), it goes back on the queue for that move's end; one queued meanwhile replaces it (each of these applies
 * the latest state, so the newest wins).
 */
export function runPendingAfterMove(
  map: MovingMap,
  pending: { current: (() => void) | null },
  alive: () => boolean,
  schedule: Schedule = microtask,
): void {
  const p = pending.current;
  if (!p) return;
  pending.current = null;
  schedule(() => {
    if (!alive()) return;
    const next = pending.current ?? p;
    if (map.isMoving()) {
      pending.current = next;
      return;
    }
    pending.current = null;
    next();
  });
}
