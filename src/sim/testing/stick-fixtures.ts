// Reusable fixtures for segmented-stick validation tests (see the `physics-testing` skill).
// Headless: Jolt only, sim units (cm, kg, s).
import { withTemps } from '../jolt-memory';
import { quatFromAxisAngle, rotateVec3, vec3, type Quat, type Vec3 } from '../math';
import type { SegmentPose } from '../stick-body';
import {
  OBJECT_LAYER_MOVING,
  OBJECT_LAYER_STATIC,
  applyBodyDefaults,
  type PhysicsWorld,
  type SimBody,
} from '../world';

/** Radius of the rollers {@link addRoundedSupport} and {@link addPress} make, cm (3 mm, as in the spike). */
export const SUPPORT_RADIUS = 0.3;
/** Half the roller length along z, cm: wider than any preset stick (jumbo is 18 mm wide). */
const ROLLER_HALF_LENGTH = 1.5;
/** A roller's orientation: Jolt capsules run along local y; this turns them to run along z. */
const ROLLER_ROTATION: Quat = Object.freeze(quatFromAxisAngle(vec3(1, 0, 0), Math.PI / 2));

function addRoller(
  world: PhysicsWorld,
  centre: Vec3,
  friction: number,
  motion: 'static' | 'kinematic',
): SimBody {
  const J = world.jolt;
  return withTemps(J, (t) => {
    const shape = new J.CapsuleShape(ROLLER_HALF_LENGTH, SUPPORT_RADIUS);
    const settings = t.keep(
      new J.BodyCreationSettings(
        shape,
        t.rvec3(centre),
        t.quat(ROLLER_ROTATION),
        motion === 'static' ? J.EMotionType_Static : J.EMotionType_Kinematic,
        motion === 'static' ? OBJECT_LAYER_STATIC : OBJECT_LAYER_MOVING,
      ),
    );
    applyBodyDefaults(settings);
    settings.mFriction = friction;
    return world.addBodyFromSettings(settings);
  });
}

/**
 * A static round roller (a capsule of radius {@link SUPPORT_RADIUS} along z) whose top is at
 * (`x`, `topY`). A capsule, not a box with a big convex radius: Jolt collides a box by its sharp
 * corners once the contact penetrates (as resting contacts do, within the slop), so the 45° box
 * this replaced sat 1.24 mm above `topY` and acted as an edge, not a roller (#21).
 */
export function addRoundedSupport(
  world: PhysicsWorld,
  x: number,
  topY: number,
  friction: number,
): SimBody {
  return addRoller(world, vec3(x, topY - SUPPORT_RADIUS, 0), friction, 'static');
}

/**
 * A kinematic roller like {@link addRoundedSupport}, for pressing down on a stick, with its
 * bottom at (`x`, `bottomY`). Move it with {@link drivePress}.
 */
export function addPress(
  world: PhysicsWorld,
  x: number,
  bottomY: number,
  friction: number,
): SimBody {
  return addRoller(world, vec3(x, bottomY + SUPPORT_RADIUS, 0), friction, 'kinematic');
}

/**
 * Drives a press from {@link addPress} so that its bottom reaches `bottomY(time)` (cm) by the end
 * of each substep, `time` being the sim time at the end of that substep (Jolt's `MoveKinematic`
 * sets the velocity that gets it there). Returns a function that stops it and frees the Jolt
 * temporaries.
 */
export function drivePress(
  world: PhysicsWorld,
  press: SimBody,
  bottomY: (time: number) => number,
): () => void {
  const J = world.jolt;
  const x = press.position().x;
  const target = new J.RVec3(0, 0, 0);
  const q = ROLLER_ROTATION;
  const rotation = new J.Quat(q.x, q.y, q.z, q.w);
  let time = world.time;
  const stop = world.onBeforeSubstep((h) => {
    time += h;
    target.Set(x, bottomY(time) + SUPPORT_RADIUS, 0);
    world.bodyInterface.MoveKinematic(press.jolt.GetID(), target, rotation, h);
  });
  return () => {
    stop();
    J.destroy(target);
    J.destroy(rotation);
  };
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
