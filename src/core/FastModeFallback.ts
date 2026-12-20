/**
 * Decides when sustained very low frame rates should switch the game to adaptive fast mode (direct render, cut
 * shadows and filtering) for the rest of the session. DOM-free so it can be tested headless.
 *
 * The switch is one-way, so it must not fire on a passing stall: it waits out a settle window after anything that
 * changes the rendering cost (a new canyon, a graphics change, a dynamic-resolution step), lets dynamic resolution
 * try its lower scales first, and tolerates the odd quick frame inside a slow stretch instead of starting over.
 */

/** Frames slower than this (under 10 fps) count towards the switch. */
export const FAST_MODE_SLOW_FRAME_MS = 100;
/** Longer frames are loading hitches or tab switches, not rendering cost: neither counted nor resetting. */
export const FAST_MODE_HITCH_MS = 1500;
/** Slow time needed once dynamic resolution has no lower scale left (or is off). */
export const FAST_MODE_SUSTAIN_MS = 2500;
/**
 * Slow time after which the switch happens even while dynamic resolution could still step down: it ignores
 * frames over 250 ms, so below 4 fps it never would.
 */
export const FAST_MODE_SUSTAIN_ANYWAY_MS = 6000;
/** Grace period after a change to the rendering cost. */
export const FAST_MODE_SETTLE_MS = 3000;
/** This many quick frames in a row end a slow stretch. */
const QUICK_FRAMES_TO_RESET = 3;

export class FastModeFallback {
  private slowMs = 0;
  private quickFrames = 0;
  private settleUntil = -Infinity;

  /** Starts a grace period (and forgets the slow stretch) after something changed what a frame costs. */
  settle(nowMs: number, settleMs = FAST_MODE_SETTLE_MS): void {
    this.slowMs = 0;
    this.quickFrames = 0;
    this.settleUntil = Math.max(this.settleUntil, nowMs + settleMs);
  }

  /**
   * Feeds one frame. `eligible` is false while loading or hidden; `scalerHasRoom` is true while dynamic
   * resolution can still lower the render scale. Returns true on the frame the fallback should engage.
   */
  sample(nowMs: number, frameWallMs: number, eligible: boolean, scalerHasRoom: boolean): boolean {
    if (!eligible || nowMs < this.settleUntil) {
      this.slowMs = 0;
      this.quickFrames = 0;
      return false;
    }
    if (frameWallMs >= FAST_MODE_HITCH_MS) return false;
    if (frameWallMs > FAST_MODE_SLOW_FRAME_MS) {
      this.slowMs += frameWallMs;
      this.quickFrames = 0;
    } else if (++this.quickFrames >= QUICK_FRAMES_TO_RESET) {
      this.slowMs = 0;
    }
    return this.slowMs >= (scalerHasRoom ? FAST_MODE_SUSTAIN_ANYWAY_MS : FAST_MODE_SUSTAIN_MS);
  }
}
