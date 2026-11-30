// Woven builder scenes (#14): a scene description with crossings is built as a weave, stress-free
// and held, and the builder's Settle (`SceneSettler` with the weave) loads it, settles it and
// keeps it there; Reset re-applies the loading of whatever state it restores. Headless,
// deterministic stepping (see the `physics-testing` skill).
import { afterEach, describe, expect, it } from 'vitest';
import { BOMB_PRESETS } from './bomb-presets';
import { DemoScene } from './demo-scene';
import {
  addStick,
  isWoven,
  removeStick,
  sceneDescriptionErrors,
  updateStick,
  type SceneDescription,
} from './scene-description';
import { SceneSettler, WEAVE_SETTLE_SECONDS } from './scene-settler';
import { SimController } from './sim-controller';
import { STICK_PRESETS } from './stick-definition';
import { STICK_SIM_TUNING } from './stick-mapping';
import { energyToSim } from './units';

const BASKET = BOMB_PRESETS['basket-weave'].description;
/** The settled basket weave stores ≈ 118 mJ (`bomb-presets.test.ts`). */
const TENSIONED = energyToSim(0.1);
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

const energy = (scene: DemoScene) => scene.weave!.elasticEnergy();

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
    expect(scene.weave).toBeDefined();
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
  it('Settle loads the weave and settles it; it stays tensioned at play damping', SLOW_TEST, () => {
    const scene = build(BASKET);
    const sticks = scene.sticks.map((s) => s.stick);
    const settler = new SceneSettler(scene.world, sticks, undefined, scene.weave);
    expect(settler.startSettle()).toBe(true);
    expect(sticks.every((s) => !s.held)).toBe(true);
    let finished = 0;
    let settledAfter = Number.POSITIVE_INFINITY;
    const frames = Math.round(WEAVE_SETTLE_SECONDS / scene.world.frameDt);
    for (let i = 0; i < frames; i++) {
      scene.world.step();
      if (settler.update()) {
        finished++;
        settledAfter = scene.world.time;
      }
    }
    expect(finished).toBe(1);
    // It ended because the weave came to rest, not because time ran out.
    expect(settledAfter).toBeLessThan(WEAVE_SETTLE_SECONDS);
    expect(settler.phase).toBe('settled');
    expect(scene.weave!.tensioned).toBe(true);
    expect(sticks.every((s) => s.dampingRatio === STICK_SIM_TUNING.playDampingRatio)).toBe(true);

    // Then it holds at play damping (the rest of the 4 s, and 2 s more), tensioned and still.
    const stored = energy(scene);
    expect(stored).toBeGreaterThan(TENSIONED);
    let maxKe = 0;
    for (let i = 0; i < Math.round(2 / scene.world.frameDt); i++) {
      scene.world.step();
      if (i % 24 === 0) maxKe = Math.max(maxKe, ...sticks.map((s) => s.kineticEnergy()));
    }
    expect(maxKe).toBeLessThan(energyToSim(1e-9));
    expect(Math.abs(energy(scene) - stored) / stored).toBeLessThan(0.001);
  });

  it(
    'Reset restores the loading of the state it returns to: built, part-loaded or settled',
    SLOW_TEST,
    () => {
      const scene = build(BASKET);
      const sticks = scene.sticks.map((s) => s.stick);
      const controller = new SimController(scene.world, { paused: true, countContacts: false });
      controllers.push(controller);
      const settler = new SceneSettler(scene.world, sticks, undefined, scene.weave);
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
      expect(scene.weave!.tensioned).toBe(true);
      step(0.5);
      expect(Math.abs(energy(scene) - settledEnergy) / settledEnergy).toBeLessThan(0.001);

      // The initial state: built and held, with the built (bent) rest shapes again.
      controller.clearSavedState();
      expect(controller.reset()).toBe('initial');
      expect(settler.phase).toBe('building');
      expect(sticks.every((s) => s.held)).toBe(true);
      expect(scene.weave!.tensioned).toBe(false);
    },
  );
});
