/**
 * Ground surfaces and how their friction maps onto Jolt.
 *
 * Friction is a property of a *pair* of surfaces (wood on carpet), but Jolt stores one
 * coefficient per body and combines a pair as √(μ₁μ₂) (ADR 001 §4). So a surface preset records
 * the pair's static coefficient against a stick (from the `stick-physics-domain` table), and the
 * ground body's own coefficient is solved from the stick's: μ_ground = μ_pair² / μ_stick.
 */
import type { PhysicsWorld, SimBody } from './world';

export interface SurfacePreset {
  readonly id: SurfaceId;
  readonly label: string;
  /** Static friction coefficient of a wooden stick on this surface. */
  readonly stickPairFriction: number;
}

export type SurfaceId = 'table' | 'wood-floor' | 'carpet';

export const SURFACES: Readonly<Record<SurfaceId, SurfacePreset>> = Object.freeze({
  table: { id: 'table', label: 'Table (laminate)', stickPairFriction: 0.35 },
  'wood-floor': { id: 'wood-floor', label: 'Wood floor', stickPairFriction: 0.4 },
  carpet: { id: 'carpet', label: 'Carpet', stickPairFriction: 0.6 },
});

export const DEFAULT_SURFACE: SurfaceId = 'table';

/**
 * Half the ground's side, cm: the ground is a 10 × 10 m slab, 2 cm thick, its top face at y = 0,
 * centred on the origin (#83). The renderer draws it at this size, so what is drawn is what the
 * sticks stand on.
 *
 * It was 2 × 2 m, and an explosion can throw a stick farther than that: at low stick friction
 * (0.02–0.1× the holding threshold, μ ≈ 0.003–0.015) a woven bomb's sticks were measured up to
 * 2.3 m out, and a 1.5 g stick holding 20 mJ can reach ~5 m/s and slide ~3.6 m at the table's
 * pair friction (0.35). A stick that left
 * the slab fell forever, so the scene never settled. 5 m from the centre to each edge covers both.
 *
 * Before #84's fix the woven bomb's settling was sensitive to bit-level differences in its
 * contacts with the ground, and the box's size alone changed them: 2, 6, 8 and 10 m boxes passed
 * the weave, explosion and loader tests, while 4 and 20 m boxes and a `PlaneShape` left the bomb
 * rocking so it never armed. With ADR 001's Baumgarte amendment it arms within 4.1 s on 2, 4, 10
 * and 20 m boxes under every layout perturbation measured (`woven-bomb-arming-grounds.test.ts`).
 */
export const GROUND_HALF_SIZE = 500;
/** Half the ground slab's thickness, cm. */
const GROUND_HALF_THICKNESS = 1;

/**
 * Bodies below this height, cm, have fallen off the ground and **left the world** (#83): the
 * equilibrium detector and the kinetic energy readouts leave them out, so a scene can still
 * settle without them. A metre below the surface: nothing resting on the ground, or on a pile of
 * sticks, comes near it.
 */
export const OUT_OF_WORLD_HEIGHT = -100;

/** Whether `body` is still in the world (not fallen below {@link OUT_OF_WORLD_HEIGHT}). */
export function isInWorld(body: SimBody): boolean {
  return body.position().y >= OUT_OF_WORLD_HEIGHT;
}

/**
 * Adds the ground to `world`: a static slab with its top face at y = 0, {@link GROUND_HALF_SIZE}
 * (or `options.halfSize`, cm, for tests) from the origin to each edge. Set its friction with
 * {@link groundFrictionFor} for the surface and stick.
 */
export function addGround(
  world: PhysicsWorld,
  options: { friction?: number; halfSize?: number } = {},
): SimBody {
  const { halfSize = GROUND_HALF_SIZE, ...rest } = options;
  return world.addBox({
    halfExtents: { x: halfSize, y: GROUND_HALF_THICKNESS, z: halfSize },
    position: { x: 0, y: -GROUND_HALF_THICKNESS, z: 0 },
    motion: 'static',
    ...rest,
  });
}

/** The coefficient Jolt uses for a contact between bodies with coefficients `a` and `b`. */
export function combinedFriction(a: number, b: number): number {
  return Math.sqrt(a * b);
}

/**
 * The ground body's coefficient that makes a body with coefficient `stickFriction` see
 * `pairFriction` against it.
 */
export function groundFrictionFor(pairFriction: number, stickFriction: number): number {
  if (!(stickFriction > 0)) {
    throw new RangeError(`stickFriction must be positive, got ${stickFriction}`);
  }
  if (!(pairFriction >= 0)) {
    throw new RangeError(`pairFriction must be ≥ 0, got ${pairFriction}`);
  }
  return (pairFriction * pairFriction) / stickFriction;
}

export function isSurfaceId(value: string): value is SurfaceId {
  return Object.hasOwn(SURFACES, value);
}
