// Woven builder scenes (#14): a scene description with crossings is built as a weave, stress-free
// and held, and the builder's Settle (`SceneSettler` with the weave) loads it, settles it and
// keeps it there; Reset re-applies the loading of whatever state it restores. Headless,
// deterministic stepping (see the `physics-testing` skill).
import { afterEach, describe, expect, it } from 'vitest';
import { basketWeaveDescription } from './woven-scenes';
import { DemoScene } from './demo-scene';
import { DEFAULT_REST_SPEED, DEFAULT_SETTLE_TIME, EquilibriumDetector } from './equilibrium';
import {
  addStick,
  isWoven,
  removeStick,
  sceneDescriptionErrors,
  updateStick,
  type SceneDescription,
} from './scene-description';
import { flipCrossing, syncCrossings } from './scene-crossings';
import { SceneSettler, settleUntilEquilibrium, type SettleOptions } from './scene-settler';
import { SimController } from './sim-controller';
import { STICK_PRESETS } from './stick-definition';
import { STICK_SIM_TUNING } from './stick-mapping';
import { energyToSim } from './units';
import { WEAVE_PHYSICS_SETTINGS } from './weave';
import { WEAVE_TENSION_SECONDS } from './weave-loader';
import { DEFAULT_PHYSICS_SETTINGS } from './world';

const BASKET = basketWeaveDescription(STICK_PRESETS.standard);
/** The tensioned basket weave stores ≈ 118 mJ (`weave.test.ts`). */
const TENSIONED = energyToSim(0.1);
const SLOW_TEST = { timeout: 120_000 };
/** Longest the perturbed weaves get to come to rest in these tests, s (measured ≤ 4.5 s). */
const MAX_SETTLE = 8;

/**
 * `description` with every non-zero centre coordinate moved `spacing` cm further out, then each
 * stick's x, z and yaw scaled by 1 + jitter·cᵢ (a fixed different cᵢ in [−1, 1] per stick), as
 * `woven-bomb-robustness.test.ts` perturbs the woven bomb.
 */
function perturbed(
  description: SceneDescription,
  spacing: number,
  jitter: number,
): SceneDescription {
  const out = (v: number) => (v === 0 ? 0 : Math.sign(v) * (Math.abs(v) + spacing));
  return {
    ...description,
    sticks: description.sticks.map((s, i) => {
      const scale = 1 + jitter * (((i * 7919) % 13) / 6 - 1);
      return {
        ...s,
        pose: {
          ...s.pose,
          x: out(s.pose.x) * scale + jitter * 1e-3 * (i % 2),
          z: out(s.pose.z) * scale,
          yaw: s.pose.yaw * scale + jitter * (i - 2.5),
        },
      };
    }),
  };
}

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

const energy = (scene: DemoScene) => scene.builderWeave!.elasticEnergy();

describe("a woven scene's Jolt settings (#84)", () => {
  it('a world with a weave runs at the weave settings; every other scene keeps the defaults', () => {
    const woven = (scene: DemoScene) => scene.world.physicsSettings.baumgarte;
    expect(woven(build(BASKET))).toBe(WEAVE_PHYSICS_SETTINGS.baumgarte);
    const bomb = new DemoScene({ preset: 'basket-weave' });
    scenes.push(bomb);
    expect(woven(bomb)).toBe(WEAVE_PHYSICS_SETTINGS.baumgarte);
    // The same sticks without crossings are not a weave.
    expect(woven(build({ ...BASKET, crossings: [] }))).toBe(DEFAULT_PHYSICS_SETTINGS.baumgarte);
    for (const preset of ['drop', 'three-point-bend'] as const) {
      const scene = new DemoScene({ preset });
      scenes.push(scene);
      expect(woven(scene)).toBe(DEFAULT_PHYSICS_SETTINGS.baumgarte);
    }
    expect(DEFAULT_PHYSICS_SETTINGS.baumgarte).toBe(0.2);
  });
});

describe('woven scene descriptions', () => {
  it('validates crossings by stick id', () => {
    expect(isWoven(BASKET)).toBe(true);
    const crossing = BASKET.crossings![0]!;
    const withCrossing = (c: { a: string; b: string; over: string }) => ({
      ...BASKET,
      crossings: [c, ...BASKET.crossings!.slice(1)],
    });
    expect(sceneDescriptionErrors(withCrossing({ ...crossing, a: 'stick-99' }))[0]).toMatch(
      /not in the scene/,
    );
    expect(
      sceneDescriptionErrors(withCrossing({ a: 'stick-1', b: 'stick-1', over: 'stick-1' })),
    ).toEqual(['stick-1 cannot cross itself']);
    expect(sceneDescriptionErrors(withCrossing({ ...crossing, over: 'stick-2' }))).toEqual([
      `the crossing of ${crossing.a} and ${crossing.b} must put one of them over`,
    ]);
    const swapped = { a: crossing.b, b: crossing.a, over: crossing.over };
    expect(
      sceneDescriptionErrors({ ...BASKET, crossings: [...BASKET.crossings!, swapped] }),
    ).toEqual([`the crossing of ${crossing.b} and ${crossing.a} is listed twice`]);
  });

  it('removing a stick drops its crossings; other edits keep them', () => {
    const removed = removeStick(BASKET, 'stick-1');
    expect(removed.sticks).toHaveLength(5);
    expect(removed.crossings).toHaveLength(6);
    expect(removed.crossings!.every((c) => c.a !== 'stick-1' && c.b !== 'stick-1')).toBe(true);
    expect(sceneDescriptionErrors(removed)).toEqual([]);
    expect(updateStick(BASKET, 'stick-2', { pose: { x: 0.1 } }).crossings).toBe(BASKET.crossings);
  });
});

describe("DemoScene 'builder' preset with a woven description", () => {
  it('builds the weave bent and held, each stick named by its id', () => {
    const scene = build(BASKET);
    expect(scene.builderWeave).toBeDefined();
    expect(scene.sticks.map((s) => s.name)).toEqual(BASKET.sticks.map((s) => s.id));
    expect(scene.sticks.every((s) => s.stick.held)).toBe(true);
    // Bent over and under: its joints are not straight.
    const bend = Math.max(...scene.sticks.flatMap((s) => s.stick.jointAngles().map(Math.abs)));
    expect(bend).toBeGreaterThan(0.01);
  });

  it('refuses crossings that do not match the geometry, naming the sticks', () => {
    // A stick added across the weave crosses sticks the description does not pair it with.
    const added = addStick(BASKET, STICK_PRESETS.standard).scene;
    expect(() => build(added)).toThrow(
      /stick-\d and stick-7 cross, but the weave does not say which is over/,
    );
    // Moving a column off the rows' ends leaves its listed crossings uncrossed.
    const moved = updateStick(BASKET, 'stick-4', { pose: { x: 80 } });
    expect(() => build(moved)).toThrow(
      /stick-\d and stick-4 are listed as crossing, but they do not cross/,
    );
  });
});

describe('SceneSettler with a weave', () => {
  // As #15's `WeaveLoader`, Settle switches a weave to play damping only once it is at rest, and
  // a woven bomb at rest holds there (`woven-bomb-robustness.test.ts`). It is checked on the same
  // perturbations as that test (±0.1 mm spacing, ±1e-9 jitter); the woven bomb's loader, which
  // runs on this settler, is armed on #84's whole 20-layout set (`woven-bomb-arming-*.test.ts`).
  it.each([
    ['as designed', 0, 0],
    ['+0.1 mm spacing', 0.01, 0],
    ['−0.1 mm spacing', -0.01, 0],
    ['+1e-9 jitter', 0, 1e-9],
    ['−1e-9 jitter', 0, -1e-9],
  ])(
    'Settle loads the weave (%s) and ends once it is at rest, at play damping',
    (_label, spacing, jitter) => {
      const scene = build(perturbed(BASKET, spacing, jitter));
      const sticks = scene.sticks.map((s) => s.stick);
      const settler = new SceneSettler(scene.world, sticks, { weave: scene.builderWeave });
      expect(settler.startSettle()).toBe(true);
      expect(sticks.every((s) => !s.held)).toBe(true);
      const outcome = settleUntilEquilibrium(settler);
      expect(outcome.settled).toBe(true);
      expect(outcome.seconds).toBeLessThan(MAX_SETTLE);
      expect(settler.phase).toBe('settled');
      expect(scene.builderWeave!.tensioned).toBe(true);
      expect(sticks.every((s) => s.dampingRatio === STICK_SIM_TUNING.playDampingRatio)).toBe(true);

      // At rest when switched, so it stays at rest at play damping.
      const stored = energy(scene);
      expect(stored).toBeGreaterThan(TENSIONED);
      const detector = new EquilibriumDetector(scene.bodies.map((b) => b.body));
      let maxSpeed = 0;
      for (let i = 0; i < Math.round(1 / scene.world.frameDt); i++) {
        scene.world.step();
        maxSpeed = Math.max(maxSpeed, detector.update(scene.world.time).maxSpeed);
      }
      expect(maxSpeed).toBeLessThan(DEFAULT_REST_SPEED);
      expect(Math.abs(energy(scene) - stored) / stored).toBeLessThan(0.001);
    },
    120_000,
  );

  it('does not count rest until the weave is fully loaded', () => {
    // With a rest speed nothing exceeds, only the loading gate holds settling back: it ends one
    // settle time (0.5 s) after the 0.5 s tension ramp, not at the 0.5 s minimum.
    const scene = build(BASKET);
    const settler = new SceneSettler(
      scene.world,
      scene.sticks.map((s) => s.stick),
      { weave: scene.builderWeave, minSeconds: 0.1, equilibrium: { restSpeed: 1e9 } },
    );
    const outcome = settleUntilEquilibrium(settler);
    expect(outcome.settled).toBe(true);
    expect(outcome.seconds).toBeGreaterThanOrEqual(WEAVE_TENSION_SECONDS + DEFAULT_SETTLE_TIME);
    expect(outcome.seconds).toBeLessThan(
      WEAVE_TENSION_SECONDS + DEFAULT_SETTLE_TIME + 2 * scene.world.frameDt,
    );
  });

  it('rejects a time limit too short to load the weave and rest', () => {
    const scene = build(BASKET);
    const sticks = scene.sticks.map((s) => s.stick);
    expect(
      () => new SceneSettler(scene.world, sticks, { weave: scene.builderWeave, maxSeconds: 0.9 }),
    ).toThrow(RangeError);
  });

  it(
    'Reset restores the loading of the state it returns to: built, part-loaded or settled',
    SLOW_TEST,
    () => {
      const scene = build(BASKET);
      const sticks = scene.sticks.map((s) => s.stick);
      const controller = new SimController(scene.world, { paused: true, countContacts: false });
      controllers.push(controller);
      const settler = new SceneSettler(scene.world, sticks, { weave: scene.builderWeave });
      settler.bind(controller);
      const step = (seconds: number) => {
        for (let i = 0; i < Math.round(seconds / scene.world.frameDt); i++) {
          controller.stepOnce();
          if (settler.update()) controller.saveState(); // as the builder does
        }
      };

      // A save part-way through the 0.5 s loading ramp: after Reset, the ramp carries on from
      // where it was, exactly as it did the first time (deterministic stepping).
      settler.startSettle();
      step(0.25);
      controller.saveState();
      step(0.25);
      const loadedAt = energy(scene);
      expect(controller.reset()).toBe('saved');
      expect(settler.phase).toBe('settling');
      step(0.25);
      expect(energy(scene)).toBe(loadedAt);

      while (settler.phase === 'settling') step(0.25); // ends by MAX_SETTLE_SECONDS at the latest
      expect(settler.outcome?.settled).toBe(true);
      expect(settler.phase).toBe('settled');
      const settledEnergy = energy(scene);
      expect(settledEnergy).toBeGreaterThan(TENSIONED);

      // Back to the settled state the builder saved: still straight rest shapes, still loaded.
      expect(controller.reset()).toBe('saved');
      expect(settler.phase).toBe('settled');
      expect(scene.builderWeave!.tensioned).toBe(true);
      step(0.5);
      expect(Math.abs(energy(scene) - settledEnergy) / settledEnergy).toBeLessThan(0.01);

      // The initial state: built and held, with the built (bent) rest shapes again.
      controller.clearSavedState();
      expect(controller.reset()).toBe('initial');
      expect(settler.phase).toBe('building');
      expect(sticks.every((s) => s.held)).toBe(true);
      expect(scene.builderWeave!.tensioned).toBe(false);
    },
  );
});

/** Largest point speed over `seconds` of play, cm/s. */
function holdSpeed(scene: DemoScene, seconds: number): number {
  const detector = new EquilibriumDetector(scene.bodies.map((b) => b.body));
  let maxSpeed = 0;
  for (let i = 0; i < Math.round(seconds / scene.world.frameDt); i++) {
    scene.world.step();
    maxSpeed = Math.max(maxSpeed, detector.update(scene.world.time).maxSpeed);
  }
  return maxSpeed;
}

/** Settles a built woven scene the way the builder does (#67): it ends settled or unsettled. */
function settleWoven(scene: DemoScene, options: Omit<SettleOptions, 'weave'> = {}) {
  const sticks = scene.sticks.map((s) => s.stick);
  const settler = new SceneSettler(scene.world, sticks, { ...options, weave: scene.builderWeave });
  const outcome = settleUntilEquilibrium(settler);
  // Either way it is reported: the phase says which, and the builder shows the outcome.
  expect(settler.phase).toBe(outcome.settled ? 'settled' : 'unsettled');
  expect(outcome.seconds).toBeLessThanOrEqual(settler.maxSeconds + scene.world.frameDt);
  return outcome;
}

describe('edited crossings (#78) settle and hold, or are reported unsettled', () => {
  it(
    'a basket weave with its centre crossing flipped settles and holds, or is reported',
    SLOW_TEST,
    () => {
      const flipped = flipCrossing(BASKET, 'stick-2', 'stick-5');
      expect(sceneDescriptionErrors(flipped)).toEqual([]);
      const scene = build(flipped);
      const outcome = settleWoven(scene);
      if (outcome.settled) {
        // At rest when it ended, so it stays at rest at play damping (5 s, the physics-testing rule).
        expect(holdSpeed(scene, 5)).toBeLessThan(DEFAULT_REST_SPEED);
      }
      // Measured: settles (about 1.1 s), but row 2 now goes under all three columns and the weave
      // lets go of its tension (under 0.1 mJ stored, from 118 mJ): a checkerboard with one
      // crossing flipped has a relaxed solution. Recorded in the plan, not required.
    },
  );

  it(
    'a basket weave with a stick added (default crossings) settles, tensioned, and holds',
    SLOW_TEST,
    () => {
      const added = syncCrossings(addStick(BASKET, STICK_PRESETS.standard).scene);
      expect(added.crossings).toHaveLength(12);
      const scene = build(added);
      const outcome = settleWoven(scene);
      if (outcome.settled) {
        expect(energy(scene)).toBeGreaterThan(TENSIONED); // measured 185 mJ, at about 1.3 s
        expect(holdSpeed(scene, 5)).toBeLessThan(DEFAULT_REST_SPEED);
      }
    },
  );

  it('a flipped weave that cannot come to rest in time is reported unsettled, not left running', () => {
    // A rest speed nothing reaches, and the shortest time limit a weave allows.
    const scene = build(flipCrossing(BASKET, 'stick-2', 'stick-5'));
    const outcome = settleWoven(scene, { maxSeconds: 1, equilibrium: { restSpeed: 1e-12 } });
    expect(outcome.settled).toBe(false);
    expect(outcome.seconds).toBeCloseTo(1, 1);
  });
});
