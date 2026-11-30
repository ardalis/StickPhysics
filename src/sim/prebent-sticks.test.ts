// Pre-bent sticks in the builder (#47): a stick described with a bend is built on that shape
// with straight rest angles, so it stores its bending energy from the start; held, it stays bent;
// released alone, it straightens. And a small weave described only through the builder's
// `SceneDescription` (not `weave.ts`'s fixture) settles under Settle and then holds.
// Headless, deterministic stepping (see the `physics-testing` skill).
import { afterEach, describe, expect, it } from 'vitest';
import { bendCurvatureAt, bendProfileFor, type BendPoint } from './bend-profile';
import { DemoScene } from './demo-scene';
import { DEFAULT_SETTLE_TIME } from './equilibrium';
import { rotateVec3, vec3 } from './math';
import {
  EMPTY_SCENE,
  addStick,
  minimumHeight,
  type SceneDescription,
  type StickPose,
} from './scene-description';
import {
  BEND_RAMP_SECONDS,
  MAX_SETTLE_SECONDS,
  SceneSettler,
  settleUntilEquilibrium,
} from './scene-settler';
import { SimController } from './sim-controller';
import type { SegmentPose } from './stick-body';
import { STICK_PRESETS, createStickDefinition, stickDefinitionToSI } from './stick-definition';
import { MIN_TWIST_SEGMENT_COUNT, STICK_SIM_TUNING, mapStickToSim } from './stick-mapping';
import { stepFor } from './testing/helpers';
import { energyFromSim, energyToSim } from './units';
import { DEFAULT_PHYSICS_SETTINGS } from './world';

const standard = STICK_PRESETS.standard;
const params = mapStickToSim(standard);
const HALF = params.length / 2;
const SLOW_TEST = { timeout: 120_000 };

const scenes: DemoScene[] = [];
const controllers: SimController[] = [];
function build(description: SceneDescription): DemoScene {
  const scene = new DemoScene({ preset: 'builder', description });
  scenes.push(scene);
  return scene;
}
afterEach(() => {
  for (const c of controllers.splice(0)) c.dispose();
  for (const s of scenes.splice(0)) s.dispose();
});

/** A circular-ish arc: centre raised by `sag` cm over ends at 0 (κ ≈ 8·sag / L² for a shallow arc). */
const arc = (sag: number): BendPoint[] => [
  { at: -HALF, offset: 0 },
  { at: 0, offset: sag },
  { at: HALF, offset: 0 },
];

function oneStick(bend: readonly BendPoint[], held: boolean, lift = 1): SceneDescription {
  const pose: StickPose = {
    x: 0,
    z: 0,
    height: minimumHeight(standard, 0.1, bend) + lift,
    yaw: 0.4,
    tilt: 0.1,
    bend,
  };
  const d = addStick(EMPTY_SCENE, standard, pose).scene;
  return held ? d : { ...d, sticks: d.sticks.map((s) => ({ ...s, held: false })) };
}

describe('a stick spawned bent', () => {
  // The least-bending curve through three points is not exactly circular, and the segmented
  // stick turns only at its 8 joints: the stored energy is Σ ½·k·θ² with θ ≈ κ·ℓ at each joint,
  // against the continuous ∫ ½·EI·κ² ds. Measured 0.9% low (20.7 mJ against 20.9 mJ); 5% leaves
  // room for other sticks' segment counts without hiding a wrong placement (that is tens of %).
  const ARC_ENERGY_TOLERANCE = 0.05;

  it('stores EI·κ²·L/2 for its curvature', () => {
    const bend = arc(0.4); // 4 mm sag over 114 mm: κ ≈ 2.5 /m, 30% of the rupture curvature
    const scene = build(oneStick(bend, true));
    const stick = scene.sticks[0]!.stick;
    const profile = bendProfileFor(standard, bend);
    // κ in 1/m, averaged as κ² along the stick (the bend is nearly uniform).
    const samples = 200;
    let kappaSq = 0;
    for (let i = 0; i < samples; i++) {
      const s = -HALF + ((i + 0.5) * 2 * HALF) / samples;
      kappaSq += (bendCurvatureAt(profile, s) * 100) ** 2 / samples;
    }
    const si = stickDefinitionToSI(standard);
    const expected = (si.bendingStiffness * kappaSq * si.length) / 2; // J
    const stored = energyFromSim(stick.elasticEnergy());
    expect(Math.abs(stored - expected) / expected).toBeLessThan(ARC_ENERGY_TOLERANCE);
    // Its joints keep their straight rest angle: built on the bend, it is under tension.
    expect(stick.params.torsion).toBe(true);
    expect(Math.min(...stick.jointAngles())).toBeLessThan(0);
  });

  it('stays bent while held', () => {
    const scene = build(oneStick(arc(0.4), true));
    const stick = scene.sticks[0]!.stick;
    const before = stick.elasticEnergy();
    stepFor(scene.world, 1);
    expect(stick.held).toBe(true);
    expect(Math.abs(stick.elasticEnergy() - before) / before).toBeLessThan(1e-6);
  });

  it('straightens when released alone', SLOW_TEST, () => {
    const scene = build(oneStick(arc(0.4), false));
    const stick = scene.sticks[0]!.stick;
    const before = stick.elasticEnergy();
    expect(before).toBeGreaterThan(energyToSim(1e-3));
    stepFor(scene.world, 3);
    // Released, it springs straight and lands: under 2% of its bending energy is left.
    expect(stick.elasticEnergy()).toBeLessThan(0.02 * before);
  });

  it('rests just clear of the ground at lift 0', () => {
    const scene = build(oneStick(arc(0.4), true, 0));
    const lowest = Math.min(
      ...scene.sticks[0]!.stick.segmentPoses().map((p) => lowestY(p, params.segmentHalfExtents)),
    );
    // Never in the ground (beyond float noise). The segment chain keeps the stick's length, so
    // its ends sit a little inside the smooth curve's: measured 0.07 mm above the ground here,
    // inside Jolt's 0.1 mm penetration slop (ADR 001).
    expect(lowest).toBeGreaterThan(-1e-6);
    expect(lowest).toBeLessThan(DEFAULT_PHYSICS_SETTINGS.penetrationSlop);
  });
});

function lowestY(pose: SegmentPose, h: { x: number; y: number; z: number }): number {
  let lowest = Number.POSITIVE_INFINITY;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const corner = rotateVec3(pose.rotation, vec3(sx * h.x, sy * h.y, sz * h.z));
        lowest = Math.min(lowest, pose.position.y + corner.y);
      }
    }
  }
  return lowest;
}

/**
 * A 3 × 3 basket weave (as `weave.ts`'s `BASKET_WEAVE`: crossings three segment lengths apart, so
 * on segment centres) described the way a user would in the builder: six held sticks, each with
 * an over/under bend point at every crossing. Where a row and a column cross, the upper one is
 * offset up and the lower one down by half the stick thickness plus a clearance, so the sticks
 * start touching nowhere.
 */
function builderBasketWeave(): SceneDescription {
  const spacing = 3 * params.segmentLength;
  const offsets = [-spacing, 0, spacing];
  const thickness = 2 * params.segmentHalfExtents.y;
  const a = thickness / 2 + 0.01; // 0.1 mm clearance either side
  const rowOver = (i: number, j: number) => (i + j) % 2 === 0;
  const sticks: { pose: Omit<StickPose, 'height'> }[] = [];
  offsets.forEach((z, i) =>
    sticks.push({
      pose: {
        x: 0,
        z,
        yaw: 0,
        tilt: 0,
        bend: offsets.map((x, j) => ({ at: x, offset: rowOver(i, j) ? a : -a })),
      },
    }),
  );
  // A column turned by +90° runs along −z, so a row at z lies at s = −z along it.
  offsets.forEach((x, j) =>
    sticks.push({
      pose: {
        x,
        z: 0,
        yaw: Math.PI / 2,
        tilt: 0,
        bend: offsets.map((z, i) => ({ at: -z, offset: rowOver(i, j) ? -a : a })),
      },
    }),
  );
  // One reference height for all, so the crossings line up: the lowest stick just clears the ground.
  const height = Math.max(...sticks.map((s) => minimumHeight(standard, 0, s.pose.bend))) + 0.01;
  let d = EMPTY_SCENE;
  for (const s of sticks) d = addStick(d, standard, { ...s.pose, height }).scene;
  return d;
}

describe('a short, stiff custom stick spawned bent (#86)', () => {
  // The default tuning gives it three segments, too few for twisting joints
  // (MIN_TWIST_SEGMENT_COUNT): it is built on hinges, and still stores and holds its bend.
  const stiff = createStickDefinition({
    lengthMm: 40,
    widthMm: 30,
    thicknessMm: 0.7,
    youngsModulusGPa: 30,
    densityKgPerM3: 100,
  });
  const half = mapStickToSim(stiff).length / 2;
  const bend: BendPoint[] = [
    { at: -half, offset: 0 },
    { at: 0, offset: 0.05 },
    { at: half, offset: 0 },
  ];

  it('is built on hinges, bent and under tension', () => {
    const height = minimumHeight(stiff, 0, bend) + 1;
    const pose: StickPose = { x: 0, z: 0, height, yaw: 0, tilt: 0, bend };
    const scene = build(addStick(EMPTY_SCENE, stiff, pose).scene);
    const stick = scene.sticks[0]!.stick;
    expect(stick.params.segmentCount).toBeLessThan(MIN_TWIST_SEGMENT_COUNT);
    expect(stick.params.torsion).toBe(false);
    expect(stick.held).toBe(true);
    expect(stick.elasticEnergy()).toBeGreaterThan(0);
    expect(Math.min(...stick.jointAngles())).toBeLessThan(0);
  });
});

describe('Settle with a stick held bent', () => {
  it('straightens it gently over the ramp, and only counts rest after the ramp', SLOW_TEST, () => {
    const scene = build(oneStick(arc(0.4), true));
    const stick = scene.sticks[0]!.stick;
    const settler = new SceneSettler(scene.world, [stick]);
    const built = stick.elasticEnergy();
    settler.startSettle();
    // A tenth of the way into the ramp the rest shape is still 97% the bend (smoothstep), so the
    // stick is still mostly bent; released at once it would have sprung straight in milliseconds.
    stepFor(scene.world, 0.05);
    expect(stick.elasticEnergy()).toBeGreaterThan(0.5 * built);
    const outcome = settleUntilEquilibrium(settler);
    expect(outcome.settled).toBe(true);
    expect(outcome.seconds).toBeGreaterThanOrEqual(BEND_RAMP_SECONDS + DEFAULT_SETTLE_TIME);
    expect(outcome.seconds).toBeLessThan(MAX_SETTLE_SECONDS);
    expect(stick.elasticEnergy()).toBeLessThan(0.02 * built);
  });

  it('does not count rest until the ramp is over', () => {
    // With a rest speed nothing exceeds, only the ramp gate holds settling back: it ends one
    // settle time (0.5 s) after the 0.5 s ramp, not at the 0.1 s minimum.
    const scene = build(oneStick(arc(0.4), true));
    const settler = new SceneSettler(scene.world, [scene.sticks[0]!.stick], {
      minSeconds: 0.1,
      equilibrium: { restSpeed: 1e9 },
    });
    const outcome = settleUntilEquilibrium(settler);
    expect(outcome.settled).toBe(true);
    expect(outcome.seconds).toBeGreaterThanOrEqual(BEND_RAMP_SECONDS + DEFAULT_SETTLE_TIME);
    expect(outcome.seconds).toBeLessThan(
      BEND_RAMP_SECONDS + DEFAULT_SETTLE_TIME + 2 * scene.world.frameDt,
    );
  });

  it('would spring straight within the same time without the ramp (control)', () => {
    const scene = build(oneStick(arc(0.4), true));
    const stick = scene.sticks[0]!.stick;
    const built = stick.elasticEnergy();
    stick.setDampingRatio(STICK_SIM_TUNING.settlingDampingRatio);
    stick.setHeld(false);
    stepFor(scene.world, 0.05);
    expect(stick.elasticEnergy()).toBeLessThan(0.5 * built);
  });

  it('picks the ramp up again after Reset, from where the restored state was', () => {
    const scene = build(oneStick(arc(0.4), true));
    const stick = scene.sticks[0]!.stick;
    const built = stick.elasticEnergy();
    const controller = new SimController(scene.world, { paused: true, countContacts: false });
    controllers.push(controller);
    const settler = new SceneSettler(scene.world, [stick]);
    settler.bind(controller);
    const frames = (seconds: number) => {
      for (let i = 0; i < Math.round(seconds / scene.world.frameDt); i++) controller.stepOnce();
    };

    // Saved 0.05 s into the ramp, then run until the stick is straight.
    settler.startSettle();
    frames(0.05);
    controller.saveState();
    frames(1);
    expect(stick.elasticEnergy()).toBeLessThan(0.02 * built);
    // Restored: still settling, and the rest shape is the ramp's at 0.05 s again (Jolt snapshots
    // do not hold rest angles), so 0.05 s later the stick is still mostly bent.
    expect(controller.reset()).toBe('saved');
    expect(settler.phase).toBe('settling');
    frames(0.05);
    expect(stick.elasticEnergy()).toBeGreaterThan(0.5 * built);

    // Back to the start: held on the bend; a new Settle ramps from the bend again.
    controller.clearSavedState();
    expect(controller.reset()).toBe('initial');
    expect(settler.phase).toBe('building');
    expect(stick.held).toBe(true);
    expect(stick.elasticEnergy()).toBeCloseTo(built, 9);
    settler.startSettle();
    frames(0.05);
    expect(stick.elasticEnergy()).toBeGreaterThan(0.5 * built);
  });
});

/** Largest change in stored energy over the 5 s hold, as a fraction (see the test). */
const MAX_HOLD_ENERGY_DRIFT = 0.005;

describe('a basket weave built in the builder', () => {
  it('settles under Settle and holds for 5 s', SLOW_TEST, () => {
    const scene = build(builderBasketWeave());
    const sticks = scene.sticks.map((s) => s.stick);
    expect(sticks).toHaveLength(6);
    expect(sticks.every((s) => s.held && s.params.torsion)).toBe(true);
    const settler = new SceneSettler(scene.world, sticks);
    // Settle ends when the weave is at rest (#67): the bend ramp, loading, then 0.5 s of rest.
    const outcome = settleUntilEquilibrium(settler);
    expect(outcome.settled).toBe(true);
    expect(outcome.seconds).toBeLessThan(4);
    // Hold at the play damping Settle leaves behind (ζ = 0.05; #61 fixed by #74, ADR 004).
    expect(sticks.every((s) => s.dampingRatio === standard.dampingRatio)).toBe(true);
    const stored = sticks.reduce((sum, s) => sum + s.elasticEnergy(), 0);
    const start = sticks.map((s) => s.segmentPoses());
    let maxKe = 0;
    let maxMove = 0;
    for (let t = 0; t < 5; t += 0.25) {
      stepFor(scene.world, 0.25);
      maxKe = Math.max(maxKe, ...sticks.map((s) => s.kineticEnergy()));
      sticks.forEach((s, i) =>
        s.segmentPoses().forEach((p, k) => {
          const q = start[i]![k]!.position;
          maxMove = Math.max(maxMove, Math.hypot(p.position.x - q.x, p.position.z - q.z));
        }),
      );
    }
    const end = sticks.reduce((sum, s) => sum + s.elasticEnergy(), 0);
    // Tensioned: the sticks keep their bend. Measured 117.8 mJ, as ADR 004's `BASKET_WEAVE`
    // (117.9 mJ). It drifts by 0.2% over the hold as the crossings sink into each other within
    // Jolt's penetration slop; 0.5% still tells a hold from a weave coming apart (tens of %).
    expect(stored).toBeGreaterThan(energyToSim(0.1));
    expect(Math.abs(end - stored) / stored).toBeLessThan(MAX_HOLD_ENERGY_DRIFT);
    // Held by friction: no motion. Thresholds as `weave.test.ts` (measured: KE 1.7e-11 J,
    // 13 µm in-plane).
    expect(maxKe).toBeLessThan(energyToSim(1e-9));
    expect(maxMove).toBeLessThan(0.002);
  });
});
