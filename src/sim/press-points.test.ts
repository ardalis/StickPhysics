// Press points (#10) and the three-point-bend release (story #2). Standard stick, recommended
// settings (ADR 001: N = 9, bend inertia × 10, 3840 Hz, 20 velocity steps).
import { afterEach, describe, expect, it } from 'vitest';
import {
  BEND_MAX_DEPTH_FRACTION,
  DemoScene,
  THREE_POINT_BEND,
  threePointBendFor,
} from './demo-scene';
import { SimController } from './sim-controller';
import { STICK_SIM_TUNING } from './stick-mapping';
import { vec3 } from './math';
import {
  DEFAULT_PRESS_RAMP_TIME,
  PressPoints,
  estimatePressForces,
  rampFraction,
} from './press-points';
import { createStick, type SegmentedStick } from './stick-body';
import { DEFAULT_STICK, STICK_PRESETS, createStickDefinition } from './stick-definition';
import { relativeError, stepFor } from './testing/helpers';
import { applyForce, centrelineHeightAt, length3 } from './testing/stick-fixtures';
import { DEFAULT_PHYSICS_SETTINGS, PhysicsWorld } from './world';
import { GRAVITY_SIM, forceFromSim, forceToSim, lengthFromSim } from './units';

// Held bend vs. beam theory. The spike and #9 measured −2% for a load-controlled bend; 10% is
// the low end of the physics-testing skill's 10–15% and would still catch a k off by 2×.
const BEAM_THEORY_TOLERANCE = 0.1;
// ADR 001: peak KE overshoots stored energy by contact/constraint position correction; the
// recommended settings measured 100.1%, and tests use a documented ≤ 1.05× margin.
const RELEASE_ENERGY_MARGIN = 1.05;
// Resting on the ground: segment centres at half the thickness, within twice the slop.
const REST_HEIGHT_TOLERANCE = 2 * DEFAULT_PHYSICS_SETTINGS.penetrationSlop;
// Ramp time + 0.6 s hold, as in the spike's release scenario.
const HOLD_TIME = DEFAULT_PRESS_RAMP_TIME;
const SETTLE_AFTER_RAMP = 0.6;
// A few seconds of sim time at 3840 Hz with nine segments.
const SLOW_TEST = { timeout: 60_000 };
// The bend scene's constant peak strain (demo-scene.ts), ε = 6·δ·t/span².
const BEND_PEAK_STRAIN_FOR_TEST = 0.006;

const scenes: DemoScene[] = [];
const worlds: PhysicsWorld[] = [];
afterEach(() => {
  for (const scene of scenes.splice(0)) scene.dispose();
  for (const world of worlds.splice(0)) world.dispose();
});

/** The three-point-bend preset, ramped in and held. */
function heldBend(): { scene: DemoScene; stick: SegmentedStick; press: PressPoints } {
  const scene = new DemoScene({ preset: 'three-point-bend' });
  scenes.push(scene);
  stepFor(scene.world, HOLD_TIME + SETTLE_AFTER_RAMP);
  return { scene, stick: scene.sticks[0]!.stick, press: scene.pressPoints! };
}

const stickMass = (stick: SegmentedStick) => stick.params.segmentMass * stick.segments.length;

function peakSpin(stick: SegmentedStick): number {
  return Math.max(...stick.segments.map((s) => length3(s.angularVelocity())));
}

describe('rampFraction', () => {
  it('eases from 0 to 1 over the ramp time and holds', () => {
    expect(rampFraction(0, 0.4)).toBe(0);
    expect(rampFraction(0.2, 0.4)).toBeCloseTo(0.5, 12);
    expect(rampFraction(0.4, 0.4)).toBe(1);
    expect(rampFraction(5, 0.4)).toBe(1);
    expect(rampFraction(-1, 0.4)).toBe(0);
    expect(rampFraction(0, 0)).toBe(1);
    // Smoothstep: starts and ends with zero slope, so the press does not jerk.
    expect(rampFraction(0.004, 0.4)).toBeLessThan(0.001);
    for (let t = 0; t < 0.4; t += 0.01) {
      expect(rampFraction(t + 0.01, 0.4)).toBeGreaterThanOrEqual(rampFraction(t, 0.4));
    }
  });
});

describe('estimatePressForces', () => {
  it('recovers the loads of a simply supported beam from its joint moments', () => {
    // Span 10, load P = 6 down at x = 1 (off centre): supports carry P·(b/L) and P·(a/L).
    const length = 12;
    const segmentLength = 1;
    const k = 2;
    const press = [-5, 1, 5];
    const P = 6;
    const left = (P * (5 - 1)) / 10;
    const right = (P * (1 + 5)) / 10;
    const loads = [left, -P, right]; // upward
    const angles = Array.from({ length: 11 }, (_, i) => {
      const s = -length / 2 + segmentLength * (i + 1);
      const moment = press.reduce((m, x, j) => m + (x > s ? loads[j]! * (x - s) : 0), 0);
      return moment / k;
    });

    const fitted = estimatePressForces(angles, k, length, segmentLength, press);

    fitted.forEach((f, j) => expect(f).toBeCloseTo(loads[j]!, 6));
  });

  it('returns nothing without press points and zero for an unbent stick', () => {
    expect(estimatePressForces([0.1, 0.2], 1, 3, 1, [])).toEqual([]);
    for (const f of estimatePressForces(new Array(8).fill(0), 1, 9, 1, [-4, 0, 4])) {
      expect(f).toBeCloseTo(0, 12);
    }
  });
});

describe('PressPoints', () => {
  function bareStick() {
    const world = new PhysicsWorld({ gravity: vec3(0, 0, 0) });
    worlds.push(world);
    const position = vec3(0, 5, 0);
    const stick = createStick(world, DEFAULT_STICK, { position });
    return { world, stick, position };
  }

  it('rejects bad specs and duplicate names without leaving bodies behind', () => {
    const { world, stick, position } = bareStick();
    const bodies = world.bodyCount;
    const make = (specs: ConstructorParameters<typeof PressPoints>[3]) => () =>
      new PressPoints(world, stick, { position }, specs);

    expect(make([{ name: 'a', x: 99, side: 'above', depth: 0 }])).toThrow(RangeError);
    expect(make([{ name: 'a', x: 0, side: 'above', depth: -1 }])).toThrow(RangeError);
    expect(make([{ name: 'a', x: 0, side: 'above', depth: 0, rampTime: Number.NaN }])).toThrow(
      RangeError,
    );
    expect(
      make([
        { name: 'a', x: 0, side: 'above', depth: 0 },
        { name: 'a', x: 1, side: 'below', depth: 0 },
      ]),
    ).toThrow(/duplicate/);
    expect(world.bodyCount).toBe(bodies);
  });

  it('removes press points by name or index, once, and disposes the rest', () => {
    const { world, stick, position } = bareStick();
    const bodies = world.bodyCount;
    const press = new PressPoints(world, stick, { position }, [
      { name: 'a', x: -2, side: 'below', depth: 0 },
      { name: 'b', x: 2, side: 'above', depth: 0 },
    ]);
    expect(world.bodyCount).toBe(bodies + 2);
    const topology = world.topologyVersion;
    const version = press.version;

    expect(press.remove('a')).toBe(true);
    // Parked, not deleted: the world keeps its bodies, so saved snapshots stay usable (#11).
    expect(world.topologyVersion).toBe(topology);
    expect(press.version).toBeGreaterThan(version);
    expect(press.remove('a')).toBe(false);
    expect(press.remove('nope')).toBe(false);
    expect(press.activeCount).toBe(1);
    expect(press.list().map((p) => [p.name, p.index, p.removed])).toEqual([
      ['a', 1, true],
      ['b', 2, false],
    ]);
    expect(world.bodyCount).toBe(bodies + 2);
    // syncFromWorld reads the parked state back from the bodies.
    press.syncFromWorld();
    expect(press.list().map((p) => p.removed)).toEqual([true, false]);

    press.dispose();
    press.dispose();
    expect(world.bodyCount).toBe(bodies);
    expect(press.removeIndex(2)).toBe(false);
  });

  it('a guide holds the stick against sliding and turning until it is removed (#55)', () => {
    // No gravity and no contact (the press is 50 µm clear and never ramps in): only the guide
    // can resist. A sideways and axial push on an end segment plus a twist would move it ≈ cm.
    const { world, stick, position } = bareStick();
    const constraints = world.constraintCount;
    const press = new PressPoints(world, stick, { position }, [
      { name: 'guide', x: 0, side: 'above', depth: 0, rampTime: 1e6, guide: true },
    ]);
    expect(world.constraintCount).toBe(constraints + 1);
    const end = stick.segments[0]!;
    const push = forceToSim(0.05); // 50 mN, ≈ 3.4× the stick's weight
    const stop = applyForce(world, end, () => vec3(push, 0, push));
    const centre = () => stick.centerOfMass();
    const yaw = () => stick.segments[4]!.rotation().y;

    stepFor(world, 0.2);
    // Held: the guided segment neither slides nor turns, up to the solver's softness (measured
    // 0.2 µm along, 38 µm across, quaternion y 4.6e-4, i.e. 0.9 mrad of yaw).
    expect(Math.abs(centre().x - position.x)).toBeLessThan(1e-3);
    expect(Math.abs(centre().z - position.z)).toBeLessThan(0.02);
    expect(Math.abs(yaw())).toBeLessThan(2e-3);

    // Removed: let go, so the same push carries the stick off (measured 68 cm in 0.2 s).
    const held = centre();
    expect(press.remove('guide')).toBe(true);
    stepFor(world, 0.2);
    expect(centre().x - held.x).toBeGreaterThan(0.5);

    stop();
    press.dispose();
    expect(world.constraintCount).toBe(constraints);
  });
});

describe('force estimate against a known load', () => {
  it('recovers a known 10 N centre load from a real (Jolt) bend', SLOW_TEST, () => {
    // Independent of the press-point kinematics: the load is a known force on the middle
    // segment (as in #9's beam test), and the supports are press points with no depth. The
    // estimator assumes the listed points carry every load, so fit at all three positions.
    const world = new PhysicsWorld();
    worlds.push(world);
    const position = vec3(0, 5, 0);
    const stick = createStick(world, DEFAULT_STICK, {
      position,
      sim: { dampingRatio: STICK_SIM_TUNING.settlingDampingRatio },
    });
    const press = new PressPoints(world, stick, { position }, [
      { name: 'left', x: -5, side: 'below', depth: 0 },
      { name: 'right', x: 5, side: 'below', depth: 0 },
    ]);
    const loadN = 10;
    const middle = stick.segments[(stick.segments.length - 1) / 2]!;
    applyForce(world, middle, (t) => vec3(0, -forceToSim(loadN) * Math.min(1, t / 0.25), 0));
    stepFor(world, 1.5);

    const p = stick.params;
    const [left, centre, right] = estimatePressForces(
      stick.jointAngles(),
      p.jointStiffness,
      p.length,
      p.segmentLength,
      [-5, 0, 5],
    ).map(forceFromSim);
    // The stick's own weight (0.015 N, 0.15%) is within the tolerance and ignored.
    expect(relativeError(-centre!, loadN)).toBeLessThan(BEAM_THEORY_TOLERANCE);
    expect(relativeError(left!, loadN / 2)).toBeLessThan(BEAM_THEORY_TOLERANCE);
    expect(relativeError(right!, loadN / 2)).toBeLessThan(BEAM_THEORY_TOLERANCE);
    // Both supports are touching (the contact check agrees with the bend).
    expect(press.list().every((s) => s.touching)).toBe(true);
  });
});

describe('three-point-bend preset: held', () => {
  it('ramps in gently: no jump in kinetic energy while the load comes in', SLOW_TEST, () => {
    const scene = new DemoScene({ preset: 'three-point-bend' });
    scenes.push(scene);
    const stick = scene.sticks[0]!.stick;
    let peakKe = 0;
    const frames = Math.round((HOLD_TIME + SETTLE_AFTER_RAMP) / scene.world.frameDt);
    for (let i = 0; i < frames; i++) {
      scene.world.step();
      peakKe = Math.max(peakKe, stick.kineticEnergy());
    }
    // The spike's displacement ramp measured ~1e-3 sim units of KE against ~450 stored; a press
    // that jumped its 5 mm in one substep would put a large fraction of the stored energy into
    // motion.
    expect(scene.pressPoints!.rampComplete).toBe(true);
    expect(peakKe / stick.elasticEnergy()).toBeLessThan(1e-4);
  });

  it('holds a bend that matches beam theory, and reports the forces', SLOW_TEST, () => {
    const { stick, press } = heldBend();
    const span = 10; // cm, between the supports
    const EI = stick.params.si.bendingStiffness; // N·m²

    // Deflection at mid-span relative to the support line (the stick is held 10 cm up).
    const poses = stick.segmentPoses();
    const l = stick.params.segmentLength;
    const supportLine = (centrelineHeightAt(poses, l, -5) + centrelineHeightAt(poses, l, 5)) / 2;
    const delta = lengthFromSim(supportLine - centrelineHeightAt(poses, l, 0)); // m
    const L = lengthFromSim(span);
    // Displacement-controlled: the stick deflects by (almost) the press depth.
    expect(relativeError(delta, lengthFromSim(0.5))).toBeLessThan(BEAM_THEORY_TOLERANCE);

    // Force needed for that deflection, F = 48·EI·δ/L³, against the estimate from the bend.
    const expectedForce = (48 * EI * delta) / L ** 3; // N, ≈ 19 N
    const states = press.list();
    const [left, right, centre] = states;
    expect(states.every((p) => p.touching && p.rampProgress === 1)).toBe(true);
    expect(relativeError(centre!.forceN, expectedForce)).toBeLessThan(BEAM_THEORY_TOLERANCE);
    expect(relativeError(left!.forceN, expectedForce / 2)).toBeLessThan(BEAM_THEORY_TOLERANCE);
    expect(relativeError(right!.forceN, expectedForce / 2)).toBeLessThan(BEAM_THEORY_TOLERANCE);
    // Opposing directions: supports push up, the press pushes down.
    expect(left!.direction.y).toBeCloseTo(1, 12);
    expect(centre!.direction.y).toBeCloseTo(-1, 12);

    // Stored energy: model Σ½kθ² vs. 24·EI·δ²/L³ (sim energy 1e-4 J).
    const storedTheory = ((24 * EI * delta ** 2) / L ** 3) * 1e4;
    expect(relativeError(stick.elasticEnergy(), storedTheory)).toBeLessThan(BEAM_THEORY_TOLERANCE);
    // And it is held at rest.
    expect(stick.kineticEnergy('solver') / stick.elasticEnergy()).toBeLessThan(1e-8);
  });
});

describe('three-point bend of other sticks (#24)', () => {
  it('scales the layout to the stick, giving the standard stick the documented one', () => {
    expect(threePointBendFor(DEFAULT_STICK)).toEqual(THREE_POINT_BEND.pressPoints);
    for (const def of [STICK_PRESETS.jumbo, STICK_PRESETS.mini]) {
      const [left, right, centre] = threePointBendFor(def);
      const half = def.lengthMm / 20; // half the length, cm
      expect(right!.x).toBeCloseTo(half * (100 / 114), 4);
      expect(left!.x).toBe(-right!.x);
      // Same peak strain as the standard stick: ε = 6·δ·t/span² = 0.006.
      const span = 2 * right!.x;
      expect((6 * centre!.depth * (def.thicknessMm / 10)) / span ** 2).toBeCloseTo(
        BEND_PEAK_STRAIN_FOR_TEST,
        6,
      );
    }
  });

  it('caps the press depth at a tenth of the span for long, thin sticks (#50)', () => {
    // 300 × 0.5 mm: the constant-strain depth would be 13.85 cm on a 26.3 cm span.
    const def = createStickDefinition({ lengthMm: 300, thicknessMm: 0.5 });
    const [, right, centre] = threePointBendFor(def);
    const span = 2 * right!.x;
    expect((BEND_PEAK_STRAIN_FOR_TEST * span ** 2) / (6 * 0.05)).toBeGreaterThan(span / 2);
    expect(centre!.depth).toBeCloseTo(BEND_MAX_DEPTH_FRACTION * span, 4);
    // Every preset stays under the cap, so keeps its constant-strain depth.
    for (const preset of Object.values(STICK_PRESETS)) {
      const [, r, c] = threePointBendFor(preset);
      expect(c!.depth).toBeLessThan(BEND_MAX_DEPTH_FRACTION * 2 * r!.x);
    }
  });

  for (const id of ['jumbo', 'mini'] as const) {
    it(`holds the ${id} stick bent by its press depth`, SLOW_TEST, () => {
      const def = STICK_PRESETS[id];
      const scene = new DemoScene({ preset: 'three-point-bend', stick: def });
      scenes.push(scene);
      stepFor(scene.world, HOLD_TIME + SETTLE_AFTER_RAMP);
      const stick = scene.sticks[0]!.stick;
      const [left, right, centre] = threePointBendFor(def);
      const poses = stick.segmentPoses();
      const l = stick.params.segmentLength;
      const supportLine =
        (centrelineHeightAt(poses, l, left!.x) + centrelineHeightAt(poses, l, right!.x)) / 2;
      const delta = supportLine - centrelineHeightAt(poses, l, 0);
      expect(relativeError(delta, centre!.depth)).toBeLessThan(BEAM_THEORY_TOLERANCE);
      expect(scene.pressPoints!.list().every((p) => p.touching && p.rampProgress === 1)).toBe(true);
      // Held at rest, as the standard stick is.
      expect(stick.kineticEnergy('solver') / stick.elasticEnergy()).toBeLessThan(1e-8);
    });
  }
});

describe('three-point-bend preset: release', () => {
  /** Releases `name` and records the flight, then steps until `seconds` after release. */
  function release(name: string, seconds: number) {
    const { scene, stick, press } = heldBend();
    const stored = stick.elasticEnergy();
    const heldY = stick.centerOfMass().y;
    const mg = stickMass(stick) * GRAVITY_SIM;
    expect(press.remove(name)).toBe(true);

    let peakKe = 0;
    let peakMechanical = 0; // KE + change in gravitational PE: what the springs released
    let peakY = heldY;
    let spin = 0;
    const frames = Math.round(seconds / scene.world.frameDt);
    for (let i = 0; i < frames; i++) {
      scene.world.step();
      const ke = stick.kineticEnergy();
      const y = stick.centerOfMass().y;
      peakKe = Math.max(peakKe, ke);
      peakMechanical = Math.max(peakMechanical, ke + mg * (y - heldY));
      peakY = Math.max(peakY, y);
      spin = Math.max(spin, peakSpin(stick));
    }
    return { scene, stick, press, stored, heldY, peakKe, peakMechanical, peakY, spin };
  }

  function expectSettledOnGround(stick: SegmentedStick, press: PressPoints, stored: number) {
    const halfThickness = stick.params.segmentHalfExtents.y;
    for (const segment of stick.segments) {
      expect(Math.abs(segment.position().y - halfThickness)).toBeLessThan(REST_HEIGHT_TOLERANCE);
    }
    expect(stick.kineticEnergy('solver') / stored).toBeLessThan(1e-9);
    // Nothing is holding it any more.
    expect(press.list().every((p) => p.removed || !p.touching)).toBe(true);
  }

  it(
    'removing the centre press launches the stick: it flies up, spins, and settles on the ground',
    SLOW_TEST,
    () => {
      const r = release('Centre press', 3);

      // Leaves its supports: the centre of mass rises far above where it was held (measured
      // ≈ 1.2 m; free flight needs only ~2% of the stored energy to rise 20 cm).
      expect(r.peakY - r.heldY).toBeGreaterThan(20);
      // Spins, not just hops (measured ≈ 300 rad/s).
      expect(r.spin).toBeGreaterThan(50);
      // Energy: the release cannot create energy (ADR 001 margin).
      expect(r.peakKe).toBeLessThanOrEqual(RELEASE_ENERGY_MARGIN * r.stored);
      expect(r.peakMechanical).toBeLessThanOrEqual(RELEASE_ENERGY_MARGIN * r.stored);
      // And it is a real launch: a good part of the stored energy became motion.
      expect(r.peakKe).toBeGreaterThan(0.2 * r.stored);

      expectSettledOnGround(r.stick, r.press, r.stored);
    },
  );

  it('removing a support flips the stick off and it settles on the ground', SLOW_TEST, () => {
    const r = release('Right support', 3);

    expect(r.spin).toBeGreaterThan(50); // measured ≈ 165 rad/s
    // It falls 10 cm, so count gravity's work: the springs released at most the stored energy.
    expect(r.peakMechanical).toBeLessThanOrEqual(RELEASE_ENERGY_MARGIN * r.stored);
    // The centre press's guide (#55) let go with the support: the stick flew off sideways
    // (measured to x ≈ −51 cm) rather than dropping on a line through the press (x ≈ 0).
    expect(Math.abs(r.stick.centerOfMass().x)).toBeGreaterThan(10);

    expectSettledOnGround(r.stick, r.press, r.stored);
  });

  it('is deterministic: the same release gives the same landing', SLOW_TEST, () => {
    const a = release('Centre press', 1);
    const b = release('Centre press', 1);
    expect(b.stick.centerOfMass()).toEqual(a.stick.centerOfMass());
  });

  it('a saved bend can be restored and released again identically (#11 reset)', SLOW_TEST, () => {
    const { scene, stick, press } = heldBend();
    const controller = new SimController(scene.world, { countContacts: false });
    controller.onReset(() => press.syncFromWorld());
    controller.saveState();
    const stored = stick.elasticEnergy();

    const releaseAndLand = () => {
      expect(press.remove('Centre press')).toBe(true);
      stepFor(scene.world, 0.5);
      return stick.centerOfMass();
    };
    const first = releaseAndLand();
    expect(first.y).toBeGreaterThan(THREE_POINT_BEND.height + 20); // in flight

    expect(controller.reset()).toBe('saved');
    // The press point is back and holding the same bend.
    expect(press.list().every((p) => !p.removed && p.touching)).toBe(true);
    expect(stick.elasticEnergy()).toBe(stored);
    // It really holds (the restored body collides again): 0.2 s later, still bent and at rest.
    controller.saveState();
    stepFor(scene.world, 0.2);
    expect(relativeError(stick.elasticEnergy(), stored)).toBeLessThan(0.01);
    expect(stick.kineticEnergy('solver') / stored).toBeLessThan(1e-8);
    controller.reset();
    expect(releaseAndLand()).toEqual(first);
    controller.dispose();
  });

  it('a state saved mid-ramp replays bit-exactly after Step and Reset', SLOW_TEST, () => {
    const scene = new DemoScene({ preset: 'three-point-bend' });
    scenes.push(scene);
    const stick = scene.sticks[0]!.stick;
    const controller = new SimController(scene.world, { countContacts: false, paused: true });
    controller.onReset(() => scene.pressPoints!.syncFromWorld());
    stepFor(scene.world, 0.1); // a quarter of the way into the ramp
    controller.saveState();

    const run = () => {
      let peakKe = 0;
      for (let i = 0; i < 24; i++) {
        controller.stepOnce();
        peakKe = Math.max(peakKe, stick.kineticEnergy());
      }
      return { pose: stick.segmentPoses(), peakKe };
    };
    controller.stepOnce(); // a partial run before the reset, as in "Step, then Reset"
    controller.reset();
    const first = run();
    controller.reset();
    const second = run();

    expect(second.pose).toEqual(first.pose);
    // No kinematic jump: the ramp stays gentle (see the ramp test).
    expect(first.peakKe / stick.elasticEnergy()).toBeLessThan(1e-4);
    controller.dispose();
  });

  it('resetting to the start ramps the bend in again', SLOW_TEST, () => {
    const scene = new DemoScene({ preset: 'three-point-bend' });
    scenes.push(scene);
    const press = scene.pressPoints!;
    const controller = new SimController(scene.world, { countContacts: false });
    controller.onReset(() => press.syncFromWorld());
    stepFor(scene.world, 1);
    press.remove('Left support');
    stepFor(scene.world, 0.2);

    expect(controller.reset()).toBe('initial');
    expect(press.time).toBe(0);
    expect(press.rampComplete).toBe(false);
    expect(press.list().every((p) => !p.removed)).toBe(true);
    stepFor(scene.world, HOLD_TIME + SETTLE_AFTER_RAMP);
    expect(press.list().every((p) => p.touching && p.forceN > 5)).toBe(true);
    controller.dispose();
  });

  it('reports no force once the stick has left the press points', SLOW_TEST, () => {
    const r = release('Centre press', 0.5);
    for (const p of r.press.list()) expect(p.forceN).toBe(0);
  });
});
