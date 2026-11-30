import { afterEach, describe, expect, it } from 'vitest';
import { totalKineticEnergy } from './energy';
import { EquilibriumDetector } from './equilibrium';
import {
  GROUND_HALF_SIZE,
  OUT_OF_WORLD_HEIGHT,
  SURFACES,
  addGround,
  combinedFriction,
  groundFrictionFor,
  isInWorld,
  isSurfaceId,
} from './ground';
import { quatFromAxisAngle, vec3, type Vec3 } from './math';
import { SimController } from './sim-controller';
import { createStick } from './stick-body';
import { DEFAULT_STICK } from './stick-definition';
import { stepFor } from './testing/helpers';
import { PhysicsWorld } from './world';

describe('ground friction', () => {
  it('combines two body coefficients the way Jolt does, √(μ₁μ₂)', () => {
    expect(combinedFriction(0.4, 0.4)).toBeCloseTo(0.4, 12);
    expect(combinedFriction(0.9, 0.1)).toBeCloseTo(0.3, 12);
    expect(combinedFriction(0, 0.5)).toBe(0);
  });

  it.each(Object.values(SURFACES))(
    'solves the ground coefficient so a stick sees the $label pair value',
    (surface) => {
      for (const stick of [0.3, 0.4, 0.5]) {
        const ground = groundFrictionFor(surface.stickPairFriction, stick);
        expect(combinedFriction(ground, stick)).toBeCloseTo(surface.stickPairFriction, 12);
      }
    },
  );

  it('uses the stick-physics-domain pair values', () => {
    expect(SURFACES.table.stickPairFriction).toBe(0.35);
    expect(SURFACES['wood-floor'].stickPairFriction).toBe(0.4);
    expect(SURFACES.carpet.stickPairFriction).toBe(0.6);
  });

  it('rejects coefficients it cannot solve for', () => {
    expect(() => groundFrictionFor(0.4, 0)).toThrow(RangeError);
    expect(() => groundFrictionFor(-0.1, 0.4)).toThrow(RangeError);
  });

  it('recognises surface ids', () => {
    expect(isSurfaceId('carpet')).toBe(true);
    expect(isSurfaceId('toString')).toBe(false);
    expect(isSurfaceId('ice')).toBe(false);
  });
});

// #83: sticks thrown off the ground used to fall forever and keep the scene from settling.
describe('the ground and leaving the world', () => {
  const worlds: PhysicsWorld[] = [];
  afterEach(() => {
    for (const world of worlds.splice(0)) world.dispose();
  });

  function worldWithGround() {
    const world = new PhysicsWorld();
    worlds.push(world);
    const ground = addGround(world);
    ground.friction = groundFrictionFor(
      SURFACES.table.stickPairFriction,
      DEFAULT_STICK.staticFriction,
    );
    return { world, ground };
  }

  const dropStick = (world: PhysicsWorld, position: Vec3) =>
    createStick(world, DEFAULT_STICK, {
      position,
      rotation: quatFromAxisAngle(vec3(0, 0, 1), 0.1),
    });

  it('is a 10 × 10 m slab with its top at y = 0', () => {
    const { world, ground } = worldWithGround();
    expect(GROUND_HALF_SIZE).toBe(500);
    expect(ground.jolt.IsStatic()).toBe(true);
    expect(ground.position()).toEqual(vec3(0, -1, 0));
    expect(world.bodyCount).toBe(1);
  });

  it("holds up a stick past the old 2 m slab's edge", { timeout: 60_000 }, () => {
    const { world } = worldWithGround();
    const stick = dropStick(world, vec3(300, 3, -300));
    stepFor(world, 2);
    for (const segment of stick.segments) {
      expect(segment.position().y).toBeGreaterThan(0);
      expect(segment.position().y).toBeLessThan(0.5);
      expect(isInWorld(segment)).toBe(true);
    }
  });

  it('counts a body as gone once it falls below OUT_OF_WORLD_HEIGHT', () => {
    const { world } = worldWithGround();
    const above = dropStick(world, vec3(0, OUT_OF_WORLD_HEIGHT + 1, 0));
    const below = dropStick(world, vec3(0, OUT_OF_WORLD_HEIGHT - 1, 0));
    expect(above.segments.every(isInWorld)).toBe(true);
    expect(below.segments.some(isInWorld)).toBe(false);
  });

  it(
    'lets a scene settle when a stick falls off the edge: it is left out of equilibrium and energy',
    { timeout: 60_000 },
    () => {
      const { world } = worldWithGround();
      const resting = dropStick(world, vec3(0, 3, 0));
      // Dropped just past the edge, it misses the ground and keeps falling.
      const lost = dropStick(world, vec3(GROUND_HALF_SIZE + 20, 3, 0));
      const detector = new EquilibriumDetector(() => world.allBodies());
      const controller = new SimController(world, {
        paused: true,
        trackStability: true,
        countContacts: false,
      });
      try {
        let settledAt: number | undefined;
        for (let i = 0; i < Math.round(3 / world.frameDt); i++) {
          controller.stepOnce();
          if (detector.update(world.time).settled) settledAt ??= world.time;
        }
        // Gone: a metre and more below the ground, still speeding up (≈ g·3 s ≈ 29 m/s).
        for (const segment of lost.segments) {
          expect(segment.position().y).toBeLessThan(OUT_OF_WORLD_HEIGHT);
          expect(isInWorld(segment)).toBe(false);
          expect(-segment.linearVelocity().y).toBeGreaterThan(2000);
        }
        // The stick on the ground came to rest, and that is what both readouts see.
        expect(settledAt).toBeDefined();
        expect(settledAt!).toBeLessThan(2);
        expect(detector.state.fastest).toBeDefined();
        expect(resting.segments).toContain(detector.state.fastest);
        expect(controller.stability()!.settled).toBe(true);
        const restingKe = totalKineticEnergy(resting.segments);
        expect(controller.stats().kineticEnergy).toBeCloseTo(restingKe, 9);
        expect(totalKineticEnergy(lost.segments)).toBeGreaterThan(1e6 * (restingKe + 1e-9));
      } finally {
        controller.dispose();
      }
    },
  );
});
