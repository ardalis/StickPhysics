// #14's proof: every stick bomb preset, built through `DemoScene` exactly as the Scene dropdown
// builds it, has settled by the time the scene exists and then stays put for 5 s, held by
// friction alone (no sleeping, no kinematic bodies), with every load-bearing contact inside its
// friction cone. Reset returns to that settled state.
//
// The presets keep the settling damping ratio (ζ = 0.5) after loading, as `weave.test.ts` does:
// at the play ratio woven sticks' free tips flutter (#61). Joint damping cannot hold a stick
// against sliding, so friction is still what holds the bomb.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BOMB_PRESETS,
  basketWeaveDescription,
  isBombPreset,
  type BombPreset,
} from './bomb-presets';
import { readContacts } from './contact-forces';
import { DemoScene } from './demo-scene';
import { EquilibriumDetector } from './equilibrium';
import { sceneDescriptionErrors } from './scene-description';
import { SCENE_PRESETS } from './scene-presets';
import { SimController } from './sim-controller';
import type { SegmentPose } from './stick-body';
import { STICK_PRESETS } from './stick-definition';
import { STICK_SIM_TUNING } from './stick-mapping';
import { energyToSim, forceToSim } from './units';
import { BASKET_WEAVE, WEAVE_MAX_SETTLE_SECONDS, weaveDesignFromDescription } from './weave';
import { BODY_DEFAULTS } from './world';

/** The `physics-testing` rule: a stability test simulates at least 5 s. */
const HOLD_TIME = 5;
const SAMPLE_EVERY = 0.25;
/** In-plane movement of any segment over the hold, cm (20 µm; measured ≤ 14 µm). */
const MAX_IN_PLANE_CREEP = 0.002;
/** Vertical movement, cm: resting contacts may sink within Jolt's 0.1 mm slop (ADR 001). */
const MAX_VERTICAL_SETTLING = 0.01;
/**
 * Fastest any point of a segment may move during the hold, cm/s. Measured: ≤ 0.008 for the mini
 * weave; the standard weave sits at ≤ 0.008 too, except that one free tip (a segment past the
 * outer crossings, touching nothing) ticks once, about 2.9 s into the hold, to 0.19 cm/s, and is
 * back below the detector's 0.05 cm/s within 0.1 s with no measurable creep. A slipping crossing
 * moves at cm/s and more; 1 cm/s keeps a margin over the tick.
 */
const MAX_HOLD_POINT_SPEED = 1;
/** Largest stick kinetic energy during the hold (measured ≤ 2e-11 J; a flutter is ~1e-6 J). */
const MAX_HOLD_KE = energyToSim(1e-9);
/** Contacts carrying at least this much bear the load (as in `weave.test.ts`). */
const LOAD_BEARING_FORCE = forceToSim(0.5);
/** Friction kept in reserve at every load-bearing contact: |F_t| ≤ 0.8·μ·F_n (measured ≤ 0.37). */
const MAX_LOAD_BEARING_UTILIZATION = 0.8;
/** Peak bending stress / modulus of rupture: a real stick bent like this would not snap. */
const MAX_STRESS_RATIO = 0.8;

/** Least energy each preset stores (measured: basket ≈ 118 mJ, mini ≈ 39 mJ). */
const MIN_STORED: Record<BombPreset, number> = {
  'basket-weave': energyToSim(0.1),
  'mini-basket-weave': energyToSim(0.03),
};

interface Hold {
  readonly loadTime: number;
  readonly storedAtLoad: number;
  readonly energyDrift: number;
  readonly minStickEnergy: number;
  readonly maxKe: number;
  readonly maxInPlane: number;
  readonly maxVertical: number;
  readonly loadBearing: number;
  readonly maxUtilization: number;
  readonly maxStressRatio: number;
  readonly maxSpeed: number;
  readonly settledAtEnd: boolean;
  readonly resetMovement: number;
  readonly resetTime: number;
}

const posesOf = (scene: DemoScene) => scene.sticks.map((s) => s.stick.segmentPoses());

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

function loadAndHold(preset: BombPreset): { hold: Hold; scene: DemoScene } {
  const scene = new DemoScene({ preset });
  const { world } = scene;
  const loadTime = world.time;
  // As `main.ts` does: the controller's initial snapshot is the scene as built (settled).
  const controller = new SimController(world, { countContacts: false, paused: true });
  try {
    const segments = new Set(scene.bodies.map((b) => b.body));
    const detector = new EquilibriumDetector([...segments]);
    const settled = posesOf(scene);
    const storedAtLoad = scene.weave!.elasticEnergy();
    let minStored = storedAtLoad;
    let maxStored = storedAtLoad;
    let maxKe = 0;
    let maxInPlane = 0;
    let maxVertical = 0;
    let loadBearing = 0;
    let maxUtilization = 0;
    let maxSpeed = 0;
    const frames = Math.round(SAMPLE_EVERY / world.frameDt);
    for (let t = 0; t < HOLD_TIME - 1e-9; t += SAMPLE_EVERY) {
      for (let f = 0; f < frames; f++) {
        controller.stepOnce();
        maxSpeed = Math.max(maxSpeed, detector.update(world.time).maxSpeed);
      }
      const stored = scene.weave!.elasticEnergy();
      minStored = Math.min(minStored, stored);
      maxStored = Math.max(maxStored, stored);
      maxKe = Math.max(maxKe, ...scene.sticks.map((s) => s.stick.kineticEnergy()));
      const moved = movement(posesOf(scene), settled);
      maxInPlane = Math.max(maxInPlane, moved.inPlane);
      maxVertical = Math.max(maxVertical, moved.vertical);
      const loaded = readContacts(world).filter(
        (c) =>
          (segments.has(c.body1!) || segments.has(c.body2!)) && c.normalForce >= LOAD_BEARING_FORCE,
      );
      loadBearing = Math.max(loadBearing, loaded.length);
      for (const c of loaded) maxUtilization = Math.max(maxUtilization, c.utilization);
    }
    const maxStressRatio = Math.max(...scene.sticks.flatMap((s) => s.stick.jointStressRatios()));
    const minStickEnergy = Math.min(...scene.sticks.map((s) => s.stick.elasticEnergy()));
    controller.reset();
    const resetMovement = Math.max(...Object.values(movement(posesOf(scene), settled)));
    return {
      scene,
      hold: {
        loadTime,
        storedAtLoad,
        energyDrift: (maxStored - minStored) / storedAtLoad,
        minStickEnergy,
        maxKe,
        maxInPlane,
        maxVertical,
        loadBearing,
        maxUtilization,
        maxStressRatio,
        maxSpeed,
        settledAtEnd: detector.settled,
        resetMovement,
        resetTime: world.time,
      },
    };
  } finally {
    controller.dispose();
  }
}

describe.each(Object.keys(BOMB_PRESETS) as BombPreset[])('bomb preset %s', (preset) => {
  let scene: DemoScene;
  let hold: Hold;

  beforeAll(() => {
    ({ scene, hold } = loadAndHold(preset));
  }, 120_000);

  afterAll(() => scene?.dispose());

  it('is listed in the Scene dropdown and is a woven, valid description', () => {
    expect(SCENE_PRESETS[preset].label).toMatch(/stick bomb/i);
    expect(isBombPreset(preset)).toBe(true);
    const { description } = BOMB_PRESETS[preset];
    expect(sceneDescriptionErrors(description)).toEqual([]);
    expect(description.sticks).toHaveLength(6);
    expect(description.crossings).toHaveLength(9);
    // Held, so the builder shows the weave as built until Settle.
    expect(description.sticks.every((s) => s.held)).toBe(true);
  });

  it('has settled before the scene is handed over, every stick released and dynamic', () => {
    // `settleWeave` stops at equilibrium; it would run to the cap if the bomb did not settle.
    expect(hold.loadTime).toBeGreaterThan(STICK_SIM_TUNING.weaveTensionSeconds);
    expect(hold.loadTime).toBeLessThan(WEAVE_MAX_SETTLE_SECONDS);
    expect(scene.bombSettleSeconds).toBe(hold.loadTime);
    expect(scene.weave!.tensioned).toBe(true);
    expect(BODY_DEFAULTS.allowSleeping).toBe(false);
    for (const { body } of scene.bodies) {
      expect(body.jolt.IsDynamic()).toBe(true);
      expect(body.jolt.GetMotionProperties().GetLinearDamping()).toBe(0);
      expect(body.jolt.GetMotionProperties().GetAngularDamping()).toBe(0);
    }
    // ζ = 0.5 until #61 lets woven sticks hold at the play ratio.
    for (const { stick } of scene.sticks) {
      expect(stick.dampingRatio).toBe(STICK_SIM_TUNING.settlingDampingRatio);
    }
  });

  it('is tensioned: every stick stays bent, below the modulus of rupture, without leaking', () => {
    expect(hold.storedAtLoad).toBeGreaterThan(MIN_STORED[preset]);
    expect(hold.minStickEnergy).toBeGreaterThan(hold.storedAtLoad / 50);
    expect(hold.energyDrift).toBeLessThan(0.001);
    expect(hold.maxStressRatio).toBeLessThan(MAX_STRESS_RATIO);
  });

  it(`stays put for ${HOLD_TIME} s`, () => {
    expect(hold.settledAtEnd).toBe(true);
    expect(hold.maxSpeed).toBeLessThan(MAX_HOLD_POINT_SPEED);
    expect(hold.maxKe).toBeLessThan(MAX_HOLD_KE);
    expect(hold.maxInPlane).toBeLessThan(MAX_IN_PLANE_CREEP);
    expect(hold.maxVertical).toBeLessThan(MAX_VERTICAL_SETTLING);
  });

  it('keeps every load-bearing contact inside its friction cone, with margin', () => {
    expect(hold.loadBearing).toBeGreaterThanOrEqual(9); // the nine crossings
    expect(hold.maxUtilization).toBeLessThan(MAX_LOAD_BEARING_UTILIZATION);
  });

  it('resets to the settled bomb', () => {
    expect(hold.resetTime).toBeCloseTo(hold.loadTime, 9);
    expect(hold.resetMovement).toBeLessThan(1e-6);
  });
});

describe('basketWeaveDescription', () => {
  it("lays out #13's BASKET_WEAVE for the standard stick", () => {
    const design = weaveDesignFromDescription(BOMB_PRESETS['basket-weave'].description);
    design.sticks.forEach((s, i) => {
      const expected = BASKET_WEAVE.sticks[i]!;
      expect(s.center.x).toBeCloseTo(expected.center.x, 9);
      expect(s.center.z).toBeCloseTo(expected.center.z, 9);
      expect(s.heading).toBeCloseTo(expected.heading, 12);
      expect(s.definition).toBe(STICK_PRESETS.standard);
    });
    expect(design.crossings).toEqual(BASKET_WEAVE.crossings);
  });

  it('spaces the crossings three segment lengths apart for any stick, and checks its count', () => {
    const mini = BOMB_PRESETS['mini-basket-weave'].description;
    expect(mini.sticks.every((s) => s.definition === STICK_PRESETS.mini)).toBe(true);
    expect(mini.sticks[2]!.pose.z - mini.sticks[1]!.pose.z).toBeCloseTo((3 * 6.5) / 7, 9);
    expect(() => basketWeaveDescription(STICK_PRESETS.standard, 1)).toThrow(RangeError);
  });
});
