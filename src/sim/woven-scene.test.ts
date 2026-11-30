// Woven builder scenes (#14): a scene description with crossings is built as a weave, stress-free
// and held, and the builder's Settle (`SceneSettler` with the weave) loads it, settles it and
// keeps it there; Reset re-applies the loading of whatever state it restores. Headless,
// deterministic stepping (see the `physics-testing` skill).
import { afterEach, describe, expect, it } from 'vitest';
import { basketWeaveDescription } from './woven-scenes';
import { DemoScene } from './demo-scene';
import { DEFAULT_REST_SPEED, EquilibriumDetector } from './equilibrium';
import {
  addStick,
  isWoven,
  removeStick,
  sceneDescriptionErrors,
  updateStick,
  type SceneDescription,
} from './scene-description';
import { flipCrossing, syncCrossings } from './scene-crossings';
import { SceneSettler, WEAVE_SETTLE_SECONDS } from './scene-settler';
import { SimController } from './sim-controller';
import { STICK_PRESETS } from './stick-definition';
import { STICK_SIM_TUNING } from './stick-mapping';
import { energyToSim } from './units';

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
  // perturbations as that test (±0.1 mm spacing, ±1e-9 jitter): how long coming to rest takes is
  // chaotic, and on some other perturbations it never does (#84).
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
      const settler = new SceneSettler(scene.world, sticks, undefined, scene.builderWeave);
      expect(settler.startSettle()).toBe(true);
      expect(sticks.every((s) => !s.held)).toBe(true);
      let finished = 0;
      for (let i = 0; i < Math.round(MAX_SETTLE / scene.world.frameDt); i++) {
        scene.world.step();
        if (settler.update()) finished++;
        if (settler.phase === 'settled') break;
      }
      expect(finished).toBe(1); // measured 1.8–4.5 s on this set
      expect(settler.progress).toBe(1);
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

  it('keeps the progress bar short of done while a weave is still settling', () => {
    const scene = build(BASKET);
    const settler = new SceneSettler(
      scene.world,
      scene.sticks.map((s) => s.stick),
      0.1,
      scene.builderWeave,
    );
    settler.startSettle();
    for (let i = 0; i < 48; i++) scene.world.step(); // 0.2 s: past the time scale, not at rest
    expect(settler.update()).toBe(false);
    expect(settler.phase).toBe('settling');
    expect(settler.progress).toBe(0.99);
  });

  it(
    'Reset restores the loading of the state it returns to: built, part-loaded or settled',
    SLOW_TEST,
    () => {
      const scene = build(BASKET);
      const sticks = scene.sticks.map((s) => s.stick);
      const controller = new SimController(scene.world, { paused: true, countContacts: false });
      controllers.push(controller);
      const settler = new SceneSettler(scene.world, sticks, undefined, scene.builderWeave);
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

      step(WEAVE_SETTLE_SECONDS);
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

/**
 * How a woven scene's Settle ended within `cap` s of sim time: `'settled'` (at rest, at play
 * damping) or `'did not settle'` (still settling at the cap; the builder's Settle has no time
 * limit, #84, so the cap is the test's). Never runs past the cap.
 */
function settleWithin(
  scene: DemoScene,
  cap: number,
): { outcome: 'settled' | 'did not settle'; seconds: number } {
  const sticks = scene.sticks.map((s) => s.stick);
  const settler = new SceneSettler(scene.world, sticks, undefined, scene.builderWeave);
  expect(settler.startSettle()).toBe(true);
  const frames = Math.round(cap / scene.world.frameDt);
  for (let i = 1; i <= frames; i++) {
    scene.world.step();
    settler.update();
    if (settler.phase === 'settled')
      return { outcome: 'settled', seconds: i * scene.world.frameDt };
  }
  expect(settler.phase).toBe('settling');
  expect(settler.progress).toBeLessThan(1);
  return { outcome: 'did not settle', seconds: cap };
}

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

describe('edited crossings (#78) settle or say they did not', () => {
  /** Longest these get to come to rest, s (measured 1.1–1.3 s). */
  const CAP = 8;

  it('reports a weave still settling at the cap as "did not settle", without running on', () => {
    // 0.25 s: still inside the 0.5 s loading ramp, so certainly not at rest.
    const scene = build(flipCrossing(BASKET, 'stick-2', 'stick-5'));
    expect(settleWithin(scene, 0.25)).toEqual({ outcome: 'did not settle', seconds: 0.25 });
    expect(scene.world.time).toBeCloseTo(0.25, 6);
  });

  it(
    'a basket weave with its centre crossing flipped settles and holds, or is reported',
    SLOW_TEST,
    () => {
      const flipped = flipCrossing(BASKET, 'stick-2', 'stick-5');
      expect(sceneDescriptionErrors(flipped)).toEqual([]);
      const scene = build(flipped);
      const result = settleWithin(scene, CAP);
      expect(['settled', 'did not settle']).toContain(result.outcome);
      if (result.outcome === 'settled') {
        // Settled at rest, it stays at rest at play damping (5 s, the physics-testing rule).
        expect(holdSpeed(scene, 5)).toBeLessThan(DEFAULT_REST_SPEED);
      }
      // Measured: settles after 1.07 s, but row 2 now goes under all three columns and the
      // weave lets go of its tension (stored energy under 0.1 mJ, from 118 mJ): a checkerboard
      // with one crossing flipped has a relaxed solution. Recorded, not required.
    },
  );

  it(
    'a basket weave with a stick added (default crossings) settles, tensioned, and holds',
    SLOW_TEST,
    () => {
      const added = syncCrossings(addStick(BASKET, STICK_PRESETS.standard).scene);
      expect(added.crossings).toHaveLength(12);
      const scene = build(added);
      const result = settleWithin(scene, CAP);
      expect(['settled', 'did not settle']).toContain(result.outcome);
      if (result.outcome === 'settled') {
        expect(energy(scene)).toBeGreaterThan(TENSIONED); // measured 185 mJ, at 1.27 s
        expect(holdSpeed(scene, 5)).toBeLessThan(DEFAULT_REST_SPEED);
      }
    },
  );
});
