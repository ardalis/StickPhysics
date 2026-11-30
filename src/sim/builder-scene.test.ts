// The builder scene (#12): `DemoScene`'s `'builder'` preset built from a scene description, and
// Settle (`SceneSettler`). Headless, deterministic stepping (see the `physics-testing` skill).
import { afterEach, describe, expect, it } from 'vitest';
import { DemoScene } from './demo-scene';
import { rotateVec3, vec3 } from './math';
import {
  EMPTY_SCENE,
  addStick,
  minimumHeight,
  stickRotation,
  updateStick,
  type SceneDescription,
} from './scene-description';
import { DEFAULT_REST_SPEED, DEFAULT_SETTLE_TIME } from './equilibrium';
import {
  MAX_SETTLE_SECONDS,
  MIN_SETTLE_SECONDS,
  SceneSettler,
  settleUntilEquilibrium,
  type SettleOutcome,
} from './scene-settler';
import { SimController } from './sim-controller';
import { STICK_PRESETS } from './stick-definition';
import { STICK_SIM_TUNING } from './stick-mapping';
import { crowdedWeaveTurned } from './testing/crowded-weave';
import { stepFor } from './testing/helpers';
import { applyForce } from './testing/stick-fixtures';
import { GRAVITY_SIM } from './units';
import { DEFAULT_PHYSICS_SETTINGS } from './world';

// Held sticks are kinematic at rest: nothing may move them (float noise only).
const HELD_DRIFT = 1e-6;
// Resting contacts sit within the penetration slop (0.01 cm), ADR 001.
const REST_HEIGHT_TOLERANCE = 2 * DEFAULT_PHYSICS_SETTINGS.penetrationSlop;
// "Come to rest" after Settle: kinetic energy below 1e-6 J (sim energy unit 1e-4 J).
const REST_KINETIC_ENERGY = 1e-2;
// These tests step a second or more of sim time with several nine-segment sticks.
const SLOW_TEST = { timeout: 60_000 };

const standard = STICK_PRESETS.standard;
/** The shaken-stick test's time limit, s of sim time. */
const SHAKEN_LIMIT = 4;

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

/** Two crossed sticks: stick-1 on the ground along x, stick-2 2 cm above it along z. */
function crossed(heldAbove: boolean): SceneDescription {
  let d = addStick(EMPTY_SCENE, standard).scene;
  d = addStick(d, standard, {
    x: 0,
    z: 0,
    height: 2,
    yaw: Math.PI / 2,
    tilt: 0,
  }).scene;
  return updateStick(d, 'stick-2', { held: heldAbove });
}

const centreY = (scene: DemoScene, i: number) => scene.sticks[i]!.stick.centerOfMass().y;

describe("DemoScene 'builder' preset", () => {
  it('builds nothing but the ground from an empty description', () => {
    const scene = build(EMPTY_SCENE);
    expect(scene.sticks).toEqual([]);
    expect(scene.bodies).toEqual([]);
    expect(scene.world.bodyCount).toBe(1);
  });

  it('places each stick at its pose, named by id, held as described', () => {
    let d = addStick(EMPTY_SCENE, standard).scene;
    const tilt = 0.3;
    d = addStick(d, STICK_PRESETS.jumbo, {
      x: 3,
      z: -4,
      height: minimumHeight(STICK_PRESETS.jumbo, tilt) + 1,
      yaw: 0.7,
      tilt,
    }).scene;
    d = updateStick(d, 'stick-1', { held: false });
    const scene = build(d);

    expect(scene.sticks.map((s) => s.name)).toEqual(['stick-1', 'stick-2']);
    expect(scene.sticks.map((s) => s.stick.held)).toEqual([false, true]);
    expect(scene.bodies[0]!.name).toBe('stick-1/segment-0');
    const pose = d.sticks[1]!.pose;
    const centre = scene.sticks[1]!.stick.centerOfMass();
    expect(centre.x).toBeCloseTo(pose.x, 5);
    expect(centre.y).toBeCloseTo(pose.height, 5);
    expect(centre.z).toBeCloseTo(pose.z, 5);
    // The last segment sits along the posed stick axis.
    const stick = scene.sticks[1]!.stick;
    const axis = rotateVec3(stickRotation(pose), vec3(1, 0, 0));
    const last = stick.segments.at(-1)!.position();
    const along = (stick.params.length - stick.params.segmentLength) / 2;
    expect(last.x).toBeCloseTo(pose.x + axis.x * along, 4);
    expect(last.y).toBeCloseTo(pose.height + axis.y * along, 4);
    expect(last.z).toBeCloseTo(pose.z + axis.z * along, 4);
  });

  it('rejects an invalid description', () => {
    const d = updateStick(addStick(EMPTY_SCENE, standard).scene, 'stick-1', {
      pose: { height: -1 },
    });
    expect(() => build(d)).toThrow(/inside the ground/);
  });

  it('held sticks stay put; a released stick drops onto the held one below it', () => {
    const scene = build(crossed(false));
    const lowStart = centreY(scene, 0);
    stepFor(scene.world, 0.3);
    expect(Math.abs(centreY(scene, 0) - lowStart)).toBeLessThan(HELD_DRIFT);
    // Resting across the held stick: one thickness (0.2 cm) above its centre.
    expect(centreY(scene, 1)).toBeCloseTo(lowStart + 0.2, 1);
  });
  it(
    'turning a woven stick across two others never builds a world that blows up (#119)',
    SLOW_TEST,
    () => {
      // Before #119, stick 4 at 24–29° planned the weave at ~1e49 cm and the first step threw a
      // NonFiniteBodyStateError, which ended the page. Now each turn either builds and steps or is
      // refused at build time (the builder then takes the edit back).
      let refused = 0;
      for (let degrees = 0; degrees <= 60; degrees += 3) {
        const description = crowdedWeaveTurned(degrees);
        let scene: DemoScene;
        try {
          scene = new DemoScene({ preset: 'builder', description });
        } catch (error) {
          expect(error, `${degrees}°`).toBeInstanceOf(RangeError);
          refused++;
          continue;
        }
        // One world at a time: twenty live ones exhaust Jolt's heap.
        try {
          for (let i = 0; i < 3; i++) scene.world.step();
          for (const { stick } of scene.sticks) {
            const c = stick.centerOfMass();
            expect([c.x, c.y, c.z].every(Number.isFinite), `${degrees}°`).toBe(true);
            expect(Math.abs(c.y), `${degrees}°`).toBeLessThan(10);
          }
        } finally {
          scene.dispose();
        }
      }
      expect(refused).toBeGreaterThan(0);
    },
  );
});

describe('SceneSettler', () => {
  it(
    'Settle releases every stick under settling damping, then returns to play damping',
    SLOW_TEST,
    () => {
      const scene = build(crossed(true));
      const sticks = scene.sticks.map((s) => s.stick);
      const settler = new SceneSettler(scene.world, sticks);
      expect(settler.phase).toBe('building');
      expect(settler.update()).toBeUndefined();

      stepFor(scene.world, 0.1);
      expect(centreY(scene, 1)).toBeCloseTo(2, 6); // still held 2 cm up
      expect(settler.startSettle()).toBe(true);
      expect(settler.startSettle()).toBe(false);
      expect(settler.phase).toBe('settling');
      expect(sticks.every((s) => !s.held)).toBe(true);
      expect(sticks.every((s) => s.dampingRatio === STICK_SIM_TUNING.settlingDampingRatio)).toBe(
        true,
      );

      // Runs until the detector reports rest (#67), not for a fixed time.
      const outcomes: SettleOutcome[] = [];
      const start = scene.world.time;
      while (settler.phase === 'settling') {
        scene.world.step();
        const outcome = settler.update();
        if (outcome) outcomes.push(outcome);
      }
      expect(outcomes).toHaveLength(1);
      const outcome = outcomes[0]!;
      expect(outcome.settled).toBe(true);
      expect(settler.phase).toBe('settled');
      expect(settler.outcome).toEqual(outcome);
      expect(settler.update()).toBeUndefined();
      expect(outcome.seconds).toBeCloseTo(scene.world.time - start, 9);
      // The drop takes 0.06 s, then everything must rest for DEFAULT_SETTLE_TIME (0.5 s).
      expect(outcome.seconds).toBeGreaterThanOrEqual(
        Math.max(MIN_SETTLE_SECONDS, DEFAULT_SETTLE_TIME),
      );
      expect(outcome.seconds).toBeLessThan(MAX_SETTLE_SECONDS / 2);
      expect(outcome.maxSpeed).toBeLessThan(DEFAULT_REST_SPEED);
      expect(sticks.every((s) => s.dampingRatio === standard.dampingRatio)).toBe(true);

      // The upper stick fell onto the lower one, which now rests on the ground; both at rest.
      expect(Math.abs(centreY(scene, 0) - 0.1)).toBeLessThan(REST_HEIGHT_TOLERANCE);
      expect(centreY(scene, 1)).toBeCloseTo(0.3, 1);
      const ke = sticks.reduce((sum, s) => sum + s.kineticEnergy(), 0);
      expect(ke).toBeLessThan(REST_KINETIC_ENERGY);
    },
  );

  it('reports how long it has been settling', () => {
    const scene = build(crossed(true));
    const settler = new SceneSettler(scene.world, [scene.sticks[0]!.stick]);
    expect(settler.elapsed).toBe(0);
    settler.startSettle();
    stepFor(scene.world, 0.25);
    expect(settler.elapsed).toBeCloseTo(0.25, 9);
  });

  it('does not end before the minimum time, even when nothing moves', () => {
    // One stick already resting on the ground: at rest from the first frame.
    const scene = build(addStick(EMPTY_SCENE, standard).scene);
    const settler = new SceneSettler(scene.world, [scene.sticks[0]!.stick], { minSeconds: 1 });
    const outcome = settleUntilEquilibrium(settler);
    expect(outcome.settled).toBe(true);
    expect(outcome.seconds).toBeGreaterThanOrEqual(1);
    expect(outcome.seconds).toBeLessThan(1 + 2 * scene.world.frameDt);
  });

  it('ends on the frame it settles, however rarely update() is called', () => {
    const scene = build(addStick(EMPTY_SCENE, standard).scene);
    const settler = new SceneSettler(scene.world, [scene.sticks[0]!.stick]);
    settler.startSettle();
    // As the UI: several frames stepped per poll (here 0.25 s at a time).
    stepFor(scene.world, 1);
    expect(settler.phase).toBe('settled'); // before anyone polled
    const outcome = settler.update()!;
    expect(outcome.settled).toBe(true);
    // At rest from the start: it ends after the 0.5 s hold, on that frame, not at the poll (1 s).
    expect(outcome.seconds).toBeLessThan(MIN_SETTLE_SECONDS + 2 * scene.world.frameDt);
    expect(settler.update()).toBeUndefined();
  });

  it('a state restored near the time limit still gets a full hold to prove it is at rest', () => {
    // A resting stick that may not end before 0.9 s, with the limit at 1 s: saved at 0.8 s, then
    // restored, it needs 0.5 s of rest again. Timed from the start it would run out at 1 s.
    const scene = build(addStick(EMPTY_SCENE, standard).scene);
    const controller = new SimController(scene.world, { paused: true, countContacts: false });
    controllers.push(controller);
    const settler = new SceneSettler(scene.world, [scene.sticks[0]!.stick], {
      minSeconds: 0.9,
      maxSeconds: 1,
    });
    settler.bind(controller);
    settler.startSettle();
    stepFor(scene.world, 0.8);
    controller.saveState();
    stepFor(scene.world, 0.2);
    expect(settler.update()?.settled).toBe(true);
    expect(controller.reset()).toBe('saved');
    expect(settler.phase).toBe('settling');
    const outcome = settleUntilEquilibrium(settler);
    expect(outcome.settled).toBe(true);
    expect(outcome.seconds).toBeCloseTo(0.8 + DEFAULT_SETTLE_TIME, 2);
  });

  it('stops sampling once unbound (the builder rebuilt the scene)', () => {
    const scene = build(addStick(EMPTY_SCENE, standard).scene);
    const controller = new SimController(scene.world, { paused: true, countContacts: false });
    controllers.push(controller);
    const settler = new SceneSettler(scene.world, [scene.sticks[0]!.stick]);
    const unbind = settler.bind(controller);
    settler.startSettle();
    unbind();
    stepFor(scene.world, 1);
    expect(settler.phase).toBe('settling');
    expect(settler.update()).toBeUndefined();
  });

  it(
    'gives up after the maximum time when a stick never comes to rest, and saves nothing',
    SLOW_TEST,
    () => {
      // The lower stick is shaken along x at 2 Hz by a force of twice its weight, well past
      // friction (μs ≤ 0.4): it slides to and fro for ever, as an unstable layout keeps moving.
      const scene = build(crossed(true));
      const sticks = scene.sticks.map((s) => s.stick);
      const stops = sticks[0]!.segments.map((body) => {
        const amplitude = (2 * GRAVITY_SIM) / body.jolt.GetMotionProperties().GetInverseMass();
        return applyForce(scene.world, body, (t) =>
          vec3(amplitude * Math.sin(4 * Math.PI * t), 0, 0),
        );
      });
      const controller = new SimController(scene.world, { paused: true, countContacts: false });
      controllers.push(controller);
      // A shorter limit than MAX_SETTLE_SECONDS (20 s) keeps the test quick; the default is
      // checked below.
      const settler = new SceneSettler(scene.world, sticks, { maxSeconds: SHAKEN_LIMIT });
      expect(new SceneSettler(scene.world, sticks).maxSeconds).toBe(MAX_SETTLE_SECONDS);
      settler.bind(controller);
      let saves = 0;
      controller.onSave(() => saves++);

      const outcome = settleUntilEquilibrium(settler);
      for (const stop of stops) stop();
      expect(outcome.settled).toBe(false);
      expect(outcome.seconds).toBeCloseTo(SHAKEN_LIMIT, 6);
      expect(settler.phase).toBe('unsettled');
      expect(settler.outcome).toEqual(outcome);
      // It names a moving stick (the shaken one, or the one riding on it), well over rest speed.
      expect(outcome.fastestStick).toBeDefined();
      expect(outcome.maxSpeed).toBeGreaterThan(10 * DEFAULT_REST_SPEED);
      // Left released at play damping, nothing saved: Reset goes back to the held build.
      expect(sticks.every((s) => !s.held && s.dampingRatio === standard.dampingRatio)).toBe(true);
      expect(saves).toBe(0);
      expect(controller.hasSavedState).toBe(false);
      expect(controller.reset()).toBe('initial');
      expect(settler.phase).toBe('building');
      expect(sticks[1]!.held).toBe(true);
    },
  );

  it('the helper settles a built scene, and refuses one already settled', SLOW_TEST, () => {
    const scene = build(crossed(true));
    const settler = new SceneSettler(
      scene.world,
      scene.sticks.map((s) => s.stick),
    );
    const outcome = settleUntilEquilibrium(settler);
    expect(outcome.settled).toBe(true);
    expect(settler.phase).toBe('settled');
    expect(centreY(scene, 1)).toBeCloseTo(0.3, 1);
    expect(() => settleUntilEquilibrium(settler)).toThrow(/already settled/);
  });

  it('after Reset, re-applies the holds and damping of the state it returned to', () => {
    const scene = build(crossed(true));
    const sticks = scene.sticks.map((s) => s.stick);
    const controller = new SimController(scene.world, { paused: true, countContacts: false });
    controllers.push(controller);
    const settler = new SceneSettler(scene.world, sticks);
    settler.bind(controller);

    settler.startSettle();
    for (let i = 0; i < 20; i++) controller.stepOnce();

    // Nothing saved: back to the start: held again, play damping, phase building.
    expect(controller.reset()).toBe('initial');
    expect(settler.phase).toBe('building');
    expect(sticks.every((s) => s.held)).toBe(true);
    stepFor(scene.world, 0.1);
    expect(centreY(scene, 1)).toBeCloseTo(2, 6);

    // A save while settling restores settling, with its original start time.
    settler.startSettle();
    const start = scene.world.time;
    for (let i = 0; i < 10; i++) controller.stepOnce();
    controller.saveState();
    for (let i = 0; i < 10; i++) controller.stepOnce();
    expect(controller.reset()).toBe('saved');
    expect(settler.capture()).toEqual({ phase: 'settling', settleStart: start });
    expect(sticks.every((s) => !s.held)).toBe(true);
    expect(sticks.every((s) => s.dampingRatio === STICK_SIM_TUNING.settlingDampingRatio)).toBe(
      true,
    );
    // Restored mid-settle, it carries on to rest, timed from the original start.
    let outcome: SettleOutcome | undefined;
    while (!(outcome = settler.update())) controller.stepOnce();
    expect(outcome.settled).toBe(true);
    expect(outcome.seconds).toBeCloseTo(scene.world.time - start, 9);
  });

  it('rejects invalid settle times', () => {
    const scene = build(EMPTY_SCENE);
    const make = (options: { minSeconds?: number; maxSeconds?: number }) => () =>
      new SceneSettler(scene.world, [], options);
    expect(make({ minSeconds: 0 })).toThrow(RangeError);
    expect(make({ minSeconds: Number.NaN })).toThrow(RangeError);
    expect(make({ minSeconds: 2, maxSeconds: 1 })).toThrow(RangeError);
    expect(make({ maxSeconds: Infinity })).toThrow(RangeError);
  });
});
