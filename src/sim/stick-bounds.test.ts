// Sticks at the edges of `STICK_LIMITS` and the stiffness ceiling run stably at the world's
// 3840 Hz substeps (#41). The same two scenarios as `stick-validation.test.ts`, with that file's
// stability thresholds: a dropped stick settles and then holds still for 5 s, and a stick pressed
// between two rollers and released does not gain energy. Beam-theory accuracy is that file's job
// (presets only): at the corners the press and rollers sink into the contact slop by a large
// fraction of the bend, so the stored energy is not compared with theory here.
import { afterEach, describe, expect, it } from 'vitest';
import { addGround, SURFACES, groundFrictionFor } from './ground';
import { quatFromAxisAngle, vec3 } from './math';
import { createStick, type SegmentedStick } from './stick-body';
import { STICK_LIMITS, createStickDefinition, type StickDefinition } from './stick-definition';
import {
  MAX_JOINT_FREQUENCY,
  MIN_DEFAULT_SEGMENT_COUNT,
  MIN_TWIST_SEGMENT_COUNT,
  STICK_SIM_TUNING,
  jointFrequency,
  mapStickToSim,
  maxThicknessFor,
  simTuningFor,
  stickSimulationErrors,
  type StickSimOptions,
} from './stick-mapping';
import { stepFor } from './testing/helpers';
import {
  addPress,
  addRoundedSupport,
  drivePress,
  length3,
  maxDisplacement,
} from './testing/stick-fixtures';
import { GRAVITY_SIM, lengthToSim } from './units';
import { PhysicsWorld } from './world';

const { lengthMm: L, widthMm: W, thicknessMm: T, densityKgPerM3: RHO } = STICK_LIMITS;
const {
  youngsModulusGPa: E,
  dampingRatio: ZETA,
  staticFriction: MU,
  restitution: E_R,
} = STICK_LIMITS;

/** The shortest, widest, stiffest and lightest stick, as thick as the stiffness ceiling allows. */
function stiffestAllowed(): StickDefinition {
  const corner = {
    lengthMm: L.min,
    widthMm: W.max,
    youngsModulusGPa: E.max,
    densityKgPerM3: RHO.min,
  };
  const probe = createStickDefinition({ ...corner, thicknessMm: T.min });
  // Just under the exact limit (0.769 mm), to test the edge itself; the panel offers 0.7 mm.
  const thicknessMm = Math.floor(maxThicknessFor(probe) * 1000) / 1000;
  return createStickDefinition({ ...corner, thicknessMm });
}

const EDGE_STICKS: readonly { readonly name: string; readonly def: StickDefinition }[] = [
  { name: 'stiffest allowed (N = 3, bend inertia × ≈ 20)', def: stiffestAllowed() },
  {
    name: 'longest, thinnest, softest and densest',
    def: createStickDefinition({
      lengthMm: L.max,
      thicknessMm: T.min,
      youngsModulusGPa: E.min,
      densityKgPerM3: RHO.max,
    }),
  },
  {
    name: 'shortest, narrowest, thinnest and lightest',
    def: createStickDefinition({
      lengthMm: L.min,
      widthMm: W.min,
      thicknessMm: T.min,
      densityKgPerM3: RHO.min,
    }),
  },
  {
    name: 'biggest, stiffest and heaviest',
    def: createStickDefinition({
      lengthMm: L.max,
      widthMm: W.max,
      thicknessMm: T.max,
      youngsModulusGPa: E.max,
      densityKgPerM3: RHO.max,
    }),
  },
  {
    name: 'most damped, grippy and bouncy',
    def: createStickDefinition({
      dampingRatio: ZETA.max,
      staticFriction: MU.max,
      kineticFriction: MU.max,
      restitution: E_R.max,
    }),
  },
  {
    name: 'undamped and dead',
    def: createStickDefinition({ dampingRatio: ZETA.min, restitution: E_R.min }),
  },
];

// Each case steps 8.5 simulated seconds at 3840 Hz; well under a second of wall time per case on
// a fast machine. The timeout leaves room for slow CI runners.
const SLOW_TEST = { timeout: 60_000 };

const worlds: PhysicsWorld[] = [];
function createWorld(): PhysicsWorld {
  const world = new PhysicsWorld();
  worlds.push(world);
  return world;
}
afterEach(() => {
  for (const world of worlds.splice(0)) world.dispose();
});

interface Release {
  /** Peak kinetic energy less gravity's work in the 0.5 s after the release, sim units. */
  readonly peak: number;
  /** Elastic energy Σ½kθ² just before the release, sim units. */
  readonly stored: number;
  readonly stick: SegmentedStick;
}

/**
 * stick-validation.test.ts's release, with the span at 88% of the length: press mid-span down by
 * 5% of the span over 0.4 s, hold 0.6 s, remove the +x roller, and step 0.5 s.
 */
function releaseFromBend(def: StickDefinition, sim: StickSimOptions = {}): Release {
  const span = lengthToSim((0.88 * def.lengthMm) / 1000);
  const depth = 0.05 * span;
  const t = lengthToSim(def.thicknessMm / 1000);
  const world = createWorld();
  addRoundedSupport(world, -span / 2, 0, def.staticFriction);
  const right = addRoundedSupport(world, span / 2, 0, def.staticFriction);
  const stick = createStick(world, def, { position: vec3(0, t / 2 + 0.001, 0), sim });
  const startY = t + 0.005;
  const press = addPress(world, 0, startY, def.staticFriction);
  const stop = drivePress(
    world,
    press,
    (time) => startY - (startY - (t - depth)) * Math.min(1, time / 0.4),
  );

  let stored: number;
  let peak = 0;
  try {
    stepFor(world, 1);
    stored = stick.elasticEnergy();
    expect(stored).toBeGreaterThan(0);
    // Held: no energy leaking into motion (measured ≤ 5e-8).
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
  return { peak, stored, stick };
}

describe('the stiffness-ceiling edge', () => {
  it('is a valid stick that needs N = 3 with bend inertia × just under 20', () => {
    const def = stiffestAllowed();
    expect(stickSimulationErrors(def)).toEqual([]);
    const tuning = simTuningFor(def);
    expect(tuning.segmentCount).toBe(MIN_DEFAULT_SEGMENT_COUNT);
    expect(tuning.bendInertiaScale).toBeLessThanOrEqual(STICK_SIM_TUNING.maxBendInertiaScale);
    expect(tuning.bendInertiaScale).toBeGreaterThan(0.95 * STICK_SIM_TUNING.maxBendInertiaScale);
  });
});

describe.each(EDGE_STICKS)('a stick at the limits: $name', ({ def }) => {
  it('passes the simulation checks', () => {
    expect(stickSimulationErrors(def)).toEqual([]);
  });

  it('settles from a drop and holds still for 5 s', SLOW_TEST, () => {
    // As in stick-validation.test.ts: dropped from 10 cm, tilted, onto a table, ζ from the stick.
    const dropHeight = 10; // cm
    const world = createWorld();
    const ground = addGround(world);
    ground.friction = groundFrictionFor(SURFACES.table.stickPairFriction, def.staticFriction);
    const stick = createStick(world, def, {
      position: vec3(0, dropHeight, 0),
      rotation: quatFromAxisAngle(vec3(0.37, 0, 0.93), 0.1),
    });
    const dropEnergy = stick.params.segmentMass * stick.segments.length * GRAVITY_SIM * dropHeight;

    stepFor(world, 2);

    // On the ground: lying flat or, for a narrow stick, perhaps on its edge (both physical).
    const { y: halfT, z: halfW } = stick.params.segmentHalfExtents;
    for (const segment of stick.segments) {
      expect(segment.position().y).toBeGreaterThan(halfT - 0.02);
      expect(segment.position().y).toBeLessThan(Math.max(halfT, halfW) + 0.02);
    }
    // Measured ≤ 7e-12 across these sticks.
    expect(stick.kineticEnergy('solver') / dropEnergy).toBeLessThan(1e-9);

    // Then 5 s of rest: no segment moves more than 1 µm or faster than 10 µm/s (measured ≤ 4 µm/s).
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

  it('holds a bend, then releases without gaining energy', SLOW_TEST, () => {
    // Peak kinetic energy less gravity's work must stay within ADR 001's 5% of the stored
    // Σ½kθ². Measured 0.15–0.74 here; past the ceiling (× 80 at N = 3) it reached 1.4–2.6.
    const { peak, stored } = releaseFromBend(def);
    expect(peak / stored).toBeLessThan(1.05);
    expect(peak / stored).toBeGreaterThan(0.1); // it does spring free
  });
});

// Twisting joints (ADR 004), as the builder gives bent sticks and weaves give woven ones, whatever
// their definition. Below MIN_TWIST_SEGMENT_COUNT they fall back to hinges: on twisting joints,
// the two N = 3 sticks here released only 0.07 and 0.09 of their stored energy (#86; ADR 005's
// amendment has the measurements). So for those two sticks the release below runs on hinges and
// guards the fallback; the N ≥ 5 ones release on twisting joints.
describe.each(EDGE_STICKS)('a stick at the limits, twisting joints asked for: $name', ({ def }) => {
  it('gets twisting joints only with enough segments', () => {
    const { segmentCount, torsion } = mapStickToSim(def, { torsion: true });
    expect(torsion).toBe(segmentCount >= MIN_TWIST_SEGMENT_COUNT);
  });

  it('holds a bend, then releases without gaining energy', SLOW_TEST, () => {
    // The same bounds as on hinges. Measured 0.15–0.74; the N ≥ 5 sticks here, on twisting
    // joints, 0.47–0.74 (on hinges 0.48–0.74).
    const { peak, stored, stick } = releaseFromBend(def, { torsion: true });
    expect(stick.params.torsion).toBe(stick.params.segmentCount >= MIN_TWIST_SEGMENT_COUNT);
    expect(peak / stored).toBeLessThan(1.05);
    expect(peak / stored).toBeGreaterThan(0.1);
  });
});

describe('a stick at the joint-frequency ceiling with N = 5, on twisting joints (#86)', () => {
  // Long, wide, stiff and light, as thick as N = 5 allows (bend inertia × 16): the fewest segments
  // that keep twisting joints, with its joints at the ceiling. Twisting joints release 0.17 of
  // the stored energy here against 0.22 on hinges (sampled once per frame, as here).
  const def = createStickDefinition({
    lengthMm: 150,
    widthMm: W.max,
    thicknessMm: 3.5,
    youngsModulusGPa: E.max,
    densityKgPerM3: RHO.min,
  });

  it('is a valid stick at the ceiling with N = 5, and keeps its twisting joints', () => {
    expect(stickSimulationErrors(def)).toEqual([]);
    const p = mapStickToSim(def, { torsion: true });
    expect(p.segmentCount).toBe(MIN_TWIST_SEGMENT_COUNT);
    expect(p.torsion).toBe(true);
    expect(jointFrequency(p)).toBeCloseTo(MAX_JOINT_FREQUENCY, -1);
  });

  it('holds a bend, then releases without gaining energy', SLOW_TEST, () => {
    const { peak, stored, stick } = releaseFromBend(def, { torsion: true });
    expect(stick.params.torsion).toBe(true);
    expect(peak / stored).toBeLessThan(1.05);
    expect(peak / stored).toBeGreaterThan(0.1);
  });
});
