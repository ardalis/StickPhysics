// Validation of the segmented stick against beam theory, for release and for rest stability
// (#9, #21; ADR 001, ADR 002). Every preset runs at its default tuning from `simTuningFor`
// (standard and jumbo N = 9 × 10, mini N = 7 × 19.45) with the world's 3840 Hz substeps and 20
// velocity steps.
import { afterEach, describe, expect, it } from 'vitest';
import { GROUND_HALF_EXTENTS, SURFACES, groundFrictionFor } from './ground';
import { quatFromAxisAngle, vec3 } from './math';
import { createStick, type SegmentedStick } from './stick-body';
import {
  DEFAULT_STICK,
  STICK_PRESETS,
  type StickDefinition,
  type StickPresetId,
} from './stick-definition';
import { STICK_SIM_TUNING, simTuningFor } from './stick-mapping';
import { stepFor } from './testing/helpers';
import {
  addPress,
  addRoundedSupport,
  applyForce,
  centrelineHeightAt,
  drivePress,
  length3,
  maxDisplacement,
} from './testing/stick-fixtures';
import { GRAVITY_SIM, energyToSim, forceToSim, lengthFromSim, lengthToSim } from './units';
import { PhysicsWorld } from './world';

// Beam theory vs. the segmented model. At these settings the three-point bend comes out at
// −2.0% (standard), −2.5% (jumbo) and −3.8% (mini, fewer segments), and the discrete-spring
// cantilever is within 1% of theory when the clamp is taken at the clamped segment's centre
// (see below). 10% (the low end of the issue's 10–15%) leaves margin without hiding a wrong
// stiffness: a k off by 2× would miss by 50%.
const BEAM_THEORY_TOLERANCE = 0.1;
// After settling under a constant load, the leftover kinetic energy relative to the load's work
// F·δ/2. Measured ≤ 1e-10 for every preset; 1e-8 still means "at rest" by eight orders of
// magnitude. An unstable configuration fails this with a ratio far above 1.
const RESIDUAL_KE_RATIO = 1e-8;
// How far the cantilever tip may move during REST_WINDOW after settling, cm: 25 µm. Measured 5 µm
// for jumbo (the steady limit cycle in `cantileverResidualKe`) and 0 for standard and mini. A
// stick still moving or drifting fails it (with no position correction the tip drifts 145 µm in
// 1.5 s), and 25 µm is still invisible: under a tenth of a pixel when the whole stick is on screen.
const CANTILEVER_REST_MOTION = 0.0025;
const REST_WINDOW = 0.5; // s
// Load ramp-in time and settle time (s), as in the spike.
const LOAD_RAMP = 0.25;
const SETTLE_TIME = 1.5;
// Each test steps up to 7 simulated seconds at 3840 Hz (about 0.1 s wall per sim second on a
// fast machine, per stick); the timeout leaves room for slow CI runners.
const SLOW_TEST = { timeout: 60_000 };

/**
 * Per-preset load cases, scaled so every stick bends by about the same fraction of its span as
 * the spike's standard case (10 N on a 100 mm span: δ ≈ 2.6% of the span). The cantilever tip
 * load gives δ ≈ 2% of the lever, which keeps the bend linear. The standard values are the
 * spike's, unchanged.
 */
interface LoadCase {
  readonly spanMm: number;
  readonly bendN: number;
  readonly tipN: number;
  /**
   * Residual-KE bound for the zero-gravity cantilever (see `RESIDUAL_KE_RATIO`). The jumbo stick
   * needs 1e-6: it measures up to 2.6e-7 (#34; ≈ 4× margin), the same absolute energy (≈ 1e-10 J)
   * for any load, ζ (0.05–1) or N (7–11), and also on a standard-section stick lengthened to
   * 150 mm. The cause is the solver, not an unstable mode. At rest, the velocity solve leaves the
   * segments a steady velocity; integrating it opens the joints by about one float32 ulp per
   * substep, and the position (Baumgarte) solve moves them back. Often the two cancel bit for bit,
   * so the reported velocity never becomes motion: that "phantom" velocity is all of the standard
   * and mini sticks' ≈ 4e-10. On a long lever the cancellation leaks into the first bending mode,
   * a steady limit cycle of ≈ 5 µm at the tip, which grows with the substep rate (the same
   * per-substep error at a smaller h). No solver setting removes it robustly (Baumgarte, position
   * steps, inertia scale: see docs/plans/2026-11-29-issue-034-cantilever-jitter.md), and 5 µm is
   * far below a pixel, so the motion check below (`CANTILEVER_REST_MOTION`) is what guards rest.
   */
  readonly cantileverResidualKe: number;
}

const LOAD_CASES: Readonly<Record<StickPresetId, LoadCase>> = {
  standard: { spanMm: 100, bendN: 10, tipN: 0.5, cantileverResidualKe: RESIDUAL_KE_RATIO },
  jumbo: { spanMm: 130, bendN: 7.5, tipN: 0.35, cantileverResidualKe: 1e-6 },
  mini: { spanMm: 55, bendN: 8, tipN: 0.4, cantileverResidualKe: RESIDUAL_KE_RATIO },
};

const PRESETS = (Object.keys(STICK_PRESETS) as StickPresetId[]).map((id) => ({
  id,
  def: STICK_PRESETS[id],
  ...LOAD_CASES[id],
}));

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

/** Half the stick's thickness, cm: the centre height of a stick lying on y = 0. */
const halfThickness = (def: StickDefinition) => lengthToSim(def.thicknessMm / 1000 / 2);

/** Three-point setup: two rollers `span` (cm) apart, the stick resting on them at y = 0. */
function onTwoSupports(def: StickDefinition, span: number, settling: boolean) {
  const world = createWorld();
  addRoundedSupport(world, -span / 2, 0, def.staticFriction);
  const right = addRoundedSupport(world, span / 2, 0, def.staticFriction);
  const stick = createStick(world, def, {
    // Resting on the supports' tops (y = 0), with a 10 µm gap.
    position: vec3(0, halfThickness(def) + 0.001, 0),
    sim: settling ? { dampingRatio: STICK_SIM_TUNING.settlingDampingRatio } : {},
  });
  return { world, stick, right };
}

describe('the default tuning per preset (ADR 002)', () => {
  it('uses N = 9 × 10 for standard and jumbo, and N = 7 with more inertia for mini', () => {
    expect(simTuningFor(STICK_PRESETS.standard)).toEqual({ segmentCount: 9, bendInertiaScale: 10 });
    expect(simTuningFor(STICK_PRESETS.jumbo)).toEqual({ segmentCount: 9, bendInertiaScale: 10 });
    expect(simTuningFor(STICK_PRESETS.mini).segmentCount).toBe(7);
  });
});

describe.each(PRESETS)('segmented stick: beam theory ($id stick)', (preset) => {
  const { def, spanMm, bendN, tipN } = preset;
  it('three-point bend deflection is within 10% of F·L³/(48·EI)', SLOW_TEST, () => {
    // Two rollers, the load at mid-span on the middle segment (spike setup, scaled per preset).
    const span = lengthToSim(spanMm / 1000);
    const { world, stick } = onTwoSupports(def, span, true);
    expect(stick.segments.length % 2).toBe(1); // a segment sits at mid-span
    const middle = stick.segments[(stick.segments.length - 1) / 2]!;
    applyForce(world, middle, ramped(bendN));

    stepFor(world, SETTLE_TIME);

    // Deflection relative to the support line: contacts sit 0.01–0.1 mm into the supports
    // (penetration slop), so measuring from y = 0 would add that sink to δ.
    const poses = stick.segmentPoses();
    const l = stick.params.segmentLength;
    const supportLine =
      (centrelineHeightAt(poses, l, -span / 2) + centrelineHeightAt(poses, l, span / 2)) / 2;
    const deflection = lengthFromSim(supportLine - centrelineHeightAt(poses, l, 0)); // m
    const expected = (bendN * lengthFromSim(span) ** 3) / (48 * stick.params.si.bendingStiffness);

    expect(deflection).toBeGreaterThan(0);
    expect(Math.abs(deflection - expected) / expected).toBeLessThan(BEAM_THEORY_TOLERANCE);
    // It has come to rest under the load.
    const loadWork = energyToSim((bendN * expected) / 2);
    expect(solverKineticEnergy(stick) / loadWork).toBeLessThan(RESIDUAL_KE_RATIO);
    // Mirror symmetry: the load is centred, so the two halves bend alike.
    const sag = (x: number) => supportLine - centrelineHeightAt(poses, l, x);
    expect(Math.abs(sag(-span / 4) - sag(span / 4))).toBeLessThan(0.01 * sag(0));
  });

  it('cantilever tip deflection is within 10% of F·L³/(3·EI)', SLOW_TEST, () => {
    // No gravity. Segment 0 is held kinematic (the clamp); a small tip load on the last segment's
    // centre keeps the bend linear (δ ≈ 2% of the lever).
    const world = createWorld({ gravity: vec3(0, 0, 0) });
    const stick = createStick(world, def, {
      position: vec3(0, 0, 0),
      sim: { dampingRatio: STICK_SIM_TUNING.settlingDampingRatio },
    });
    world.bodyInterface.SetMotionType(
      stick.segments[0]!.jolt.GetID(),
      world.jolt.EMotionType_Kinematic,
      world.jolt.EActivation_DontActivate,
    );
    const tip = stick.segments.at(-1)!;
    applyForce(world, tip, ramped(tipN));

    stepFor(world, SETTLE_TIME);

    // Each joint spring k = EI/ℓ stands for the ℓ of beam centred on it, so the clamped
    // beam starts at segment 0's centre and the lever to the load is (N − 1)·ℓ = L − ℓ.
    const lever = lengthFromSim(stick.params.length - stick.params.segmentLength); // m
    const deflection = -lengthFromSim(tip.position().y); // m
    const expected = (tipN * lever ** 3) / (3 * stick.params.si.bendingStiffness);

    expect(Math.abs(deflection - expected) / expected).toBeLessThan(BEAM_THEORY_TOLERANCE);
    const loadWork = energyToSim((tipN * expected) / 2);
    expect(solverKineticEnergy(stick) / loadWork).toBeLessThan(preset.cantileverResidualKe);

    // At rest in position, not only in solver velocity (#34): the tip stays within a few µm.
    let low = Infinity;
    let high = -Infinity;
    const frames = Math.round(REST_WINDOW / world.frameDt);
    for (let i = 0; i < frames; i++) {
      world.step();
      const y = tip.position().y;
      low = Math.min(low, y);
      high = Math.max(high, y);
    }
    expect(high - low).toBeLessThan(CANTILEVER_REST_MOTION);
  });
});

describe.each(PRESETS)('segmented stick: release ($id stick)', ({ def, spanMm }) => {
  // ADR 001's release scenario, scaled: a roller presses mid-span down by 5% of the span between
  // two rollers, holds, then the +x roller is removed. The model's stored energy Σ½kθ² matches
  // beam theory 24·EI·δ²/L³ at the measured held deflection δ: +0.4% (standard, jumbo) and +1.7%
  // (mini, fewer segments); 5% leaves margin. δ itself falls 0.11–0.16 mm short of the commanded
  // depth (contact slop at the press and both rollers); 0.5 mm allows for that. Peak kinetic
  // energy after release, less the work gravity does as the stick falls (a jumbo stick gains
  // ~40 mJ in 0.5 s of free fall, as much as it stores), must not exceed the stored energy by
  // more than 5% (ADR 001's documented margin). Unstable tunings measured 115–500%; stable ones
  // 25–75%, the rest going into the press, friction and the restitution-0.3 contacts.
  const RELEASE_ENERGY_MARGIN = 1.05;
  const STORED_ENERGY_TOLERANCE = 0.05;
  const HELD_DEPTH_SHORTFALL = 0.05; // cm

  it('holds the bend, then releases without gaining energy', SLOW_TEST, () => {
    const span = lengthToSim(spanMm / 1000);
    const depth = 0.05 * span;
    const { world, stick, right } = onTwoSupports(def, span, false);
    const t = 2 * halfThickness(def);
    const startY = t + 0.005;
    const press = addPress(world, 0, startY, def.staticFriction);
    const lowerFor = 0.4;
    const stop = drivePress(
      world,
      press,
      (time) => startY - (startY - (t - depth)) * Math.min(1, time / lowerFor),
    );

    let stored: number;
    let peak = 0;
    try {
      stepFor(world, 1); // lower 0.4 s, hold 0.6 s

      // The held mid-span deflection, measured like the bend test's (relative to the support
      // line): the press and rollers each sink into the contact slop, so it falls short of the
      // commanded depth by a few tenths of a mm.
      const poses = stick.segmentPoses();
      const l = stick.params.segmentLength;
      const supportLine =
        (centrelineHeightAt(poses, l, -span / 2) + centrelineHeightAt(poses, l, span / 2)) / 2;
      const held = supportLine - centrelineHeightAt(poses, l, 0);
      expect(Math.abs(held - depth)).toBeLessThan(HELD_DEPTH_SHORTFALL);
      stored = stick.elasticEnergy();
      const theory = energyToSim(
        (24 * stick.params.si.bendingStiffness * lengthFromSim(held) ** 2) /
          lengthFromSim(span) ** 3,
      );
      expect(Math.abs(stored - theory) / theory).toBeLessThan(STORED_ENERGY_TOLERANCE);
      // Held: no energy leaking into motion.
      expect(stick.kineticEnergy() / stored).toBeLessThan(1e-6);

      world.removeBody(right);
      const mass = stick.params.segmentMass * stick.segments.length;
      const y0 = stick.centerOfMass().y;
      const frames = Math.round(0.5 / world.frameDt);
      for (let i = 0; i < frames; i++) {
        world.step();
        const gravityWork = mass * GRAVITY_SIM * (y0 - stick.centerOfMass().y);
        peak = Math.max(peak, stick.kineticEnergy() - gravityWork);
      }
    } finally {
      stop();
    }

    expect(Number.isFinite(peak)).toBe(true);
    expect(peak / stored).toBeLessThan(RELEASE_ENERGY_MARGIN);
    // It springs free: a good part of the stored energy becomes motion.
    expect(peak / stored).toBeGreaterThan(0.1);
  });
});

describe.each(PRESETS)('segmented stick: rest stability ($id stick)', ({ def }) => {
  it('a dropped stick settles on the ground without jitter or creep for 5 s', SLOW_TEST, () => {
    const dropHeight = 10; // cm
    const world = createWorld();
    const ground = world.addBox({
      halfExtents: GROUND_HALF_EXTENTS,
      position: vec3(0, -GROUND_HALF_EXTENTS.y, 0),
      motion: 'static',
    });
    ground.friction = groundFrictionFor(SURFACES.table.stickPairFriction, def.staticFriction);
    // The play damping ratio (the definition's ζ = 0.05), as in the app; tilted so it does not
    // land flat.
    const stick = createStick(world, def, {
      position: vec3(0, dropHeight, 0),
      rotation: quatFromAxisAngle(vec3(0.37, 0, 0.93), 0.1),
    });
    const dropEnergy = stick.params.segmentMass * stick.segments.length * GRAVITY_SIM * dropHeight;

    stepFor(world, 2);

    // Lying flat: every segment centre at half the thickness (within the 0.1 mm slop), hardly
    // any energy left in motion or in the springs.
    const half = stick.params.segmentHalfExtents.y;
    for (const segment of stick.segments) {
      expect(Math.abs(segment.position().y - half)).toBeLessThan(0.02);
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
  // own μ = 0.4 on both bodies, so the pair is 0.4 under any combine rule. Friction does not
  // depend on the preset's stiffness, so the other presets are not repeated here.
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
    const lift = slabHalf.y + halfThickness(DEFAULT_STICK);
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
