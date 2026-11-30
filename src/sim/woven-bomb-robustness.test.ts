// #14's robustness check for the woven bomb preset (#15's `'basket-weave'`, loaded by
// `WeaveLoader`): a preset must not hold only for one exact float sequence. The basket weave is
// rebuilt as `DemoScene` builds it, with its crossing spacing moved by ±0.1 mm or every stick's
// x, z and yaw jittered by ±1e-9 (relative), and each one must arm (come to rest under the
// settling damping ratio) within a bound and then hold for 5 s at play damping, held by friction
// alone.
//
// Until #84 how long arming took was chaotic: 1.3–10.8 s or never, depending on the float path.
// The cause was Jolt's position correction (Baumgarte) doing net work while the weave rocked on
// its middle row; ADR 001's amendment lowered it. The rest of #84's 20-layout set, and other
// ground sizes, are armed in `woven-bomb-arming*.test.ts` (split so the files run in parallel).
import { beforeAll, describe, expect, it } from 'vitest';
import { readContacts } from './contact-forces';
import { DEFAULT_REST_SPEED, EquilibriumDetector } from './equilibrium';
import type { SegmentPose } from './stick-body';
import {
  WEAVE_PERTURBATION_GROUPS,
  WOVEN_BOMB_MAX_ARM_TIME,
  loadWovenBomb,
  perturbedBasketWeave,
  type WeavePerturbation,
} from './testing/woven-bombs';
import { energyToSim, forceToSim } from './units';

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

/** The requested set (#14): as designed, ±0.1 mm spacing, ±1e-9 jitter. */
const PERTURBATIONS = WEAVE_PERTURBATION_GROUPS.hold;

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

/** Loads the perturbed bomb as `DemoScene` does (`buildWovenBomb`), then holds it once armed. */
function armAndHold(perturbation: WeavePerturbation): Run {
  const { world, weave, loader, armedAfter } = loadWovenBomb(perturbedBasketWeave(perturbation));
  try {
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

describe.each(PERTURBATIONS)('woven bomb, $label', (perturbation) => {
  let run: Run;

  beforeAll(() => {
    run = armAndHold(perturbation);
  }, 180_000);

  it('arms: it comes to rest under the settling ratio', () => {
    expect(run.armedAfter).toBeLessThan(WOVEN_BOMB_MAX_ARM_TIME);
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
