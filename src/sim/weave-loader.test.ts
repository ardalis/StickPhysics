// The woven bomb scene (#15): `WeaveLoader` loads it live, arms it at play damping, saves the armed
// state, and keeps its own state (the tension ramp, damping) in step with Save state and Reset.
// Since #84 it runs on #67's `SceneSettler`, so loading is bounded: a bomb still moving when time
// runs out ends `unsettled`, announced, at play damping and with nothing saved.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DemoScene } from './demo-scene';
import { addGround } from './ground';
import type { SettleOutcome } from './scene-settler';
import { SimController } from './sim-controller';
import { DEFAULT_STICK } from './stick-definition';
import { STICK_SIM_TUNING } from './stick-mapping';
import { relativeError } from './testing/helpers';
import { energyToSim } from './units';
import { BASKET_WEAVE, buildWeave } from './weave';
import {
  RELAXED_ENERGY,
  WEAVE_LOAD_MAX_SECONDS,
  WEAVE_TENSION_SECONDS,
  WeaveLoader,
} from './weave-loader';
import { PhysicsWorld } from './world';

/** The bomb arms within this long, s of sim time (measured 3.3 s; 2.7–3.7 s perturbed, #84). */
const MAX_ARM_TIME = 6;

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
      // Bounded: it gives up (and the Explosion panel says so) after this long.
      expect(fresh.weave!.maxSeconds).toBe(WEAVE_LOAD_MAX_SECONDS);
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
    // It arms after the frame on which the weave is at rest, and saves that frame.
    expect(controller.savedTime).toBeCloseTo(armedAt, 9);
    expect(scene.weave!.outcome?.settled).toBe(true);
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
    expect(scene.weave!.phase).toBe('loading');
    expect(scene.weave!.capture()).toEqual({
      phase: 'settling',
      settleStart: 0,
      tensionElapsed: savedElapsed,
    });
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

describe('a woven bomb that does not come to rest in time', () => {
  // A rest speed no weave reaches, and a short cap: what any bomb that keeps moving would do.
  const MAX_SECONDS = 1.5;

  it('ends unsettled, says so once, saves nothing, and is at play damping', () => {
    const world = new PhysicsWorld();
    addGround(world);
    const weave = buildWeave(world, BASKET_WEAVE, {
      sim: { dampingRatio: STICK_SIM_TUNING.settlingDampingRatio },
    });
    const loader = new WeaveLoader(world, weave, {
      playDampingRatio: DEFAULT_STICK.dampingRatio,
      equilibrium: { restSpeed: 1e-9 },
      maxSeconds: MAX_SECONDS,
    });
    const controller = new SimController(world, { paused: true, countContacts: false });
    try {
      loader.bind(controller);
      const finished: SettleOutcome[] = [];
      let armedCalls = 0;
      loader.onFinish((o) => finished.push(o));
      loader.onArmed(() => armedCalls++);
      expect(loader.maxSeconds).toBe(MAX_SECONDS);
      const frames = Math.round((MAX_SECONDS + 1) / world.frameDt);
      for (let i = 0; i < frames && loader.phase === 'loading'; i++) controller.stepOnce();

      expect(loader.phase).toBe('unsettled');
      expect(loader.armed).toBe(false);
      expect(finished).toHaveLength(1);
      expect(finished[0]!.settled).toBe(false);
      expect(finished[0]!.seconds).toBeGreaterThanOrEqual(MAX_SECONDS);
      expect(finished[0]!.seconds).toBeLessThan(MAX_SECONDS + 2 * world.frameDt);
      expect(armedCalls).toBe(0);
      expect(controller.hasSavedState).toBe(false);
      expect(weave.tensioned).toBe(true);
      for (const s of weave.sticks) expect(s.dampingRatio).toBe(DEFAULT_STICK.dampingRatio);

      // Reset loads it again from the start.
      expect(controller.reset()).toBe('initial');
      expect(loader.phase).toBe('loading');
      for (const s of weave.sticks) {
        expect(s.dampingRatio).toBe(STICK_SIM_TUNING.settlingDampingRatio);
      }
    } finally {
      controller.dispose();
      loader.dispose();
      world.dispose();
    }
  }, 120_000);
});

describe('a woven bomb whose sticks slip apart while loading (#143)', () => {
  // The Arrowhead at Moon gravity comes to rest at about 4.3 s storing nothing (measured).
  it('ends relaxed, not armed: says so once, saves nothing, and Reset loads it again', () => {
    const scene = new DemoScene({ preset: 'arrowhead', gravitySI: 1.62 });
    const controller = new SimController(scene.world, { paused: true, countContacts: false });
    const loader = scene.weave!;
    try {
      loader.bind(controller);
      const finished: SettleOutcome[] = [];
      let armedCalls = 0;
      loader.onFinish((o) => finished.push(o));
      loader.onArmed(() => armedCalls++);
      const frames = Math.round(WEAVE_LOAD_MAX_SECONDS / scene.world.frameDt) + 10;
      for (let i = 0; i < frames && loader.phase === 'loading'; i++) controller.stepOnce();

      expect(loader.phase).toBe('relaxed');
      expect(loader.armed).toBe(false);
      expect(loader.weave.elasticEnergy()).toBeLessThan(RELAXED_ENERGY);
      expect(finished).toHaveLength(1);
      expect(finished[0]).toMatchObject({ settled: false, relaxed: true });
      expect(finished[0]!.seconds).toBeLessThan(WEAVE_LOAD_MAX_SECONDS); // it came to rest
      expect(loader.outcome).toEqual(finished[0]);
      expect(armedCalls).toBe(0);
      expect(controller.hasSavedState).toBe(false);
      for (const s of loader.weave.sticks) expect(s.dampingRatio).toBe(DEFAULT_STICK.dampingRatio);

      // A state captured now and restored over the relaxed weave is still relaxed, not armed.
      loader.restore(loader.capture());
      expect(loader.phase).toBe('relaxed');

      expect(controller.reset()).toBe('initial');
      expect(loader.phase).toBe('loading');
      expect(loader.outcome).toBeUndefined();
    } finally {
      controller.dispose();
      scene.dispose();
    }
  }, 120_000);

  it('a loaded bomb stores far more than the relaxed floor', () => {
    // The armed basket weave from `beforeAll` (about 118 mJ): the floor is far below any that holds.
    expect(scene.weave!.phase).toBe('armed');
    expect(elastic()).toBeGreaterThan(20 * RELAXED_ENERGY);
  });
});
