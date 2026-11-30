import { afterEach, describe, expect, it } from 'vitest';
import { kineticEnergy, totalKineticEnergy } from './energy';
import { withTemps } from './jolt-memory';
import { vec3, type Vec3 } from './math';
import { relativeError, stepFor } from './testing/helpers';
import { GRAVITY_SIM } from './units';
import { PhysicsWorld, type SimBody } from './world';

// Jolt stores velocities, inverse masses and inertias in float32 (~6e-8 relative); energies are
// products of a few of them, so 1e-5 leaves room for rounding but catches any wrong factor.
const FLOAT32_TOLERANCE = 1e-5;
// A velocity summed in float32 over 960 substeps (0.25 s) drifts ~1e-5 from g·t.
const ACCUMULATED_VELOCITY_TOLERANCE = 1e-4;

const worlds: PhysicsWorld[] = [];
function createWorld(gravity?: Vec3): PhysicsWorld {
  const world = new PhysicsWorld(gravity ? { gravity } : {});
  worlds.push(world);
  return world;
}

afterEach(() => {
  for (const world of worlds.splice(0)) world.dispose();
});

const HALF = vec3(3, 1, 0.5); // cm: an asymmetric box, so the three principal moments differ
const MASS = 0.02; // kg
/** Solid box about its own axes: I = m/12 · (a² + b²) with full side lengths a, b. */
const INERTIA = vec3(
  (MASS / 12) * ((2 * HALF.y) ** 2 + (2 * HALF.z) ** 2),
  (MASS / 12) * ((2 * HALF.x) ** 2 + (2 * HALF.z) ** 2),
  (MASS / 12) * ((2 * HALF.x) ** 2 + (2 * HALF.y) ** 2),
);

function spinningBox(world: PhysicsWorld, angularVelocity: Vec3, angleAboutZ = 0): SimBody {
  const body = world.addBox({
    halfExtents: HALF,
    position: vec3(0, 0, 0),
    rotation: { x: 0, y: 0, z: Math.sin(angleAboutZ / 2), w: Math.cos(angleAboutZ / 2) },
    motion: 'dynamic',
    mass: MASS,
  });
  withTemps(world.jolt, (t) =>
    world.bodyInterface.SetAngularVelocity(body.jolt.GetID(), t.vec3(angularVelocity)),
  );
  return body;
}

describe('kineticEnergy', () => {
  it('is ½·m·v² for a falling box, with v = g·t', () => {
    const world = createWorld();
    const box = world.addBox({
      halfExtents: HALF,
      position: vec3(0, 1000, 0),
      motion: 'dynamic',
      mass: MASS,
    });
    expect(kineticEnergy(box)).toBe(0);

    const seconds = stepFor(world, 0.25) * world.frameDt;
    const v = GRAVITY_SIM * seconds; // semi-implicit Euler is exact for velocity under constant g
    const vy = box.linearVelocity().y;
    expect(relativeError(-vy, v)).toBeLessThan(ACCUMULATED_VELOCITY_TOLERANCE);
    expect(relativeError(kineticEnergy(box), 0.5 * MASS * vy * vy)).toBeLessThan(FLOAT32_TOLERANCE);
  });

  it.each([
    ['x', vec3(7, 0, 0), INERTIA.x],
    ['y', vec3(0, 7, 0), INERTIA.y],
    ['z', vec3(0, 0, 7), INERTIA.z],
  ])('is ½·I·ω² for a box spinning about its %s axis', (_axis, omega, inertia) => {
    const world = createWorld(vec3(0, 0, 0));
    const box = spinningBox(world, omega);
    const w = Math.hypot(omega.x, omega.y, omega.z);
    expect(relativeError(kineticEnergy(box), 0.5 * inertia * w * w)).toBeLessThan(
      FLOAT32_TOLERANCE,
    );
  });

  it('accounts for the body rotation when ω is given in world space', () => {
    const world = createWorld(vec3(0, 0, 0));
    const angle = 0.6; // rad about z
    const w = 5;
    const box = spinningBox(world, vec3(w, 0, 0), angle);
    // World x in the body frame is (cos θ, −sin θ, 0), so I_eff = Ix·cos²θ + Iy·sin²θ.
    const effective = INERTIA.x * Math.cos(angle) ** 2 + INERTIA.y * Math.sin(angle) ** 2;
    expect(relativeError(kineticEnergy(box), 0.5 * effective * w * w)).toBeLessThan(
      FLOAT32_TOLERANCE,
    );
  });

  it('is 0 for static bodies and sums dynamic ones', () => {
    const world = createWorld(vec3(0, 0, 0));
    const ground = world.addBox({
      halfExtents: vec3(50, 1, 50),
      position: vec3(0, -50, 0),
      motion: 'static',
    });
    const a = spinningBox(world, vec3(3, 0, 0));
    const b = spinningBox(world, vec3(0, 0, 4));
    expect(kineticEnergy(ground)).toBe(0);
    expect(totalKineticEnergy(world.allBodies())).toBeCloseTo(
      kineticEnergy(a) + kineticEnergy(b),
      12,
    );
  });
});
