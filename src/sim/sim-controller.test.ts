import { afterEach, describe, expect, it } from 'vitest';
import { withTemps } from './jolt-memory';
import { vec3 } from './math';
import { MAX_TIME_SCALE, MIN_TIME_SCALE, SimController, clampTimeScale } from './sim-controller';
import { stepFor } from './testing/helpers';
import { PhysicsWorld, type SimBody } from './world';

const cleanup: { dispose(): void }[] = [];
afterEach(() => {
  for (const item of cleanup.splice(0).reverse()) item.dispose();
});

const SPAWN = vec3(0, 5, 0);
const FRAME = 1 / 240;

function setup(options: ConstructorParameters<typeof SimController>[1] = {}) {
  const world = new PhysicsWorld();
  cleanup.push(world);
  world.addBox({ halfExtents: vec3(50, 1, 50), position: vec3(0, -1, 0), motion: 'static' });
  const box: SimBody = world.addBox({
    halfExtents: vec3(1, 0.5, 1),
    position: SPAWN,
    motion: 'dynamic',
    mass: 0.01,
  });
  const controller = new SimController(world, options);
  cleanup.push(controller);
  return { world, box, controller };
}

describe('SimController playback', () => {
  it('plays by default and steps whole frames for elapsed wall time', () => {
    const { world, controller } = setup();
    expect(controller.playing).toBe(true);
    controller.advance(1 / 60);
    expect(world.frameCount).toBe(4);
  });

  it('ignores wall time while paused and does not owe it after resuming', () => {
    const { world, controller } = setup({ paused: true });
    expect(controller.playing).toBe(false);
    controller.advance(0.2);
    expect(world.frameCount).toBe(0);

    controller.play();
    controller.advance(1 / 60);
    expect(world.frameCount).toBe(4);

    expect(controller.togglePlaying()).toBe(false);
    controller.advance(0.2);
    expect(world.frameCount).toBe(4);
    expect(controller.togglePlaying()).toBe(true);
  });

  it('single-steps exactly one fixed frame, only while paused', () => {
    const { world, box, controller } = setup();
    expect(controller.stepOnce()).toBe(false);
    expect(world.frameCount).toBe(0);

    controller.pause();
    const y0 = box.position().y;
    expect(controller.stepOnce()).toBe(true);
    expect(world.frameCount).toBe(1);
    expect(world.time).toBeCloseTo(FRAME, 12);
    expect(box.position().y).toBeLessThan(y0);
  });

  it('runs slow motion and clamps the time scale to 0.05×–1×', () => {
    const { world, controller } = setup();
    controller.timeScale = 0.5;
    controller.advance(1 / 60); // 1/120 s of sim time
    expect(world.frameCount).toBe(2);

    controller.timeScale = 0.001;
    expect(controller.timeScale).toBe(MIN_TIME_SCALE);
    controller.timeScale = 4;
    expect(controller.timeScale).toBe(MAX_TIME_SCALE);
    expect(() => (controller.timeScale = Number.NaN)).toThrow(RangeError);
    expect(clampTimeScale(0.3)).toBe(0.3);
  });

  it('reports the loop alpha while playing and none while paused (#30)', () => {
    const { controller } = setup();
    controller.advance(FRAME / 2);
    expect(controller.interpolationAlpha).toBeCloseTo(0.5, 9);
    controller.pause();
    expect(controller.interpolationAlpha).toBeUndefined();
    controller.play(); // play() starts accumulating afresh
    expect(controller.interpolationAlpha).toBe(0);
    controller.advance(FRAME / 4);
    controller.reset();
    expect(controller.interpolationAlpha).toBe(0);
  });

  it('clamps a time scale passed to the constructor', () => {
    const { controller } = setup({ loop: { timeScale: 0 } });
    expect(controller.timeScale).toBe(MIN_TIME_SCALE);
  });
});

describe('SimController reset', () => {
  it('resets to the initial state when nothing was saved', () => {
    const { world, box, controller } = setup();
    stepFor(world, 1);
    expect(box.position().y).toBeLessThan(1);

    expect(controller.reset()).toBe('initial');
    expect(world.frameCount).toBe(0);
    expect(box.position()).toEqual(SPAWN);
    expect(box.linearVelocity()).toEqual(vec3(0, 0, 0));
  });

  it('resets to the last saved state, and back to initial once it is cleared', () => {
    const { world, box, controller } = setup();
    stepFor(world, 0.1);
    controller.saveState();
    const savedFrames = world.frameCount;
    const savedPosition = box.position();
    expect(controller.hasSavedState).toBe(true);
    expect(controller.savedTime).toBeCloseTo(savedFrames * FRAME, 12);

    stepFor(world, 0.2);
    controller.saveState(); // replaces the first save
    stepFor(world, 0.2);
    expect(controller.reset()).toBe('saved');
    expect(world.frameCount).toBe(Math.round(0.3 / FRAME));

    controller.clearSavedState();
    expect(controller.hasSavedState).toBe(false);
    expect(controller.savedTime).toBeUndefined();
    expect(controller.reset()).toBe('initial');
    expect(world.frameCount).toBe(0);
    expect(box.position()).not.toEqual(savedPosition);
  });

  it('replays identically after a reset to a saved state', () => {
    const { world, box, controller } = setup();
    stepFor(world, 0.15);
    controller.saveState();
    for (let i = 0; i < 30; i++) controller.advance(1 / 60);
    const first = { p: box.position(), v: box.linearVelocity(), frames: world.frameCount };

    controller.reset();
    for (let i = 0; i < 30; i++) controller.advance(1 / 60);
    expect({ p: box.position(), v: box.linearVelocity(), frames: world.frameCount }).toEqual(first);
  });

  it('keeps play/pause state and time scale, and notifies reset listeners', () => {
    const { world, controller } = setup({ paused: true });
    controller.timeScale = 0.25;
    const seen: string[] = [];
    const unsubscribe = controller.onReset((target) => seen.push(target));

    controller.stepOnce();
    controller.reset();
    controller.saveState();
    controller.reset();
    unsubscribe();
    controller.reset();

    expect(seen).toEqual(['initial', 'saved']);
    expect(controller.playing).toBe(false);
    expect(controller.timeScale).toBe(0.25);
    expect(world.frameCount).toBe(0);
  });

  it('calls save listeners after each saveState until unsubscribed', () => {
    const { world, controller } = setup();
    const saves: number[] = [];
    const unsubscribe = controller.onSave(() => saves.push(controller.savedTime!));
    controller.saveState();
    stepFor(world, 0.1);
    controller.saveState();
    unsubscribe();
    controller.saveState();
    expect(saves).toEqual([0, world.frameDt * Math.round(0.1 / world.frameDt)]);
  });

  it('drops snapshots that no longer fit after a body is added', () => {
    const { world, controller } = setup();
    stepFor(world, 0.1);
    controller.saveState();
    world.addBox({
      halfExtents: vec3(1, 1, 1),
      position: vec3(10, 5, 0),
      motion: 'dynamic',
      mass: 0.01,
    });
    expect(controller.hasSavedState).toBe(false);

    // Neither snapshot fits, so the current state becomes the new initial state.
    const framesAtChange = world.frameCount;
    expect(controller.reset()).toBe('initial');
    expect(world.frameCount).toBe(framesAtChange);

    stepFor(world, 0.1);
    controller.reset();
    expect(world.frameCount).toBe(framesAtChange);
  });
});

describe('SimController stats', () => {
  it('reports time, bodies, contacts and energy', () => {
    const { world, box, controller } = setup();
    let stats = controller.stats();
    expect(stats).toMatchObject({
      time: 0,
      frameCount: 0,
      playing: true,
      timeScale: 1,
      bodyCount: 2,
      contactCount: 0,
      kineticEnergy: 0,
      elasticEnergy: undefined,
      isBehind: false,
    });

    stepFor(world, 0.05); // still falling: lands at ≈ 0.096 s
    stats = controller.stats();
    const v = box.linearVelocity().y;
    expect(stats.kineticEnergy).toBeCloseTo(0.5 * 0.01 * v * v, 6);
    expect(stats.contactCount).toBe(0);

    stepFor(world, 2); // landed and resting
    expect(controller.stats().contactCount).toBe(1);

    controller.elasticEnergySource = () => 42;
    expect(controller.stats().elasticEnergy).toBe(42);
  });

  it('reports sim speed while playing and 0 while paused', () => {
    const { controller } = setup();
    for (let i = 0; i < 40; i++) controller.advance(1 / 60);
    expect(controller.stats().simSpeed).toBeCloseTo(1, 6);
    expect(controller.simSpeed).toBeCloseTo(1, 6);
    controller.pause();
    expect(controller.stats().simSpeed).toBe(0);
    expect(controller.simSpeed).toBe(0);
  });

  it('can run without a contact counter, and switch it on and off', () => {
    const { world, controller } = setup({ countContacts: false });
    expect(controller.countContacts).toBe(false);
    expect(controller.stats().contactCount).toBeUndefined();

    stepFor(world, 1); // resting on the ground
    controller.countContacts = true;
    expect(controller.stats().contactCount).toBeUndefined(); // unknown until the next step
    world.step();
    expect(controller.stats().contactCount).toBe(1);

    controller.countContacts = false;
    world.step();
    expect(controller.stats().contactCount).toBeUndefined();
  });

  it('reports the contact count as unknown after a reset until the next step', () => {
    const { world, controller } = setup({ paused: true });
    stepFor(world, 1);
    expect(controller.stats().contactCount).toBe(1);
    controller.reset(); // back in mid-air
    expect(controller.stats().contactCount).toBeUndefined();
    controller.stepOnce();
    expect(controller.stats().contactCount).toBe(0);
  });

  it('throws after dispose', () => {
    const { controller } = setup();
    controller.dispose();
    controller.dispose();
    expect(() => controller.advance(0.1)).toThrow(/after dispose/);
    expect(() => controller.reset()).toThrow(/after dispose/);
  });
});

describe('SimController stability (#13)', () => {
  /** Steps `frames` frames through the controller (so its stability tracking sees them). */
  const stepFrames = (controller: SimController, frames: number) => {
    for (let i = 0; i < frames; i++) controller.stepOnce();
  };

  it('reports nothing until stability tracking is on', () => {
    const { controller } = setup({ paused: true });
    expect(controller.trackStability).toBe(false);
    expect(controller.stats().stability).toBeUndefined();
    controller.trackStability = true;
    expect(controller.stats().stability).toMatchObject({ settled: false });
    controller.trackStability = false;
    expect(controller.stability()).toBeUndefined();
  });

  it('settles a dropped box and reads its contact; reset starts settling over', () => {
    const { box, controller } = setup({ paused: true, trackStability: true });
    stepFrames(controller, 12); // falling (lands at ≈ 0.096 s)
    expect(controller.stability()).toMatchObject({ settled: false });
    expect(controller.isUnstable(box)).toBe(true);
    stepFrames(controller, 492); // landed, then at rest for well over 0.5 s
    const settled = controller.stability()!;
    expect(settled.settled).toBe(true);
    expect(settled.restingFor).toBeGreaterThan(0.5);
    expect(settled.friction.loadedContacts).toBe(1);
    expect(settled.friction.maxUtilization).toBeLessThan(0.01);
    expect(settled.restSpeed).toBeGreaterThan(0);
    expect(controller.isUnstable(box)).toBe(false);
    // Cached per frame: the same object until the next step.
    expect(controller.stability()).toBe(settled);

    controller.reset();
    expect(controller.stability()!.settled).toBe(false);
  });

  it('flags a box sliding on the ground as unstable, and its contact as at the limit', () => {
    const { world, box, controller } = setup({ paused: true, trackStability: true });
    stepFrames(controller, 240); // resting
    const J = world.jolt;
    const push = new J.Vec3(100, 0, 0); // 1 m/s along the ground
    world.bodyInterface.SetLinearVelocity(box.jolt.GetID(), push);
    J.destroy(push);
    stepFrames(controller, 2);
    const report = controller.stability()!;
    expect(report.settled).toBe(false);
    expect(report.friction.nearSlipping).toBe(1);
    expect(controller.isUnstable(box)).toBe(true);
  });
});

describe('SimController pose version (#58)', () => {
  it('bumps while the box falls, then stands still once it rests, while still playing', () => {
    const { world, controller } = setup();
    const first = controller.poseVersion;
    controller.advance(1 / 60);
    expect(controller.posesMoving).toBe(true);
    expect(controller.poseVersion).toBeGreaterThan(first);

    // Falls 4 cm and settles on the ground.
    for (let i = 0; i < 180 && !(world.time > 2.5); i++) controller.advance(1 / 60);
    expect(controller.playing).toBe(true);
    const resting = controller.poseVersion;
    for (let i = 0; i < 30; i++) {
      controller.advance(1 / 60);
      expect(controller.posesMoving).toBe(false);
    }
    expect(controller.poseVersion).toBe(resting);
  });

  it('checks at most once per simulated frame', () => {
    const { controller } = setup({ paused: true });
    const version = controller.poseVersion;
    expect(controller.posesMoving).toBe(true); // the first look always bumps
    expect(controller.poseVersion).toBe(version);
    expect(controller.posesMoving).toBe(true); // still the same frame: not looked at again
    controller.stepOnce();
    expect(controller.poseVersion).toBe(version + 1);
  });

  it('looks again after a reset, even to the frame it last looked at', () => {
    const { world, box, controller } = setup({ paused: true });
    controller.stepOnce();
    // Saved one frame in, with the box moved 1 cm aside (a save does not step).
    const teleport = (x: number) =>
      withTemps(world.jolt, (t) =>
        world.bodyInterface.SetPosition(
          box.jolt.GetID(),
          t.rvec3(vec3(x, box.position().y, 0)),
          world.jolt.EActivation_Activate,
        ),
      );
    teleport(1);
    controller.saveState();
    teleport(0);
    const version = controller.poseVersion; // looked at frame 1, box at x = 0
    expect(controller.reset()).toBe('saved'); // frame 1 again, box at x = 1
    expect(world.frameCount).toBe(1);
    expect(controller.poseVersion).toBe(version + 1);
    expect(controller.posesMoving).toBe(true);
    // The same frame, looked at already: no second bump.
    expect(controller.poseVersion).toBe(version + 1);
  });
});
