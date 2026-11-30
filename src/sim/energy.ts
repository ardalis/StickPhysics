/**
 * Kinetic energy of simulated bodies, for the debug overlay (#11) and energy checks in tests.
 *
 * Values are in sim energy units (kg·cm²/s², see `units.ts`); convert with `energyFromSim`.
 * Static and kinematic bodies count as 0: they have no finite mass to carry energy.
 */
import { readQuat, readVec3 } from './jolt-memory';
import type { Quat, Vec3 } from './math';
import type { SimBody } from './world';

/** ½·m·v² + ½·ωᵀ·I·ω for one dynamic body; 0 for static and kinematic bodies. */
export function kineticEnergy(body: SimBody): number {
  const jolt = body.jolt;
  if (!jolt.IsDynamic()) return 0;
  const motion = jolt.GetMotionProperties();
  const inverseMass = motion.GetInverseMass();
  const v = body.linearVelocity();
  const translational = inverseMass > 0 ? (0.5 * dot(v, v)) / inverseMass : 0;

  // Rotate ω into the principal-axis frame (body rotation, then the inertia rotation within the
  // body), where the inertia tensor is diagonal: ½·Σ ωᵢ² / (I⁻¹)ᵢ. A zero inverse inertia is a
  // locked axis and stores no energy.
  const principal = multiplyQuat(body.rotation(), readQuat(motion.GetInertiaRotation()));
  const w = rotateByInverse(principal, body.angularVelocity());
  const inv = readVec3(motion.GetInverseInertiaDiagonal());
  let rotational = 0;
  if (inv.x > 0) rotational += (w.x * w.x) / inv.x;
  if (inv.y > 0) rotational += (w.y * w.y) / inv.y;
  if (inv.z > 0) rotational += (w.z * w.z) / inv.z;
  return translational + 0.5 * rotational;
}

/** Sum of {@link kineticEnergy} over `bodies`. */
export function totalKineticEnergy(bodies: Iterable<SimBody>): number {
  let total = 0;
  for (const body of bodies) total += kineticEnergy(body);
  return total;
}

/**
 * Supplies the elastic energy stored in bent sticks, in sim energy units. The stick model (#9)
 * knows how it stores energy (e.g. ½·k·θ² per spring hinge), so it provides this; the debug
 * overlay shows it when one is set (`SimController.elasticEnergySource`).
 */
export type ElasticEnergySource = () => number;

const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;

function multiplyQuat(a: Quat, b: Quat): Quat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

/** q⁻¹·v·q for a unit quaternion q: v expressed in q's frame. */
function rotateByInverse(q: Quat, v: Vec3): Vec3 {
  // Rotating by the conjugate (-x, -y, -z, w): v' = v + 2·u × (u × v + w·v) with u = -q.xyz.
  const ux = -q.x;
  const uy = -q.y;
  const uz = -q.z;
  const tx = uy * v.z - uz * v.y + q.w * v.x;
  const ty = uz * v.x - ux * v.z + q.w * v.y;
  const tz = ux * v.y - uy * v.x + q.w * v.z;
  return {
    x: v.x + 2 * (uy * tz - uz * ty),
    y: v.y + 2 * (uz * tx - ux * tz),
    z: v.z + 2 * (ux * ty - uy * tx),
  };
}
