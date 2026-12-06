/**
 * Tension colour map for stick meshes (#13): each ring of a stick mesh is coloured by the bending
 * stress where it sits, as a fraction of birch's modulus of rupture, from the birch colour (no
 * stress) through orange (half) to red (where a real stick would snap).
 *
 * Without Three.js (Vitest tests it): colours are plain linear RGB triples, and the per-frame path
 * writes straight into the mesh's colour array with no allocations.
 */
import type { Quat } from '../sim/math';
import { SEGMENT_POSE_STRIDE } from '../sim/pose-buffer';
import { bendAngle } from '../sim/tension';
import type { PoseLike } from './stick-curve';

/** A linear-RGB colour, each channel 0–1. */
export type Rgb = readonly [number, number, number];

/** Colour stops at stress ratio 0, 0.5 and 1 (and above). */
export interface TensionStops {
  readonly relaxed: Rgb;
  readonly half: Rgb;
  readonly full: Rgb;
}

/** Writes the colour for stress `ratio` into `out` at `offset` (3 floats). */
export function tensionColor(
  ratio: number,
  stops: TensionStops,
  out: Float32Array,
  offset: number,
): void {
  const r = Number.isFinite(ratio) ? Math.min(Math.max(ratio, 0), 1) : 0;
  const low = r < 0.5;
  const a = low ? stops.relaxed : stops.half;
  const b = low ? stops.half : stops.full;
  const t = low ? r / 0.5 : (r - 0.5) / 0.5;
  out[offset] = a[0] + (b[0] - a[0]) * t;
  out[offset + 1] = a[1] + (b[1] - a[1]) * t;
  out[offset + 2] = a[2] + (b[2] - a[2]) * t;
}

/**
 * Stress ratio at arc position `s` (cm from the stick's centre), interpolated linearly between
 * the joints (joint j sits at −L/2 + (j + 1)·ℓ) and falling to 0 at both tips, where the bending
 * moment of a free end is 0.
 */
export function stressRatioAt(
  s: number,
  segmentLength: number,
  jointRatios: ArrayLike<number>,
): number {
  const joints = jointRatios.length;
  const half = ((joints + 1) * segmentLength) / 2;
  // Knot k = 0 is the −x tip, k = joints + 1 the +x tip; joints are knots 1..joints.
  const t = Math.min(Math.max((s + half) / segmentLength, 0), joints + 1);
  const k = Math.min(Math.floor(t), joints);
  const u = t - k;
  const at = (knot: number) => (knot <= 0 || knot > joints ? 0 : jointRatios[knot - 1]!);
  return at(k) * (1 - u) + at(k + 1) * u;
}

/** Stress-ratio change below which a stick's colours are left as they are (invisible). */
export const COLOR_EPSILON = 1e-3;

/** Colours a stick mesh by tension, reusing its buffers every frame. One per stick view. */
export class TensionColorizer {
  private ratios = new Float64Array(0);
  private written = false;
  /** True once a colorize has computed the ratios (stays true when the colours are stale). */
  private painted = false;
  private readonly ringColors: Float32Array;
  /** Reused rotations for {@link colorizeBuffer}'s bend angles. */
  private readonly qa: MutableQuat = { x: 0, y: 0, z: 0, w: 1 };
  private readonly qb: MutableQuat = { x: 0, y: 0, z: 0, w: 1 };

  constructor(
    private readonly ringS: ArrayLike<number>,
    private readonly vertexRing: ArrayLike<number>,
    private readonly segmentLength: number,
    /** Stress ratio per radian of bend (`stressRatioPerRadian`). */
    private readonly perRadian: number,
    private stops: TensionStops,
  ) {
    this.ringColors = new Float32Array(ringS.length * 3);
  }

  /** Changes the no-stress colour; the next {@link colorize} repaints. */
  setRelaxedColor(relaxed: Rgb): void {
    this.stops = { ...this.stops, relaxed };
    this.written = false;
  }

  /**
   * Writes the colours for the stress ratios already held (from the last {@link colorize} or
   * {@link colorizeBuffer}) with the current stops into `colors`, without reading poses: a
   * clean capture repaints a highlighted stick in its base colour and back (#171). Writes
   * nothing before the first colorize.
   */
  repaint(colors: Float32Array): void {
    if (this.painted) this.paint(colors);
  }

  /** The joint stress ratios from the last {@link colorize} or {@link colorizeBuffer}. */
  get jointRatios(): ArrayLike<number> {
    return this.ratios;
  }

  /**
   * Writes per-vertex colours (3 floats each) for the stick in `poses` into `colors`. Returns
   * false (and writes nothing) when no joint's stress ratio moved by more than
   * {@link COLOR_EPSILON} since the last call, so the caller can skip the GPU upload.
   */
  colorize(poses: readonly PoseLike[], colors: Float32Array): boolean {
    const joints = Math.max(0, poses.length - 1);
    let changed = this.prepare(joints);
    for (let j = 0; j < joints; j++) {
      const bend = bendAngle(poses[j]!.rotation, poses[j + 1]!.rotation);
      const ratio = Math.abs(bend) * this.perRadian;
      if (Math.abs(ratio - this.ratios[j]!) > COLOR_EPSILON) changed = true;
      this.ratios[j] = ratio;
    }
    return changed && this.paint(colors);
  }

  /**
   * {@link colorize} for `count` poses packed as `SegmentedStick.readSegmentPoses` writes them
   * ({@link SEGMENT_POSE_STRIDE} numbers each), so the render loop needs no pose objects (#36).
   */
  colorizeBuffer(poses: ArrayLike<number>, count: number, colors: Float32Array): boolean {
    if (!Number.isInteger(count) || count < 0) {
      throw new RangeError(`TensionColorizer: invalid pose count ${count}.`);
    }
    if (poses.length < count * SEGMENT_POSE_STRIDE) {
      throw new RangeError(
        `TensionColorizer: ${count} poses need ${count * SEGMENT_POSE_STRIDE} numbers, got ${poses.length}.`,
      );
    }
    const joints = Math.max(0, count - 1);
    let changed = this.prepare(joints);
    const stride = SEGMENT_POSE_STRIDE; // read once: the hot loop touches no imports
    for (let j = 0; j < joints; j++) {
      readRotation(poses, j * stride + 3, this.qa);
      readRotation(poses, (j + 1) * stride + 3, this.qb);
      const bend = bendAngle(this.qa, this.qb);
      const ratio = Math.abs(bend) * this.perRadian;
      if (Math.abs(ratio - this.ratios[j]!) > COLOR_EPSILON) changed = true;
      this.ratios[j] = ratio;
    }
    return changed && this.paint(colors);
  }

  /** Sizes the ratio buffer for `joints`; true if the colours must be written regardless. */
  private prepare(joints: number): boolean {
    if (this.ratios.length === joints) return !this.written;
    this.ratios = new Float64Array(joints);
    return true;
  }

  /** Writes the colours for the current ratios into `colors`; returns true. */
  private paint(colors: Float32Array): boolean {
    this.written = true;
    this.painted = true;
    for (let r = 0; r < this.ringS.length; r++) {
      tensionColor(
        stressRatioAt(this.ringS[r]!, this.segmentLength, this.ratios),
        this.stops,
        this.ringColors,
        3 * r,
      );
    }
    for (let v = 0; v < this.vertexRing.length; v++) {
      const r = 3 * this.vertexRing[v]!;
      colors[3 * v] = this.ringColors[r]!;
      colors[3 * v + 1] = this.ringColors[r + 1]!;
      colors[3 * v + 2] = this.ringColors[r + 2]!;
    }
    return true;
  }
}

type MutableQuat = { -readonly [K in keyof Quat]: Quat[K] };

/** Copies the rotation at offset `o` of a packed pose buffer into `out`. */
function readRotation(poses: ArrayLike<number>, o: number, out: MutableQuat): void {
  out.x = poses[o]!;
  out.y = poses[o + 1]!;
  out.z = poses[o + 2]!;
  out.w = poses[o + 3]!;
}
