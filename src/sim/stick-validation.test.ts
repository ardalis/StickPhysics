// Validation of the segmented stick against beam theory and for rest stability (#9, ADR 001).
// Standard stick, recommended settings (N = 9, bend inertia × 10, 3840 Hz, 20 velocity steps).
// Other presets are validated in #21.
import { afterEach, describe, expect, it } from 'vitest';
import { GROUND_HALF_EXTENTS, SURFACES, groundFrictionFor } from './ground';
import { quatFromAxisAngle, vec3 } from './math';
import { createStick, type SegmentedStick } from './stick-body';
import { DEFAULT_STICK } from './stick-definition';
import { STICK_SIM_TUNING } from './stick-mapping';
import { stepFor } from './testing/helpers';
import {
  addRoundedSupport,
  applyForce,
  centrelineHeightAt,
  length3,
  maxDisplacement,
} from './testing/stick-fixtures';
import { GRAVITY_SIM, energyToSim, forceToSim, lengthFromSim, lengthToSim } from './units';
import { PhysicsWorld } from './world';

// Beam theory vs. the segmented model. The spike measured −2.0% (three-point bend) at these
// settings; the discrete-spring cantilever is within 1% of theory when the clamp is taken at the
// clamped segment's centre (see below). 10% (the low end of the issue's 10–15%) leaves margin
// without hiding a wrong stiffness: a k off by 2× would miss by 50%.
const BEAM_THEORY_TOLERANCE = 0.1;
// After settling under a constant load, the leftover kinetic energy relative to the load's work
// F·δ/2. The spike measured ≤ 1e-10; 1e-8 still means "at rest" by eight orders of magnitude.
const RESIDUAL_KE_RATIO = 1e-8;
// Load ramp-in time and settle time (s), as in the spike.
const LOAD_RAMP = 0.25;
const SETTLE_TIME = 1.5;
// Each test steps up to 7 simulated seconds at 3840 Hz (about 0.1 s wall per sim second on a
// fast machine); the timeout leaves room for slow CI runners.
const SLOW_TEST = { timeout: 60_000 };

const worlds: PhysicsWorld[] = [];
function createWorld(...args: ConstructorParameters<typeof PhysicsWorld>): PhysicsWorld {
  const world = new PhysicsWorld(...args);
  worlds.push(world);
  return world;
}
afterEach(() => {
  for (const world of worlds.splice(0)) world.dispose();
});

const ramped = (forceN: number) => (time: number) =>
  vec3(0, -forceToSim(forceN) * Math.min(1, time / LOAD_RAMP), 0);

/** Kinetic energy with the solver's (scaled) inertia: what Jolt is integrating. */
const solverKineticEnergy = (stick: SegmentedStick) => stick.kineticEnergy('solver');

describe('segmented stick: beam theory (standard stick)', () => {
  it('three-point bend deflection is within 10% of F·L³/(48·EI)', SLOW_TEST, () => {
    // Span 100 mm on two rounded supports, 10 N at mid-span on the middle segment (spike setup).
    const span = lengthToSim(0.1);
    const forceN = 10;
    const world = createWorld();
    addRoundedSupport(world, -span / 2, 0, DEFAULT_STICK.staticFriction);
    addRoundedSupport(world, span / 2, 0, DEFAULT_STICK.staticFriction);
    const stick = createStick(world, DEFAULT_STICK, {
      // Resting on the supports' tops (y = 0), with a 10 µm gap.
      position: vec3(0, lengthToSim(DEFAULT_STICK.thicknessMm / 1000 / 2) + 0.001, 0),
      sim: { dampingRatio: STICK_SIM_TUNING.settlingDampingRatio },
    });
    expect(stick.segments.length % 2).toBe(1); // a segment sits at mid-span
    const middle = stick.segments[(stick.segments.length - 1) / 2]!;
    applyForce(world, middle, ramped(forceN));

    stepFor(world, SETTLE_TIME);

    // Deflection relative to the support line: contacts sit 0.01–0.1 mm into the supports
    // (penetration slop), so measuring from y = 0 would add that sink to δ.
    const poses = stick.segmentPoses();
    const l = stick.params.segmentLength;
    const supportLine =
      (centrelineHeightAt(poses, l, -span / 2) + centrelineHeightAt(poses, l, span / 2)) / 2;
    const deflection = lengthFromSim(supportLine - centrelineHeightAt(poses, l, 0)); // m
    const expected = (forceN * lengthFromSim(span) ** 3) / (48 * stick.params.si.bendingStiffness);

    expect(deflection).toBeGreaterThan(0);
    expect(Math.abs(deflection - expected) / expected).toBeLessThan(BEAM_THEORY_TOLERANCE);
    // It has come to rest under the load.
    const loadWork = energyToSim((forceN * expected) / 2);
    expect(solverKineticEnergy(stick) / loadWork).toBeLessThan(RESIDUAL_KE_RATIO);
    // Mirror symmetry: the load is centred, so the two halves bend alike.
    const sag = (x: number) => supportLine - centrelineHeightAt(poses, l, x);
    expect(Math.abs(sag(-span / 4) - sag(span / 4))).toBeLessThan(0.01 * sag(0));
  });

  it('cantilever tip deflection is within 10% of F·L³/(3·EI)', SLOW_TEST, () => {
    // No gravity. Segment 0 is held kinematic (the clamp); a small tip load on the last segment's
    // centre keeps the bend linear (δ ≈ 2 mm on a 10 cm lever).
    const forceN = 0.5;
    const world = createWorld({ gravity: vec3(0, 0, 0) });
    const stick = createStick(world, DEFAULT_STICK, {
      position: vec3(0, 0, 0),
      sim: { dampingRatio: STICK_SIM_TUNING.settlingDampingRatio },
    });
    world.bodyInterface.SetMotionType(
      stick.segments[0]!.jolt.GetID(),
      world.jolt.EMotionType_Kinematic,
      world.jolt.EActivation_DontActivate,
    );
    const tip = stick.segments.at(-1)!;
    applyForce(world, tip, ramped(forceN));

    stepFor(world, SETTLE_TIME);

    // Each joint spring k = EI/ℓ stands for the ℓ of beam centred on it, so the clamped
    // beam starts at segment 0's centre and the lever to the load is (N − 1)·ℓ = L − ℓ.
    const lever = lengthFromSim(stick.params.length - stick.params.segmentLength); // m
    const deflection = -lengthFromSim(tip.position().y); // m
    const expected = (forceN * lever ** 3) / (3 * stick.params.si.bendingStiffness);

    expect(Math.abs(deflection - expected) / expected).toBeLessThan(BEAM_THEORY_TOLERANCE);
    const loadWork = energyToSim((forceN * expected) / 2);
    expect(solverKineticEnergy(stick) / loadWork).toBeLessThan(RESIDUAL_KE_RATIO);
  });
});

describe('segmented stick: rest stability (standard stick)', () => {
  it('a dropped stick settles on the ground without jitter or creep', SLOW_TEST, () => {
    const dropHeight = 10; // cm
    const world = createWorld();
    const ground = world.addBox({
      halfExtents: GROUND_HALF_EXTENTS,
      position: vec3(0, -GROUND_HALF_EXTENTS.y, 0),
      motion: 'static',
    });
    ground.friction = groundFrictionFor(
      SURFACES.table.stickPairFriction,
      DEFAULT_STICK.staticFriction,
    );
    // The play damping ratio (the definition's ζ = 0.05), as in the app; tilted so it does not
    // land flat.
    const stick = createStick(world, DEFAULT_STICK, {
      position: vec3(0, dropHeight, 0),
      rotation: quatFromAxisAngle(vec3(0.37, 0, 0.93), 0.1),
    });
    const dropEnergy = stick.params.segmentMass * stick.segments.length * GRAVITY_SIM * dropHeight;

    stepFor(world, 2);

    // Lying flat: every segment centre at half the thickness (within the 0.1 mm slop), hardly
    // any energy left in motion or in the springs.
    const halfThickness = stick.params.segmentHalfExtents.y;
    for (const segment of stick.segments) {
      expect(Math.abs(segment.position().y - halfThickness)).toBeLessThan(0.02);
    }
    expect(solverKineticEnergy(stick) / dropEnergy).toBeLessThan(1e-9);
    expect(stick.elasticEnergy() / dropEnergy).toBeLessThan(1e-6);

    // Then 5 s of rest: no segment moves more than 1 µm or faster than 10 µm/s.
    const settled = stick.segmentPoses();
    let maxSpeed = 0;
    let maxDrift = 0;
    const frames = Math.round(5 / world.frameDt);
    for (let i = 0; i < frames; i++) {
      world.step();
      for (const s of stick.segments) maxSpeed = Math.max(maxSpeed, length3(s.linearVelocity()));
      maxDrift = Math.max(maxDrift, maxDisplacement(stick.segmentPoses(), settled));
    }
    expect(maxDrift).toBeLessThan(1e-4); // cm
    expect(maxSpeed).toBeLessThan(1e-3); // cm/s
  });
});

describe('segmented stick: no creep on an incline (standard stick)', () => {
  // ADR 001 measured 0.000 mm of creep over 5 s for N = 9 on an incline below tan θ = μ. The
  // rigid-box version of this check is incline.test.ts (#25); this one runs the bending stick,
  // whose hinges could let segments inch down the slope one at a time. Wood floor: the stick's
  // own μ = 0.4 on both bodies, so the pair is 0.4 under any combine rule.
  const mu = SURFACES['wood-floor'].stickPairFriction;

  function onIncline(angle: number) {
    const world = createWorld();
    const slabHalf = vec3(100, 1, 20);
    const rotation = quatFromAxisAngle(vec3(0, 0, 1), angle);
    const normal = vec3(-Math.sin(angle), Math.cos(angle), 0);
    world.addBox({
      halfExtents: slabHalf,
      position: vec3(0, 0, 0),
      rotation,
      motion: 'static',
      friction: groundFrictionFor(mu, DEFAULT_STICK.staticFriction),
    });
    const lift = slabHalf.y + lengthToSim(DEFAULT_STICK.thicknessMm / 1000 / 2);
    const stick = createStick(world, DEFAULT_STICK, {
      position: vec3(normal.x * lift, normal.y * lift, 0),
      rotation, // long axis down the slope
    });
    return { world, stick };
  }

  it('holds below tan θ = μ: under 1 µm of drift in 5 s', SLOW_TEST, () => {
    const { world, stick } = onIncline(Math.atan(0.9 * mu));
    stepFor(world, 0.5); // let first contact settle
    const settled = stick.segmentPoses();

    let maxDrift = 0;
    const frames = Math.round(5 / world.frameDt);
    for (let i = 0; i < frames; i++) {
      world.step();
      maxDrift = Math.max(maxDrift, maxDisplacement(stick.segmentPoses(), settled));
    }

    expect(maxDrift).toBeLessThan(1e-4); // cm
  });

  it('slides above tan θ = μ (so the hold test can fail)', SLOW_TEST, () => {
    const { world, stick } = onIncline(Math.atan(1.1 * mu));
    const start = stick.centerOfMass();
    stepFor(world, 1);
    const end = stick.centerOfMass();
    // a = g(sin θ − μ cos θ) ≈ 35 cm/s² here, so ≈ 17 cm in 1 s; a hold would be < 1 µm.
    expect(Math.hypot(end.x - start.x, end.y - start.y)).toBeGreaterThan(5);
  });
});
