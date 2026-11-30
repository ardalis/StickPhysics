/**
 * Bend, twist and bending stress from segment rotations (#13). Pure maths with no Jolt, so the
 * renderer can colour sticks by tension from the poses it already reads.
 */
import type { Quat } from './math';
import type { StickSimParameters } from './stick-mapping';
import { angularStiffnessFromSim } from './units';

/** Birch's modulus of rupture (bending strength), Pa (`stick-physics-domain`: 80–120 MPa). */
export const MODULUS_OF_RUPTURE_PA = 100e6;

/**
 * Splits the relative rotation of consecutive segments into swing · twist, with the twist about
 * the segment x (long) axis, as Jolt's six-DOF constraint does. q and −q fold to the same angles.
 */
export function swingTwist(a: Quat, b: Quat): { bend: number; twist: number } {
  return { bend: bendAngle(a, b), twist: twistAngle(a, b) };
}

/** The swing (bend) part of {@link swingTwist}, rad, without allocating. */
export function bendAngle(a: Quat, b: Quat): number {
  // rel = conj(a)·b, expanded.
  const rx = a.w * b.x - a.x * b.w - a.y * b.z + a.z * b.y;
  const ry = a.w * b.y + a.x * b.z - a.y * b.w - a.z * b.x;
  const rz = a.w * b.z - a.x * b.y + a.y * b.x - a.z * b.w;
  const rw = a.w * b.w + a.x * b.x + a.y * b.y + a.z * b.z;
  const sign = rw < 0 ? -1 : 1;
  const tx = sign * rx;
  const tw = sign * rw;
  // Not Math.hypot: V8 allocates for its variadic call, and this runs every frame (#36).
  const n = Math.sqrt(tx * tx + tw * tw);
  if (n < 1e-12) return Math.PI; // a half turn of swing; never in practice
  // swing = rel · twist⁻¹ with twist = (tx, 0, 0, tw)/n; only its z and w parts are needed.
  const qx = tx / n;
  const qw = tw / n;
  const sz = sign * (rz * qw + ry * qx);
  const sw = sign * (rw * qw + rx * qx);
  return 2 * Math.atan2(sz, sw);
}

/** The twist part of {@link swingTwist} (about the segment x axis), rad. */
export function twistAngle(a: Quat, b: Quat): number {
  const rx = a.w * b.x - a.x * b.w - a.y * b.z + a.z * b.y;
  const rw = a.w * b.w + a.x * b.x + a.y * b.y + a.z * b.z;
  const sign = rw < 0 ? -1 : 1;
  return 2 * Math.atan2(sign * rx, sign * rw);
}

/** Bend angle about the segment z axis between consecutive rotations (the swing part), rad. */
export function jointAnglesFromRotations(rotations: readonly Quat[]): number[] {
  const angles: number[] = [];
  for (let i = 0; i + 1 < rotations.length; i++) {
    angles.push(bendAngle(rotations[i]!, rotations[i + 1]!));
  }
  return angles;
}

/** Twist angle about the segment x axis between consecutive rotations, rad. */
export function twistAnglesFromRotations(rotations: readonly Quat[]): number[] {
  const angles: number[] = [];
  for (let i = 0; i + 1 < rotations.length; i++) {
    angles.push(twistAngle(rotations[i]!, rotations[i + 1]!));
  }
  return angles;
}

/**
 * Bending stress per radian of joint bend, as a fraction of {@link MODULUS_OF_RUPTURE_PA}:
 * σ = M·c/I with M = k·θ (k = EI/ℓ) and c = t/2. Multiply by |θ| for a joint's stress ratio.
 */
export function stressRatioPerRadian(
  params: Pick<StickSimParameters, 'jointStiffness' | 'si'>,
): number {
  const k = angularStiffnessFromSim(params.jointStiffness); // N·m/rad
  return (k * (params.si.thickness / 2)) / params.si.secondMomentOfArea / MODULUS_OF_RUPTURE_PA;
}
