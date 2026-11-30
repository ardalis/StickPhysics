// Reusable fixtures for segmented-stick validation tests (see the `physics-testing` skill).
// Headless: Jolt only, sim units (cm, kg, s).
import { quatFromAxisAngle, rotateVec3, vec3, type Vec3 } from '../math';
import type { SegmentPose } from '../stick-body';
import type { PhysicsWorld, SimBody } from '../world';

/** Radius of the rounded top of {@link addRoundedSupport}, cm (3 mm, like the spike's rollers). */
export const SUPPORT_RADIUS = 0.3;
const SUPPORT_HALF_SIZE = 0.35;

/**
 * A static support whose rounded top edge runs along z at (`x`, `topY`): a square box turned 45°
 * about z with a large convex radius, so the stick rests on a roller-like edge of radius
 * {@link SUPPORT_RADIUS}.
 */
export function addRoundedSupport(
  world: PhysicsWorld,
  x: number,
  topY: number,
  friction: number,
): SimBody {
  const a = SUPPORT_HALF_SIZE;
  const r = SUPPORT_RADIUS;
  // The rounded corner's centre sits (a − r)·√2 from the box centre along the diagonal.
  const centreToTop = (a - r) * Math.SQRT2 + r;
  return world.addBox({
    halfExtents: vec3(a, a, 1),
    position: vec3(x, topY - centreToTop, 0),
    rotation: quatFromAxisAngle(vec3(0, 0, 1), Math.PI / 4),
    convexRadius: r,
    motion: 'static',
    friction,
  });
}

/**
 * Applies `force()` (sim units) at the centre of `body` before every substep (Jolt clears forces
 * after each `Step`). `force` receives the sim time at the start of the substep. Returns a
 * function that stops it and frees the Jolt temporary.
 */
export function applyForce(
  world: PhysicsWorld,
  body: SimBody,
  force: (time: number) => Vec3,
): () => void {
  const J = world.jolt;
  const tmp = new J.Vec3(0, 0, 0);
  let time = world.time;
  const stop = world.onBeforeSubstep((h) => {
    const f = force(time);
    tmp.Set(f.x, f.y, f.z);
    world.bodyInterface.AddForce(body.jolt.GetID(), tmp, J.EActivation_Activate);
    time += h;
  });
  return () => {
    stop();
    J.destroy(tmp);
  };
}

/**
 * Height of a segmented stick's centreline at world `x`, cm, read off the segment that spans `x`
 * (straight-line interpolation along that segment's axis). NaN if no segment spans `x`.
 */
export function centrelineHeightAt(
  poses: readonly SegmentPose[],
  segmentLength: number,
  x: number,
): number {
  let best = Number.POSITIVE_INFINITY;
  let y = Number.NaN;
  for (const { position: p, rotation: q } of poses) {
    const dir = rotateVec3(q, vec3(1, 0, 0));
    if (Math.abs(dir.x) < 1e-9) continue;
    const s = (x - p.x) / dir.x; // distance along the segment axis
    if (Math.abs(s) <= segmentLength / 2 + 1e-9 && Math.abs(s) < best) {
      best = Math.abs(s);
      y = p.y + s * dir.y;
    }
  }
  return y;
}

/** Largest distance between matching segment centres of two pose lists, cm. */
export function maxDisplacement(a: readonly SegmentPose[], b: readonly SegmentPose[]): number {
  let max = 0;
  a.forEach((pose, i) => {
    const p = pose.position;
    const q = b[i]!.position;
    max = Math.max(max, Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z));
  });
  return max;
}

export const length3 = (v: Vec3): number => Math.hypot(v.x, v.y, v.z);
