/**
 * Draws a stick between physics frames (#30). The simulation steps fixed 1/240 s frames; at 0.05×
 * a 60 Hz display sees a new one only every 5 display frames, so drawing the latest frame looks
 * steppy. Instead the renderer keeps the poses of the previous and the latest frame and draws
 * between them by the loop's α (`FixedStepLoop.alpha`): positions lerp, rotations nlerp.
 *
 * Display time is `latest − 1 + α` frames: one physics frame (≈ 4 ms of sim time) behind the
 * latest, the usual price of interpolation. When several frames arrive in one display frame
 * (normal at 1×), the same display time is used, approximated linearly between the two buffered
 * poses, so the lag stays constant whatever the frame-rate pattern.
 *
 * Snaps (draws the latest poses exactly, never gliding from old ones) when there is no α (paused:
 * a Step shows exactly its frame), on the first update, after {@link SegmentPoseInterpolator.snap}
 * (Reset and snapshot restores), when the frame number goes backwards, and when more frames
 * arrive at once than the loop runs per display frame (not continuous motion).
 *
 * Headless and allocation-free per update (#31, #36): three preallocated buffers in the
 * {@link SEGMENT_POSE_STRIDE} layout, swapped rather than copied when a frame arrives.
 */
import { DEFAULT_MAX_STEPS_PER_TICK } from '../sim/loop';
import { SEGMENT_POSE_STRIDE } from '../sim/pose-buffer';

/** Anything that writes its segments' packed poses (a `SegmentedStick` fits). */
export interface SegmentPoseReader {
  readSegmentPoses(out: Float64Array): number;
}

/**
 * Most frames between two draws that still interpolate; more is a jump, which snaps. Tied to the
 * loop's default per-tick cap, which `main.ts` uses: a loop configured with a larger cap would
 * snap (draw the latest frame, as before #30) on its longest ticks, never glide across a jump.
 */
export const MAX_INTERPOLATED_FRAMES = DEFAULT_MAX_STEPS_PER_TICK;

export class SegmentPoseInterpolator {
  /** The poses to draw, written by {@link update}. */
  readonly output: Float64Array;
  /** Poses at frame {@link fromFrame}, and at the latest frame {@link toFrame}. */
  private from: Float64Array;
  private to: Float64Array;
  private fromFrame = 0;
  private toFrame = 0;
  private count = 0;
  private snapPending = true;

  constructor(segmentCount: number) {
    const length = segmentCount * SEGMENT_POSE_STRIDE;
    this.output = new Float64Array(length);
    this.from = new Float64Array(length);
    this.to = new Float64Array(length);
  }

  /** Makes the next {@link update} draw the latest poses exactly (after a reset or restore). */
  snap(): void {
    this.snapPending = true;
  }

  /**
   * Brings {@link output} up to date for a draw: reads `source` when `frame` is new (or when
   * snapping), then blends by `alpha` ∈ [0, 1), or snaps if `alpha` is undefined. Returns the
   * segment count written.
   */
  update(source: SegmentPoseReader, frame: number, alpha: number | undefined): number {
    const gap = frame - this.toFrame;
    if (
      this.snapPending ||
      alpha === undefined ||
      // Backwards, too far, or not a number (no simulation): not continuous motion.
      !(gap >= 0 && gap <= MAX_INTERPOLATED_FRAMES)
    ) {
      // Paused edits and restores can change poses without a new frame number: always reread.
      this.count = source.readSegmentPoses(this.to);
      this.from.set(this.to);
      this.fromFrame = this.toFrame = frame;
      this.snapPending = false;
    } else if (gap > 0) {
      const previous = this.from;
      this.from = this.to;
      this.to = previous;
      this.fromFrame = this.toFrame;
      this.toFrame = frame;
      this.count = source.readSegmentPoses(this.to);
    }
    const span = this.toFrame - this.fromFrame;
    const weight =
      alpha === undefined || span === 0 ? 1 : Math.min(Math.max((span - 1 + alpha) / span, 0), 1);
    blendPoses(this.from, this.to, weight, this.count, this.output);
    return this.count;
  }
}

/**
 * Writes `count` packed poses `t` of the way from `a` to `b` into `out`: positions lerp, rotations
 * nlerp along the shorter arc (the per-frame rotations here are tiny, where nlerp and slerp agree).
 * `out` may be `a` or `b`.
 */
export function blendPoses(
  a: Float64Array,
  b: Float64Array,
  t: number,
  count: number,
  out: Float64Array,
): void {
  const s = 1 - t;
  for (let i = 0, o = 0; i < count; i++, o += SEGMENT_POSE_STRIDE) {
    out[o] = s * a[o]! + t * b[o]!;
    out[o + 1] = s * a[o + 1]! + t * b[o + 1]!;
    out[o + 2] = s * a[o + 2]! + t * b[o + 2]!;
    const ax = a[o + 3]!;
    const ay = a[o + 4]!;
    const az = a[o + 5]!;
    const aw = a[o + 6]!;
    let bx = b[o + 3]!;
    let by = b[o + 4]!;
    let bz = b[o + 5]!;
    let bw = b[o + 6]!;
    if (ax * bx + ay * by + az * bz + aw * bw < 0) {
      bx = -bx;
      by = -by;
      bz = -bz;
      bw = -bw;
    }
    const x = s * ax + t * bx;
    const y = s * ay + t * by;
    const z = s * az + t * bz;
    const w = s * aw + t * bw;
    // Unit inputs on the same hemisphere: the blend is at least 1/√2 long, never 0.
    const inverse = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
    out[o + 3] = x * inverse;
    out[o + 4] = y * inverse;
    out[o + 5] = z * inverse;
    out[o + 6] = w * inverse;
  }
}
