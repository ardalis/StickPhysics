/**
 * Render rate for the debug overlay: frames actually drawn per second of wall time, averaged over
 * a window so the number is readable rather than flickering. The scene renders on demand (#44),
 * so a display frame that drew nothing still counts toward the elapsed time but not the frames;
 * an idle page reads 0. Pure: the caller passes each display frame's duration.
 */
export class FpsMeter {
  private frames = 0;
  private elapsed = 0;
  private measured: number | undefined;

  constructor(private readonly windowSeconds = 0.5) {
    if (!(windowSeconds > 0) || !Number.isFinite(windowSeconds)) {
      throw new RangeError(`windowSeconds must be a positive number, got ${windowSeconds}`);
    }
  }

  /**
   * Records one display frame that took `dtSeconds`, and whether it drew. Non-positive or
   * non-finite durations are ignored.
   */
  record(dtSeconds: number, rendered = true): void {
    if (!(dtSeconds > 0) || !Number.isFinite(dtSeconds)) return;
    if (rendered) this.frames++;
    this.elapsed += dtSeconds;
    // The tolerance absorbs float rounding (30 × 1/60 sums to just under 0.5).
    if (this.elapsed >= this.windowSeconds - 1e-9) {
      this.measured = this.frames / this.elapsed;
      this.frames = 0;
      this.elapsed = 0;
    }
  }

  /** Drawn frames per second over the last full window (0 if idle); undefined until one has passed. */
  get fps(): number | undefined {
    return this.measured;
  }
}
