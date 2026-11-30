/**
 * Tension colour map for stick meshes (#13): each ring of a stick mesh is coloured by the bending
 * stress where it sits, as a fraction of birch's modulus of rupture, from the birch colour (no
 * stress) through orange (half) to red (where a real stick would snap).
 *
 * Without Three.js (Vitest tests it): colours are plain linear RGB triples, and the per-frame path
 * writes straight into the mesh's colour array with no allocations.
 */
import type { PoseLike } from './stick-curve';
import { bendAngle } from '../sim/tension';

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
  private readonly ringColors: Float32Array;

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

  /** The joint stress ratios from the last {@link colorize}. */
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
    let changed = !this.written;
    if (this.ratios.length !== joints) {
      this.ratios = new Float64Array(joints);
      changed = true;
    }
    for (let j = 0; j < joints; j++) {
      const bend = bendAngle(poses[j]!.rotation, poses[j + 1]!.rotation);
      const ratio = Math.abs(bend) * this.perRadian;
      if (Math.abs(ratio - this.ratios[j]!) > COLOR_EPSILON) changed = true;
      this.ratios[j] = ratio;
    }
    if (!changed) return false;
    this.written = true;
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
