/**
 * The poke tool (#15, story #4): an impulse at a point on a stick, to push it out of a joint.
 *
 * The impulse goes to the segment nearest the point and is applied at the point, so it also
 * turns the segment (Δω = I⁻¹·(r × p)). Jolt's `AddImpulse` changes the velocity at once, so a
 * poke while paused shows on the next Step. The joints then share the push with the rest of the
 * stick during the next step, and absorb part of it.
 *
 * Headless; sim units (cm, kg·cm/s). The UI converts from mN·s with `impulseToSim`.
 */
import { withTemps } from './jolt-memory';
import { lengthVec3, subVec3, type Vec3 } from './math';
import { kineticEnergy } from './energy';
import type { SegmentedStick } from './stick-body';
import type { SimBody } from './world';

/** What {@link pokeStick} did. */
export interface PokeResult {
  /** The segment that took the impulse. */
  readonly segment: SimBody;
  /** Its index along the stick (0 at the −x end). */
  readonly segmentIndex: number;
  /**
   * Kinetic energy the impulse gave that segment, sim energy units: an upper bound on the work
   * the poke does on the stick (the joints share and partly absorb it within the step).
   */
  readonly work: number;
}

/**
 * Applies `impulse` (sim units, kg·cm/s, world frame) at `point` (cm) to the segment of `stick`
 * whose centre is nearest the point. Throws a `RangeError` for non-finite input, and an error for
 * a held stick (it is kinematic, so an impulse would do nothing).
 */
export function pokeStick(stick: SegmentedStick, point: Vec3, impulse: Vec3): PokeResult {
  if (![point.x, point.y, point.z, impulse.x, impulse.y, impulse.z].every(Number.isFinite)) {
    throw new RangeError('pokeStick: point and impulse must be finite');
  }
  if (stick.held) throw new Error('pokeStick: the stick is held in place');
  let segmentIndex = 0;
  let nearest = Number.POSITIVE_INFINITY;
  stick.segments.forEach((segment, i) => {
    const d = lengthVec3(subVec3(segment.position(), point));
    if (d < nearest) {
      nearest = d;
      segmentIndex = i;
    }
  });
  const segment = stick.segments[segmentIndex]!;
  const world = stick.world;
  const before = kineticEnergy(segment);
  withTemps(world.jolt, (t) => {
    world.bodyInterface.AddImpulse(segment.jolt.GetID(), t.vec3(impulse), t.rvec3(point));
  });
  return { segment, segmentIndex, work: kineticEnergy(segment) - before };
}
