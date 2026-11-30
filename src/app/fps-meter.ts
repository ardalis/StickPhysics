/**
 * Display frame rate for the debug overlay, averaged over a window of wall time so the number is
 * readable rather than flickering. Pure: the caller passes each frame's duration.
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

  /** Records one displayed frame that took `dtSeconds`. Non-positive or non-finite values are ignored. */
  record(dtSeconds: number): void {
    if (!(dtSeconds > 0) || !Number.isFinite(dtSeconds)) return;
    this.frames++;
    this.elapsed += dtSeconds;
    // The tolerance absorbs float rounding (30 × 1/60 sums to just under 0.5).
    if (this.elapsed >= this.windowSeconds - 1e-9) {
      this.measured = this.frames / this.elapsed;
      this.frames = 0;
      this.elapsed = 0;
    }
  }

  /** Frames per second over the last full window; undefined until one has passed. */
  get fps(): number | undefined {
    return this.measured;
  }
}
