// #14's robustness check for the woven bomb preset (#15's `'basket-weave'`, loaded by
// `WeaveLoader`): a preset must not hold only for one exact float sequence. The basket weave is
// rebuilt as `DemoScene` builds it, with its crossing spacing moved by ±0.1 mm or every stick's
// x, z and yaw jittered by ±1e-9 (relative), and each one must arm (come to rest under the
// settling damping ratio) and then hold for 5 s at play damping, held by friction alone.
//
// What is known not to be robust, and so is not asserted: how long arming takes is chaotic, and in
// a wider sweep (20 perturbations, `docs/plans/2026-11-29-issue-14-bomb-presets.md`) 19 armed in
// 1.3–10.8 s and every one of them then held, while one (+0.05 mm with +1e-9 jitter) had not
// armed after 15 s. That is #84.
import { beforeAll, describe, expect, it } from 'vitest';
import { readContacts } from './contact-forces';
import { DEFAULT_REST_SPEED, EquilibriumDetector } from './equilibrium';
import { GROUND_HALF_EXTENTS, SURFACES, groundFrictionFor } from './ground';
import { vec3 } from './math';
import type { SegmentPose } from './stick-body';
import { DEFAULT_STICK, stickDefinitionToSI } from './stick-definition';
import { STICK_SIM_TUNING, mapStickToSim } from './stick-mapping';
import { energyToSim, forceToSim } from './units';
import { basketWeave, buildWeave, type Weave, type WeaveDesign } from './weave';
import { WeaveLoader } from './weave-loader';
import { PhysicsWorld } from './world';

/** Longest arming may take in this set, s of sim time (measured 1.8–4.5 s). */
const MAX_ARM_TIME = 8;
/** The `physics-testing` rule: a stability test simulates at least 5 s. */
const HOLD_TIME = 5;
const SAMPLE_EVERY = 0.25;
/** In-plane movement of any segment over the hold, cm (20 µm). */
const MAX_IN_PLANE_CREEP = 0.002;
/** Vertical movement, cm: resting contacts may sink within Jolt's 0.1 mm slop (ADR 001). */
const MAX_VERTICAL_SETTLING = 0.01;
/** Largest stick kinetic energy during the hold (a flapping tip is ~1e-6 J). */
const MAX_HOLD_KE = energyToSim(1e-9);
/** Contacts carrying at least this much bear the load (as in `weave.test.ts`). */
const LOAD_BEARING_FORCE = forceToSim(0.5);
/** Friction kept in reserve at every load-bearing contact: |F_t| ≤ 0.8·μ·F_n. */
const MAX_LOAD_BEARING_UTILIZATION = 0.8;
/** The tensioned weave stores ≈ 118 mJ. */
const MIN_STORED = energyToSim(0.1);

/** [label, spacing change (cm, on every crossing offset), relative jitter of x, z and yaw]. */
const PERTURBATIONS: readonly (readonly [string, number, number])[] = [
  ['as designed', 0, 0],
  ['+0.1 mm spacing', 0.01, 0],
  ['−0.1 mm spacing', -0.01, 0],
  ['+1e-9 jitter', 0, 1e-9],
  ['−1e-9 jitter', 0, -1e-9],
];

/**
 * `BASKET_WEAVE`'s layout (as `DemoScene`'s woven bomb builds it) with every non-zero centre
 * coordinate moved `spacing` cm further out, then each stick's x, z and yaw scaled by
 * 1 + jitter·cᵢ (cᵢ in [−1, 1], a fixed different value per stick) plus small offsets of the
 * same order, so no two sticks move alike.
 */
function perturbedBasketWeave(spacing: number, jitter: number): WeaveDesign {
  const segment = mapStickToSim(DEFAULT_STICK).segmentLength;
  const design = { ...basketWeave('basket-3x3', 3, 3 * segment), definition: DEFAULT_STICK };
  const out = (v: number) => (v === 0 ? 0 : Math.sign(v) * (Math.abs(v) + spacing));
  return {
    ...design,
    sticks: design.sticks.map((s, i) => {
      const scale = 1 + jitter * (((i * 7919) % 13) / 6 - 1);
      return {
        ...s,
        center: {
          x: out(s.center.x) * scale + jitter * 1e-3 * (i % 2),
          z: out(s.center.z) * scale,
        },
        heading: s.heading * scale + jitter * (i - 2.5),
      };
    }),
  };
}

interface Run {
  readonly armedAfter: number;
  readonly stored: number;
  readonly energyDrift: number;
  readonly maxKe: number;
  readonly maxSpeed: number;
  readonly maxInPlane: number;
  readonly maxVertical: number;
  readonly loadBearing: number;
  readonly maxUtilization: number;
}

function movement(a: readonly SegmentPose[][], b: readonly SegmentPose[][]) {
  let inPlane = 0;
  let vertical = 0;
  a.forEach((poses, i) =>
    poses.forEach((pose, k) => {
      const p = pose.position;
      const q = b[i]![k]!.position;
      inPlane = Math.max(inPlane, Math.hypot(p.x - q.x, p.z - q.z));
      vertical = Math.max(vertical, Math.abs(p.y - q.y));
    }),
  );
  return { inPlane, vertical };
}

/** Builds and loads `design` as `DemoScene` does (`buildWovenBomb`), then holds it once armed. */
function armAndHold(design: WeaveDesign): Run {
  const world = new PhysicsWorld();
  try {
    const ground = world.addBox({
      halfExtents: GROUND_HALF_EXTENTS,
      position: vec3(0, -GROUND_HALF_EXTENTS.y, 0),
      motion: 'static',
    });
    ground.friction = groundFrictionFor(
      SURFACES.table.stickPairFriction,
      stickDefinitionToSI(DEFAULT_STICK).staticFriction,
    );
    const weave: Weave = buildWeave(world, design, {
      sim: { dampingRatio: STICK_SIM_TUNING.settlingDampingRatio },
    });
    const loader = new WeaveLoader(world, weave, { playDampingRatio: DEFAULT_STICK.dampingRatio });
    const maxFrames = Math.round(MAX_ARM_TIME / world.frameDt);
    for (let i = 0; i < maxFrames && !loader.armed; i++) world.step();
    const armedAfter = loader.armed ? world.time : Number.POSITIVE_INFINITY;

    const segments = new Set(weave.sticks.flatMap((s) => s.segments));
    const detector = new EquilibriumDetector([...segments]);
    const settled = weave.sticks.map((s) => s.segmentPoses());
    const stored = weave.elasticEnergy();
    let minStored = stored;
    let maxStored = stored;
    let maxKe = 0;
    let maxSpeed = 0;
    let maxInPlane = 0;
    let maxVertical = 0;
    let loadBearing = 0;
    let maxUtilization = 0;
    const frames = Math.round(SAMPLE_EVERY / world.frameDt);
    for (let t = 0; t < HOLD_TIME - 1e-9; t += SAMPLE_EVERY) {
      for (let f = 0; f < frames; f++) {
        world.step();
        maxSpeed = Math.max(maxSpeed, detector.update(world.time).maxSpeed);
      }
      const e = weave.elasticEnergy();
      minStored = Math.min(minStored, e);
      maxStored = Math.max(maxStored, e);
      maxKe = Math.max(maxKe, ...weave.sticks.map((s) => s.kineticEnergy()));
      const moved = movement(
        weave.sticks.map((s) => s.segmentPoses()),
        settled,
      );
      maxInPlane = Math.max(maxInPlane, moved.inPlane);
      maxVertical = Math.max(maxVertical, moved.vertical);
      const loaded = readContacts(world).filter(
        (c) =>
          (segments.has(c.body1!) || segments.has(c.body2!)) && c.normalForce >= LOAD_BEARING_FORCE,
      );
      loadBearing = Math.max(loadBearing, loaded.length);
      for (const c of loaded) maxUtilization = Math.max(maxUtilization, c.utilization);
    }
    loader.dispose();
    return {
      armedAfter,
      stored,
      energyDrift: (maxStored - minStored) / stored,
      maxKe,
      maxSpeed,
      maxInPlane,
      maxVertical,
      loadBearing,
      maxUtilization,
    };
  } finally {
    world.dispose();
  }
}

describe.each(PERTURBATIONS)('woven bomb, %s', (_label, spacing, jitter) => {
  let run: Run;

  beforeAll(() => {
    run = armAndHold(perturbedBasketWeave(spacing, jitter));
  }, 180_000);

  it('arms: it comes to rest under the settling ratio', () => {
    expect(run.armedAfter).toBeLessThan(MAX_ARM_TIME);
  });

  it(`then holds for ${HOLD_TIME} s at play damping, tensioned, without moving`, () => {
    expect(run.stored).toBeGreaterThan(MIN_STORED);
    expect(run.energyDrift).toBeLessThan(0.001);
    // Never stops counting as at rest.
    expect(run.maxSpeed).toBeLessThan(DEFAULT_REST_SPEED);
    expect(run.maxKe).toBeLessThan(MAX_HOLD_KE);
    expect(run.maxInPlane).toBeLessThan(MAX_IN_PLANE_CREEP);
    expect(run.maxVertical).toBeLessThan(MAX_VERTICAL_SETTLING);
  });

  it('keeps every load-bearing contact inside its friction cone, with margin', () => {
    expect(run.loadBearing).toBeGreaterThanOrEqual(9); // the nine crossings
    expect(run.maxUtilization).toBeLessThan(MAX_LOAD_BEARING_UTILIZATION);
  });
});
