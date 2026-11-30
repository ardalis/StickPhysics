// The arm-and-hold robustness check for the woven bomb (#14, #84, #99), shared by
// `woven-bomb-robustness.test.ts` (standard sticks) and `woven-bomb-jumbo-hold.test.ts`, and for
// the Arrowhead (#121, `arrowhead-bomb-hold.test.ts`, through `ArmAndHoldOptions.bomb`): each
// perturbed bomb, built as `DemoScene` builds it and loaded by `WeaveLoader`, must arm (come to
// rest under the settling damping ratio) within a bound and then hold for 5 s at play damping,
// held by friction alone. Headless; sim units.
import { beforeAll, describe, expect, it } from 'vitest';
import { readContacts } from '../contact-forces';
import { DEFAULT_REST_SPEED, EquilibriumDetector } from '../equilibrium';
import type { SegmentPose } from '../stick-body';
import { DEFAULT_STICK, type StickDefinition } from '../stick-definition';
import { energyToSim, forceToSim } from '../units';
import type { WeaveDesign } from '../weave';
import {
  WOVEN_BOMB_MAX_ARM_TIME,
  loadWovenBomb,
  perturbedBasketWeave,
  type WeavePerturbation,
} from './woven-bombs';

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

/** Loads the bomb as `DemoScene` does (`buildWovenBomb`), then holds it once armed. */
function armAndHold(design: WeaveDesign): Run {
  const { world, weave, loader, armedAfter } = loadWovenBomb(design);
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

export interface ArmAndHoldOptions {
  /** The bomb's sticks. Default the standard stick. */
  readonly definition?: StickDefinition;
  /** Least stored energy once armed, sim units. Default 0.1 J (the standard bomb stores ≈ 118 mJ). */
  readonly minStored?: number;
  /**
   * Most load-bearing contacts allowed: one per crossing plus a margin, where crossings that cover
   * a joint split into extra contacts (#99: 20 for 9 crossings). Default: no limit.
   */
  readonly maxLoadBearing?: number;
  /** Fewest load-bearing contacts: one per crossing. Default 9 (the 3 × 3 weave's crossings). */
  readonly minLoadBearing?: number;
  /**
   * Most of its friction any load-bearing contact may use, or `'unchecked'` for a bomb that holds
   * with a contact at its limit (the Arrowhead, #121). Default 0.8.
   */
  readonly maxUtilization?: number | 'unchecked';
  /**
   * The bomb, perturbed. Default: the woven bomb for {@link definition}
   * (`perturbedBasketWeave`). The label names the bomb in the suite names.
   */
  readonly bomb?: {
    readonly label: string;
    readonly design: (p: WeavePerturbation) => WeaveDesign;
  };
}

/**
 * One suite per perturbation: the woven bomb arms within {@link WOVEN_BOMB_MAX_ARM_TIME}, then
 * holds for {@link HOLD_TIME} s at play damping, tensioned, without moving, every load-bearing
 * contact (one per crossing at least) inside its friction cone with margin.
 */
export function describeArmAndHold(
  perturbations: readonly WeavePerturbation[],
  options: ArmAndHoldOptions = {},
): void {
  const definition = options.definition ?? DEFAULT_STICK;
  const minStored = options.minStored ?? energyToSim(0.1);
  const sticks = definition === DEFAULT_STICK ? '' : ` (${definition.name} sticks)`;
  const bomb = options.bomb ?? {
    label: `woven bomb${sticks}`,
    design: (p: WeavePerturbation) => perturbedBasketWeave(p, definition),
  };
  const minLoadBearing = options.minLoadBearing ?? 9;
  const maxUtilization = options.maxUtilization ?? MAX_LOAD_BEARING_UTILIZATION;
  describe.each(perturbations)(`${bomb.label}, $label`, (perturbation) => {
    let run: Run;

    beforeAll(() => {
      run = armAndHold(bomb.design(perturbation));
    }, 180_000);

    it('arms: it comes to rest under the settling ratio', () => {
      expect(run.armedAfter).toBeLessThan(WOVEN_BOMB_MAX_ARM_TIME);
    });

    it(`then holds for ${HOLD_TIME} s at play damping, tensioned, without moving`, () => {
      expect(run.stored).toBeGreaterThan(minStored);
      expect(run.energyDrift).toBeLessThan(0.001);
      // Never stops counting as at rest.
      expect(run.maxSpeed).toBeLessThan(DEFAULT_REST_SPEED);
      expect(run.maxKe).toBeLessThan(MAX_HOLD_KE);
      expect(run.maxInPlane).toBeLessThan(MAX_IN_PLANE_CREEP);
      expect(run.maxVertical).toBeLessThan(MAX_VERTICAL_SETTLING);
    });

    it('keeps every load-bearing contact inside its friction cone', () => {
      expect(run.loadBearing).toBeGreaterThanOrEqual(minLoadBearing); // one per crossing
      if (options.maxLoadBearing !== undefined) {
        expect(run.loadBearing).toBeLessThanOrEqual(options.maxLoadBearing);
      }
      // Jolt's friction holds |F_t| ≤ μ·F_n; with margin unless the bomb is known not to have it.
      expect(run.maxUtilization).toBeLessThanOrEqual(1 + 1e-3); // round-off over the clamp
      if (maxUtilization !== 'unchecked') expect(run.maxUtilization).toBeLessThan(maxUtilization);
    });
  });
}
