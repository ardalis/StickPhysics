// The woven bomb scene (#15): `WeaveLoader` loads it live, arms it at play damping, saves the armed
// state, and keeps its own state (the tension ramp, damping) in step with Save state and Reset.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DemoScene } from './demo-scene';
import { SimController } from './sim-controller';
import { DEFAULT_STICK } from './stick-definition';
import { STICK_SIM_TUNING } from './stick-mapping';
import { relativeError } from './testing/helpers';
import { energyToSim } from './units';
import { WEAVE_TENSION_SECONDS } from './weave-loader';

/** The bomb arms within this long, s of sim time (measured ≈ 1.9 s). */
const MAX_ARM_TIME = 4;

let scene: DemoScene;
let controller: SimController;
let armedAt: number;

const ratios = () => scene.sticks.map((s) => s.stick.dampingRatio);
const elastic = () => scene.sticks.reduce((sum, s) => sum + s.stick.elasticEnergy(), 0);

beforeAll(() => {
  scene = new DemoScene({ preset: 'basket-weave' });
  controller = new SimController(scene.world, { paused: true, countContacts: false });
  scene.weave!.bind(controller);
  const frames = Math.round(MAX_ARM_TIME / scene.world.frameDt);
  for (let i = 0; i < frames && !scene.weave!.armed; i++) controller.stepOnce();
  armedAt = scene.weave!.armed ? scene.world.time : Number.POSITIVE_INFINITY;
}, 120_000);

afterAll(() => {
  controller?.dispose();
  scene?.dispose();
});

describe('the basket-weave scene', () => {
  it('is six woven sticks, loading at the settling damping ratio', () => {
    const fresh = new DemoScene({ preset: 'basket-weave' });
    try {
      expect(fresh.sticks.map((s) => s.name)).toEqual([
        'row-1',
        'row-2',
        'row-3',
        'column-1',
        'column-2',
        'column-3',
      ]);
      expect(fresh.weave!.phase).toBe('loading');
      for (const s of fresh.sticks) {
        expect(s.stick.dampingRatio).toBe(STICK_SIM_TUNING.settlingDampingRatio);
      }
      expect(fresh.bodies).toHaveLength(54);
    } finally {
      fresh.dispose();
    }
  });

  it('arms once tensioned and at rest, at play damping, and saves that state', () => {
    expect(armedAt).toBeLessThan(MAX_ARM_TIME);
    expect(armedAt).toBeGreaterThan(WEAVE_TENSION_SECONDS);
    for (const r of ratios()) expect(r).toBe(DEFAULT_STICK.dampingRatio);
    expect(elastic()).toBeGreaterThan(energyToSim(0.1));
    expect(controller.hasSavedState).toBe(true);
    // It arms at the start of a frame, before that frame steps: the save is the frame before.
    expect(controller.savedTime).toBeCloseTo(armedAt - scene.world.frameDt, 9);
  });

  it('resets to the armed bomb, still at play damping', () => {
    const stored = elastic();
    for (let i = 0; i < 24; i++) controller.stepOnce();
    expect(controller.reset()).toBe('saved');
    expect(scene.weave!.phase).toBe('armed');
    for (const r of ratios()) expect(r).toBe(DEFAULT_STICK.dampingRatio);
    expect(relativeError(elastic(), stored)).toBeLessThan(1e-4); // one frame apart, at rest
  });

  it('resumes loading where a state saved while loading left off', () => {
    controller.clearSavedState();
    expect(controller.reset()).toBe('initial');
    expect(scene.weave!.phase).toBe('loading');
    for (const r of ratios()) expect(r).toBe(STICK_SIM_TUNING.settlingDampingRatio);
    for (let i = 0; i < 48; i++) controller.stepOnce(); // 0.2 s into the ramp
    controller.saveState();
    const savedElapsed = scene.weave!.weave.tensionElapsed;
    expect(savedElapsed).toBeCloseTo(0.2, 6);
    for (let i = 0; i < 48; i++) controller.stepOnce();
    const uninterrupted = elastic();
    expect(controller.reset()).toBe('saved');
    expect(scene.weave!.capture()).toEqual({ phase: 'loading', elapsed: savedElapsed });
    // The resumed ramp replays the uninterrupted run exactly (restores are bit-exact).
    for (let i = 0; i < 48; i++) controller.stepOnce();
    expect(elastic()).toBe(uninterrupted);
    // And it still arms from there.
    for (let i = 0; i < Math.round(MAX_ARM_TIME / scene.world.frameDt); i++) {
      controller.stepOnce();
      if (scene.weave!.armed) break;
    }
    expect(scene.weave!.armed).toBe(true);
  }, 120_000);
});
