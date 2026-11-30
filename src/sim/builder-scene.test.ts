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
import { SETTLE_SECONDS, SceneSettler } from './scene-settler';
import { SimController } from './sim-controller';
import { STICK_PRESETS } from './stick-definition';
import { STICK_SIM_TUNING } from './stick-mapping';
import { stepFor } from './testing/helpers';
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
      expect(settler.update()).toBe(false);

      stepFor(scene.world, 0.1);
      expect(centreY(scene, 1)).toBeCloseTo(2, 6); // still held 2 cm up
      expect(settler.startSettle()).toBe(true);
      expect(settler.startSettle()).toBe(false);
      expect(settler.phase).toBe('settling');
      expect(sticks.every((s) => !s.held)).toBe(true);
      expect(sticks.every((s) => s.dampingRatio === STICK_SIM_TUNING.settlingDampingRatio)).toBe(
        true,
      );

      let finished = 0;
      const frames = Math.round(SETTLE_SECONDS / scene.world.frameDt);
      for (let i = 0; i < frames; i++) {
        scene.world.step();
        if (settler.update()) finished++;
      }
      expect(finished).toBe(1);
      expect(settler.phase).toBe('settled');
      expect(settler.progress).toBe(1);
      expect(sticks.every((s) => s.dampingRatio === standard.dampingRatio)).toBe(true);

      // The upper stick fell onto the lower one, which now rests on the ground; both at rest.
      expect(Math.abs(centreY(scene, 0) - 0.1)).toBeLessThan(REST_HEIGHT_TOLERANCE);
      expect(centreY(scene, 1)).toBeCloseTo(0.3, 1);
      const ke = sticks.reduce((sum, s) => sum + s.kineticEnergy(), 0);
      expect(ke).toBeLessThan(REST_KINETIC_ENERGY);
    },
  );

  it('reports progress while settling', () => {
    const scene = build(crossed(true));
    const settler = new SceneSettler(scene.world, [scene.sticks[0]!.stick], 0.5);
    expect(settler.progress).toBe(0);
    settler.startSettle();
    stepFor(scene.world, 0.25);
    expect(settler.progress).toBeCloseTo(0.5, 2);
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
  });

  it('rejects a non-positive settle time', () => {
    const scene = build(EMPTY_SCENE);
    expect(() => new SceneSettler(scene.world, [], 0)).toThrow(RangeError);
  });
});
