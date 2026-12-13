/**
 * Camera work queued for "once the map is still" never starts inside MapLibre's own 'moveend' (camera-queue.ts).
 *
 * Regression: close a tour (the camera eases back, with the sheet's padding queued for its end), then open another
 * tour during that ease. The fly-in interrupts the ease, MapLibre fires 'moveend' from inside its _stop(), and the
 * queued padding used to start a nested flight right there: two animation frames were then pending at once, the orphan
 * threw on the next drag and the map froze for good.
 */
import { describe, expect, it } from 'vitest';
import { afterCameraEvent, runPendingAfterMove } from '../camera-queue';

/** Just enough of MapLibre's Camera: one frame id per ease, _stop() cancels it and fires 'moveend' synchronously. */
class FakeMap {
  frames = new Set<number>();
  private nextId = 1;
  private frame: number | null = null;
  private onEnd: (() => void) | null = null;
  private moving = false;
  private handlers: (() => void)[] = [];
  onMoveEnd(fn: () => void) {
    this.handlers.push(fn);
  }
  isMoving() {
    return this.moving;
  }
  private stop() {
    if (this.frame != null) {
      this.frames.delete(this.frame);
      this.frame = null;
    }
    const end = this.onEnd;
    this.onEnd = null;
    end?.();
  }
  /** easeTo / flyTo: stop the running one (its 'moveend' fires now), then request a frame. */
  ease() {
    this.stop();
    this.moving = true;
    this.onEnd = () => {
      this.moving = false;
      for (const h of this.handlers) h();
    };
    this.frame = this.nextId++;
    this.frames.add(this.frame);
  }
  /** The running animation reaches its end. */
  finish() {
    this.stop();
  }
}

const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe('runPendingAfterMove', () => {
  it('the old synchronous handler leaves two frames pending (the freeze this guards against)', () => {
    const map = new FakeMap();
    const pending: { current: (() => void) | null } = { current: null };
    map.onMoveEnd(() => {
      const p = pending.current;
      pending.current = null;
      p?.();
    });
    pending.current = () => map.ease(); // the sheet padding's re-fit
    map.ease(); // closing: back to the saved camera
    map.ease(); // another tour opens during that ease
    expect(map.frames.size).toBe(2);
  });

  it('close, then open another tour at once: never two frames pending; the padding runs after the fly-in', async () => {
    const map = new FakeMap();
    const pending: { current: (() => void) | null } = { current: null };
    let applied = 0;
    map.onMoveEnd(() => runPendingAfterMove(map, pending, () => true));
    pending.current = () => {
      applied++;
      map.ease();
    };
    map.ease(); // closing
    map.ease(); // the fly-in interrupts it: 'moveend' fires from inside
    expect(map.frames.size).toBe(1);
    await tick();
    // still flying: queued again for the fly-in's end, not run
    expect(applied).toBe(0);
    expect(pending.current).not.toBeNull();
    expect(map.frames.size).toBe(1);
    map.finish();
    await tick();
    expect(applied).toBe(1);
    expect(map.frames.size).toBe(1);
  });

  it('runs at once (on a microtask) when the move simply ended; a newer queued one wins; nothing once dead', async () => {
    const map = new FakeMap();
    const calls: string[] = [];
    const pending: { current: (() => void) | null } = { current: () => calls.push('old') };
    runPendingAfterMove(map, pending, () => true);
    pending.current = () => calls.push('new');
    await tick();
    expect(calls).toEqual(['new']);
    expect(pending.current).toBeNull();

    pending.current = () => calls.push('dead');
    runPendingAfterMove(map, pending, () => false);
    await tick();
    expect(calls).toEqual(['new']);
  });
});

describe('afterCameraEvent', () => {
  it('defers the call past the current stack and drops it when no longer alive', async () => {
    const calls: number[] = [];
    afterCameraEvent(() => calls.push(1));
    afterCameraEvent(() => calls.push(2), () => false);
    expect(calls).toEqual([]);
    await tick();
    expect(calls).toEqual([1]);
  });
});
