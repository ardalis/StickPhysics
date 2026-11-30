/**
 * Decides whether a display frame needs drawing (#44). Drawing is the expensive part of a frame
 * (an MSAA canvas and a 2048² shadow map; on software WebGL about 2 CPU cores per page), so the
 * scene draws only when something visible changed. Pure bookkeeping, no Three.js, so Vitest can
 * cover it.
 *
 * Two ways to mark a frame dirty:
 * - {@link request}: "something visible changed" (a view was added, a colour changed, the
 *   camera moved). Any number of requests before a frame cost one draw.
 * - {@link noteState}: the caller passes a key for state the scene only reads (e.g. the
 *   simulated frame number); the frame is dirty when the key differs from the last one drawn.
 */
export class RenderGate {
  /** The first frame always draws. */
  private dirty = true;
  private lastKey: string | undefined;
  private drawn = 0;

  /** Marks the next frame as needing a draw. */
  request(): void {
    this.dirty = true;
  }

  /** Marks the next frame dirty if `key` differs from the last key noted. */
  noteState(key: string): void {
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.dirty = true;
    }
  }

  /** Whether the next frame will draw. */
  get pending(): boolean {
    return this.dirty;
  }

  /** Returns whether this frame should draw, and clears the request if so. */
  consume(): boolean {
    if (!this.dirty) return false;
    this.dirty = false;
    this.drawn++;
    return true;
  }

  /** Frames drawn so far (each {@link consume} that returned true). */
  get drawnFrames(): number {
    return this.drawn;
  }
}
