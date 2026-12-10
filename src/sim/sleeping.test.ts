// Jolt sleeping (#133, ADR 008): the switch and thresholds in `PhysicsSettings`, and the ways a
// world wakes its bodies. Sleeping ships off: the skipped-rotation pass (#34) resets Jolt's sleep
// timer, so no body falls asleep while it runs (`npm run bench:sleep` measures what sleeping
// would save without it). Headless; sim units (cm, s).
import { afterEach, describe, expect, it } from 'vitest';
import { addGround } from './ground';
import { withTemps } from './jolt-memory';
import { vec3 } from './math';
import { createStick } from './stick-body';
import { STICK_PRESETS } from './stick-definition';
import { stepFor } from './testing/helpers';
import { lengthToSim } from './units';
import { BODY_DEFAULTS, DEFAULT_PHYSICS_SETTINGS, PhysicsWorld, type WorldOptions } from './world';

const worlds: PhysicsWorld[] = [];
afterEach(() => {
  for (const w of worlds.splice(0)) w.dispose();
});

function createWorld(options: WorldOptions = {}): PhysicsWorld {
  const world = new PhysicsWorld(options);
  worlds.push(world);
  return world;
}

/** A standard stick lying on the ground, 0.1 mm above it. */
function stickOnGround(world: PhysicsWorld) {
  addGround(world);
  const halfThickness = lengthToSim(STICK_PRESETS.standard.thicknessMm / 1000) / 2;
  return createStick(world, STICK_PRESETS.standard, {
    position: vec3(0, halfThickness + 0.01, 0),
  });
}

/** Puts every dynamic body to sleep through Jolt, as its sleep test would. */
function putToSleep(world: PhysicsWorld): void {
  for (const body of world.allBodies()) {
    if (body.jolt.IsDynamic()) world.bodyInterface.DeactivateBody(body.jolt.GetID());
  }
}

const dynamicCount = (world: PhysicsWorld) =>
  world.allBodies().filter((b) => b.jolt.IsDynamic()).length;

describe('sleep settings', () => {
  it('ship off: no body may sleep (ADR 008)', () => {
    expect(DEFAULT_PHYSICS_SETTINGS.allowSleeping).toBe(false);
    expect(BODY_DEFAULTS.allowSleeping).toBe(false);
    const world = createWorld();
    const stick = stickOnGround(world);
    expect(world.system.GetPhysicsSettings().mAllowSleeping).toBe(false);
    expect(stick.segments.every((s) => !s.jolt.GetAllowSleeping())).toBe(true);
  });

  it('passes the cm-scaled thresholds to Jolt, and the switch to every body, old and new', () => {
    const world = createWorld({
      physicsSettings: { pointVelocitySleepThreshold: 0.02, timeBeforeSleep: 0.25 },
    });
    const before = stickOnGround(world);
    world.setPhysicsSettings({ allowSleeping: true });
    const after = createStick(world, STICK_PRESETS.standard, { position: vec3(0, 5, 0) });

    const ps = world.system.GetPhysicsSettings();
    expect(ps.mAllowSleeping).toBe(true);
    // Jolt reads this in "units per second": cm/s here, so 0.02 means 0.2 mm/s.
    expect(ps.mPointVelocitySleepThreshold).toBeCloseTo(0.02, 6);
    expect(ps.mTimeBeforeSleep).toBeCloseTo(0.25, 6);
    for (const s of [...before.segments, ...after.segments]) {
      expect(s.jolt.GetAllowSleeping()).toBe(true);
    }

    world.setPhysicsSettings({ allowSleeping: false });
    expect(before.segments.every((s) => !s.jolt.GetAllowSleeping())).toBe(true);
  });

  it('never touches a static body (the ground has no motion properties)', () => {
    const world = createWorld();
    const ground = addGround(world);
    world.setPhysicsSettings({ allowSleeping: true });
    world.setPhysicsSettings({ allowSleeping: false });
    world.wakeAll();
    expect(ground.jolt.IsStatic()).toBe(true);
    expect(ground.jolt.IsActive()).toBe(false);
  });

  it('the default threshold (0.01 cm/s) lies between the jitter floor and the rest speed', () => {
    // 6e-4 cm/s is a resting stick's jitter (`equilibrium.ts`); 0.05 cm/s is the rest speed the
    // stability and hold tests judge creep by. Sleeping must not hide creep those tests look for.
    expect(DEFAULT_PHYSICS_SETTINGS.pointVelocitySleepThreshold).toBeGreaterThan(6e-4 * 10);
    expect(DEFAULT_PHYSICS_SETTINGS.pointVelocitySleepThreshold).toBeLessThan(0.05 / 2);
  });
});

describe('sleeping with the skipped-rotation pass (#34)', () => {
  /** Awake and dynamic bodies after a stick has lain at rest for 2 s, 4× the time before sleep. */
  function awakeAfterRest(withPass: boolean, threshold: number): [number, number] {
    const world = createWorld({
      physicsSettings: { allowSleeping: true, pointVelocitySleepThreshold: threshold },
    });
    if (!withPass) {
      // The private pass replaced by a no-op, as `npm run bench:sleep` measures the upper bound.
      (world as unknown as { integrateSkippedRotations: () => void }).integrateSkippedRotations =
        () => {};
    }
    stickOnGround(world);
    stepFor(world, 2);
    return [world.activeBodyCount, dynamicCount(world)];
  }

  it('without the pass, a stick at rest falls asleep at the default threshold', () => {
    // The control for the next test: the settings do reach Jolt, and a resting stick does sleep.
    const [awake] = awakeAfterRest(false, DEFAULT_PHYSICS_SETTINGS.pointVelocitySleepThreshold);
    expect(awake).toBe(0);
  });

  it('with the pass, a stick at rest never falls asleep, even at 3 cm/s', () => {
    // The pass sets slowly turning bodies' rotations through `BodyInterface.SetRotation`, which
    // resets Jolt's sleep timer. This is what blocks sleeping (ADR 008): if it starts failing, the
    // pass no longer keeps bodies awake, and ADR 008's decision should be revisited.
    const [awake, all] = awakeAfterRest(true, 3);
    expect(all).toBeGreaterThan(0);
    expect(awake).toBe(all);
  });
});

describe('waking', () => {
  it('wakeAll wakes every sleeping body', () => {
    const world = createWorld({ physicsSettings: { allowSleeping: true } });
    stickOnGround(world);
    putToSleep(world);
    expect(world.activeBodyCount).toBe(0);

    world.wakeAll();
    expect(world.activeBodyCount).toBe(dynamicCount(world));
  });

  it('wakeAll wakes a kinematic body too', () => {
    const world = createWorld({ physicsSettings: { allowSleeping: true } });
    const held = world.addBox({
      motion: 'kinematic',
      halfExtents: vec3(1, 1, 1),
      position: vec3(0, 5, 0),
    });
    world.bodyInterface.DeactivateBody(held.jolt.GetID());
    expect(held.jolt.IsActive()).toBe(false);
    world.wakeAll();
    expect(held.jolt.IsActive()).toBe(true);
  });

  it('a body asleep wakes when an awake body lands on it', () => {
    const world = createWorld({ physicsSettings: { allowSleeping: true } });
    const lying = stickOnGround(world);
    putToSleep(world);
    const falling = createStick(world, STICK_PRESETS.standard, {
      position: vec3(0, 1.5, 0),
      rotation: { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 },
    });
    expect(lying.segments.some((s) => s.jolt.IsActive())).toBe(false);
    expect(falling.segments.every((s) => s.jolt.IsActive())).toBe(true);

    stepFor(world, 0.2); // a 1.3 cm drop lands in ≈ 0.05 s
    expect(lying.segments.some((s) => s.jolt.IsActive())).toBe(true);
  });

  it('a poke (an impulse through the body interface) wakes the body it hits', () => {
    const world = createWorld({ physicsSettings: { allowSleeping: true } });
    const stick = stickOnGround(world);
    putToSleep(world);
    const segment = stick.segments[0]!;
    withTemps(world.jolt, (t) =>
      world.bodyInterface.AddImpulse(segment.jolt.GetID(), t.vec3(vec3(0, 1e-4, 0))),
    );
    expect(segment.jolt.IsActive()).toBe(true);
  });

  it('restoring a snapshot, changing gravity or turning sleeping off wakes the scene', () => {
    const world = createWorld({ physicsSettings: { allowSleeping: true } });
    stickOnGround(world);
    const saved = world.saveState();
    const all = dynamicCount(world);

    putToSleep(world);
    world.restoreState(saved);
    expect(world.activeBodyCount).toBe(all);

    const bytes = world.serializeState();
    putToSleep(world);
    expect(world.restoreSerializedState(bytes)).toBe(true);
    expect(world.activeBodyCount).toBe(all);

    putToSleep(world);
    world.setGravity(vec3(0, -500, 0));
    expect(world.activeBodyCount).toBe(all);

    putToSleep(world);
    world.setPhysicsSettings({ allowSleeping: false });
    expect(world.activeBodyCount).toBe(all);
  });
});
