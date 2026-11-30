import { afterEach, describe, expect, it } from 'vitest';
import { getJolt } from './jolt';
import { readVec3, withTemps } from './jolt-memory';
import { createStick } from './stick-body';
import { DEFAULT_STICK } from './stick-definition';
import { conjugateQuat, multiplyQuat, quatFromAxisAngle, vec3 } from './math';
import { relativeError, stepFor, stepUntil } from './testing/helpers';
import { GRAVITY_SIM, lengthToSim } from './units';
import {
  DEFAULT_PHYSICS_SETTINGS,
  FRAME_DT,
  JOLT_MIN_ROTATION_STEP,
  NonFiniteBodyStateError,
  PhysicsWorld,
  SUBSTEPS,
  type BoxSpec,
  type SimBody,
} from './world';

// Semi-implicit Euler with n substeps overshoots the exact free-fall distance by a factor of
// about (1 + 1/n): crossing time ~0.1% early at 0.14 s (n ≈ 548), distance ~0.26% long at 0.1 s
// (n = 384); Jolt also stores state in float32. 0.5% covers both. With 1 substep per frame the
// errors grow to ~1.5% / ~4%, so the tests still catch a broken substep loop.
const FREE_FALL_TOLERANCE = 0.005;

const worlds: PhysicsWorld[] = [];
function createWorld(...args: ConstructorParameters<typeof PhysicsWorld>): PhysicsWorld {
  const world = new PhysicsWorld(...args);
  worlds.push(world);
  return world;
}

afterEach(() => {
  for (const world of worlds.splice(0)) world.dispose();
});

const smallBox = (y: number): Extract<BoxSpec, { motion: 'dynamic' }> => ({
  halfExtents: vec3(0.5, 0.5, 0.5),
  position: vec3(0, y, 0),
  motion: 'dynamic',
  mass: 0.001,
});

describe('PhysicsWorld configuration', () => {
  it('applies the ADR 001 physics settings and gravity in sim units', () => {
    const world = createWorld();
    const ps = world.system.GetPhysicsSettings();

    expect(ps.mNumVelocitySteps).toBe(DEFAULT_PHYSICS_SETTINGS.numVelocitySteps);
    expect(ps.mNumVelocitySteps).toBe(20);
    expect(ps.mNumPositionSteps).toBe(2);
    expect(ps.mBaumgarte).toBeCloseTo(0.2, 6); // Jolt's default; a weave's world uses 0.05 (#84)
    expect(ps.mPenetrationSlop).toBeCloseTo(0.01, 6);
    expect(ps.mSpeculativeContactDistance).toBeCloseTo(0.1, 6);
    expect(ps.mLinearCastThreshold).toBeCloseTo(0.1, 6);
    expect(ps.mManifoldTolerance).toBeCloseTo(0.001, 6);
    expect(ps.mMaxPenetrationDistance).toBeCloseTo(0.2, 6);
    expect(ps.mMinVelocityForRestitution).toBeCloseTo(1, 6);
    expect(ps.mAllowSleeping).toBe(false);
    expect(readVec3(world.system.GetGravity())).toEqual({ x: 0, y: -GRAVITY_SIM, z: 0 });
  });

  it('passes a restitution threshold override through to Jolt', () => {
    // The default (1 cm/s) equals Jolt's own, so this checks the setting is applied at all (#63).
    const world = createWorld({ physicsSettings: { minVelocityForRestitution: 7 } });

    expect(world.system.GetPhysicsSettings().mMinVelocityForRestitution).toBeCloseTo(7, 6);
  });

  it('passes a Baumgarte override through to Jolt, at creation or later', () => {
    const world = createWorld({ physicsSettings: { baumgarte: 0.1 } });
    expect(world.system.GetPhysicsSettings().mBaumgarte).toBeCloseTo(0.1, 6);

    world.setPhysicsSettings({ baumgarte: 0.05 });
    const ps = world.system.GetPhysicsSettings();
    expect(ps.mBaumgarte).toBeCloseTo(0.05, 6);
    expect(world.physicsSettings.baumgarte).toBe(0.05);
    // The others stay as they were.
    expect(ps.mNumVelocitySteps).toBe(20);
    expect(world.physicsSettings.penetrationSlop).toBe(DEFAULT_PHYSICS_SETTINGS.penetrationSlop);
  });

  it('applies the ADR 001 body defaults', () => {
    const world = createWorld();
    const body = world.addBox(smallBox(0));
    const motion = body.jolt.GetMotionProperties();

    expect(motion.GetMaxLinearVelocity()).toBe(1e4);
    expect(motion.GetMaxAngularVelocity()).toBe(1e4);
    expect(motion.GetLinearDamping()).toBe(0);
    expect(motion.GetAngularDamping()).toBe(0);
    expect(body.jolt.GetAllowSleeping()).toBe(false);
  });

  it('setGravity replaces gravity and rejects non-finite values', () => {
    const world = createWorld();
    world.setGravity(vec3(0, -162, 0));
    expect(world.gravity()).toEqual({ x: 0, y: -162, z: 0 });
    expect(() => world.setGravity(vec3(0, Number.NaN, 0))).toThrow(RangeError);
  });

  it('reads and writes a body’s friction coefficient', () => {
    const world = createWorld();
    const body = world.addBox({ ...smallBox(0), friction: 0.4 });
    expect(body.friction).toBeCloseTo(0.4, 6);
    body.friction = 0.6;
    expect(body.friction).toBeCloseTo(0.6, 6);
    expect(() => (body.friction = -1)).toThrow(RangeError);
  });

  it('rejects invalid timesteps', () => {
    expect(() => new PhysicsWorld({ substeps: 0 })).toThrow(RangeError);
    expect(() => new PhysicsWorld({ substeps: 2.5 })).toThrow(RangeError);
    expect(() => new PhysicsWorld({ frameDt: 0 })).toThrow(RangeError);
  });
});

describe('PhysicsWorld.step', () => {
  it('advances one fixed 1/240 s frame as 16 substeps', () => {
    const world = createWorld();
    const substepDts: number[] = [];
    const stop = world.onBeforeSubstep((dt) => substepDts.push(dt));

    world.step();
    world.step();

    expect(substepDts).toHaveLength(2 * SUBSTEPS);
    expect(new Set(substepDts)).toEqual(new Set([FRAME_DT / SUBSTEPS]));
    expect(world.frameCount).toBe(2);
    expect(world.time).toBe(2 * FRAME_DT);

    stop();
    world.step();
    expect(substepDts).toHaveLength(2 * SUBSTEPS);
  });

  it('calls after-step listeners once per frame, after the frame is counted', () => {
    const world = createWorld();
    const seen: number[] = [];
    const stop = world.onAfterStep(() => seen.push(world.frameCount));
    world.step();
    world.step();
    expect(seen).toEqual([1, 2]);
    stop();
    world.step();
    expect(seen).toEqual([1, 2]);
  });

  it('honours a custom substep count (large-scene fallback)', () => {
    const world = createWorld({ substeps: 8 });
    let count = 0;
    world.onBeforeSubstep(() => count++);
    world.step();
    expect(count).toBe(8);
    expect(world.substepDt).toBe(FRAME_DT / 8);
  });
});

describe('slow rotation (#34)', () => {
  // Jolt alone leaves a body spinning at |ω|·h ≤ 1e-6 rad per substep unrotated; the world
  // applies that rotation itself. A free box in zero gravity must turn by ω·t either side of the
  // cutoff (3.84 mrad/s at 3840 Hz). 1e-4 relative covers float32 quaternion rounding over 3840
  // substeps; a skipped rotation misses by 100%, a doubled one by 100% too. The tilted start
  // pins the multiplication order (world-space spin: Δq·q; q·Δq would turn about the box's own
  // z, which is tilted away from world z). A cube, so the spin stays about world z.
  const ROTATION_TOLERANCE = 1e-4;
  const START = { upright: 0, tilted: Math.PI / 2 };

  it.each(
    [1e-3, 3e-3, 5e-3, 0.1].flatMap((omega) =>
      Object.entries(START).map(([start, tilt]) => ({ omega, start, tilt })),
    ),
  )('turns a $start box spinning at $omega rad/s by ω·t in 1 s', ({ omega, tilt }) => {
    const world = createWorld({ gravity: vec3(0, 0, 0) });
    expect(JOLT_MIN_ROTATION_STEP / world.substepDt).toBeCloseTo(3.84e-3, 5);
    const q0 = quatFromAxisAngle(vec3(1, 0, 0), tilt);
    const box = world.addBox({ ...smallBox(0), mass: 1, rotation: q0 });
    withTemps(world.jolt, (t) =>
      world.bodyInterface.SetLinearAndAngularVelocity(
        box.jolt.GetID(),
        t.vec3(vec3(0, 0, 0)),
        t.vec3(vec3(0, 0, omega)),
      ),
    );

    stepFor(world, 1);

    // The turn since the start, in world space; a turn about world z has only z and w.
    const turn = multiplyQuat(box.rotation(), conjugateQuat(q0));
    expect(Math.hypot(turn.x, turn.y)).toBeLessThan(ROTATION_TOLERANCE * omega);
    expect(relativeError(2 * Math.atan2(turn.z, turn.w), omega)).toBeLessThan(ROTATION_TOLERANCE);
  });
});

describe('free fall', () => {
  it('falls 10 cm in sqrt(2h/g)', () => {
    const h = lengthToSim(0.1); // 10 cm
    const expectedTime = Math.sqrt((2 * h) / GRAVITY_SIM); // ≈ 0.1428 s
    const world = createWorld();
    const body = world.addBox(smallBox(h));

    // Step until the body has fallen h, then interpolate the crossing time inside the frame.
    let previousY = body.position().y;
    let crossingTime: number | undefined;
    const reached = stepUntil(
      world,
      () => {
        const y = body.position().y;
        if (y <= 0) {
          const fraction = previousY / (previousY - y);
          crossingTime = world.time - world.frameDt + fraction * world.frameDt;
          return true;
        }
        previousY = y;
        return false;
      },
      1,
    );

    expect(reached).toBe(true);
    expect(relativeError(crossingTime!, expectedTime)).toBeLessThan(FREE_FALL_TOLERANCE);
  });

  it('matches y = h − ½gt² after 0.1 s', () => {
    const h = 10;
    const world = createWorld();
    const body = world.addBox(smallBox(h));

    stepFor(world, 0.1);

    const fallen = h - body.position().y;
    const expected = 0.5 * GRAVITY_SIM * world.time ** 2; // 4.905 cm
    expect(relativeError(fallen, expected)).toBeLessThan(FREE_FALL_TOLERANCE);
    expect(body.position().x).toBe(0);
    expect(body.position().z).toBe(0);
  });

  it('reaches 981 cm/s after 1 s (not clipped by Jolt’s 500 cm/s default)', () => {
    const world = createWorld();
    const body = world.addBox(smallBox(0));

    stepFor(world, 1);

    expect(relativeError(-body.linearVelocity().y, GRAVITY_SIM * world.time)).toBeLessThan(
      FREE_FALL_TOLERANCE,
    );
  });
});

describe('addBox', () => {
  it('gives a dynamic box exactly the mass asked for', () => {
    const world = createWorld();
    const body = world.addBox({ ...smallBox(0), mass: 0.0015 });
    expect(body.jolt.GetMotionProperties().GetInverseMass()).toBeCloseTo(1 / 0.0015, 2);
  });

  it('rejects a dynamic box without a positive mass, and a mass on a static box', () => {
    const world = createWorld();
    const base = { halfExtents: vec3(1, 1, 1), position: vec3(0, 0, 0) };
    expect(() => world.addBox({ ...base, motion: 'dynamic', mass: 0 })).toThrow(/mass/);
    expect(() =>
      world.addBox({ ...base, motion: 'static', mass: 1 } as unknown as BoxSpec),
    ).toThrow(/mass/);
    expect(world.bodyCount).toBe(0);
  });

  it('rejects a non-unit rotation and stores a near-unit one normalized (#87)', () => {
    const world = createWorld();
    expect(() =>
      world.addBox({ ...smallBox(0), mass: 0.0015, rotation: { x: 0, y: 0, z: 0, w: 1.2 } }),
    ).toThrow(/addBox: rotation must be a unit quaternion/);
    expect(world.bodyCount).toBe(0);

    const s = 1 + 1e-6;
    const body = world.addBox({
      ...smallBox(0),
      mass: 0.0015,
      rotation: { x: 0, y: 0.6 * s, z: 0, w: 0.8 * s },
    });
    const q = body.rotation();
    expect(Math.hypot(q.x, q.y, q.z, q.w)).toBeCloseTo(1, 6);
  });
});

describe('non-finite body guard (#87)', () => {
  it('step() throws naming the body whose state went non-finite, and the frame', () => {
    const world = createWorld();
    world.addBox({ ...smallBox(0), mass: 0.0015, label: 'healthy box' });
    const bad = world.addBox({ ...smallBox(5), mass: 0.0015, label: 'poisoned box' });
    world.step();
    withTemps(world.jolt, (t) =>
      world.bodyInterface.SetLinearVelocity(bad.jolt.GetID(), t.vec3(vec3(NaN, 0, 0))),
    );

    let error: unknown;
    try {
      world.step();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(NonFiniteBodyStateError);
    const e = error as NonFiniteBodyStateError;
    expect(e.body).toBe(bad);
    expect(e.frame).toBe(2);
    expect(e.message).toMatch(/poisoned box \(Jolt body \d+\) has a non-finite .* after frame 2/);
  });

  it('names an unlabelled body by its Jolt body ID', () => {
    const world = createWorld();
    const bad = world.addBox({ ...smallBox(0), mass: 0.0015 });
    withTemps(world.jolt, (t) =>
      world.bodyInterface.SetAngularVelocity(bad.jolt.GetID(), t.vec3(vec3(0, Infinity, 0))),
    );
    const id = bad.jolt.GetID().GetIndexAndSequenceNumber();
    expect(() => world.step()).toThrow(new RegExp(`^PhysicsWorld.step: Jolt body ${id} has`));
  });

  it('labels stick segments with their stick and index', () => {
    const world = createWorld({ gravity: vec3(0, 0, 0) });
    const stick = createStick(world, DEFAULT_STICK, { position: vec3(0, 0, 0) });
    expect(stick.segments[3]!.label).toBe(`stick ${stick.collisionGroup} segment 3`);
  });
});

describe('contacts', () => {
  it('a box dropped on a static floor comes to rest on it', () => {
    const world = createWorld();
    world.addBox({
      halfExtents: vec3(20, 1, 20),
      position: vec3(0, -1, 0), // top face at y = 0
      motion: 'static',
    });
    const box = world.addBox(smallBox(3));

    stepFor(world, 1);

    // Resting contacts settle within the penetration slop (0.01 cm), ADR 001.
    const SETTLE_TOLERANCE = 2 * DEFAULT_PHYSICS_SETTINGS.penetrationSlop;
    expect(Math.abs(box.position().y - 0.5)).toBeLessThan(SETTLE_TOLERANCE);
    expect(Math.abs(box.linearVelocity().y)).toBeLessThan(0.1);
  });
});

describe('physics settings and snapshots', () => {
  it('a restore keeps the current settings (Jolt snapshots do not hold them)', () => {
    const world = createWorld();
    const snapshot = world.saveState();
    world.setPhysicsSettings({ baumgarte: 0.05 });
    world.restoreState(snapshot);
    expect(world.system.GetPhysicsSettings().mBaumgarte).toBeCloseTo(0.05, 6);
    expect(world.physicsSettings.baumgarte).toBe(0.05);
  });
});

describe('determinism', () => {
  it('gives bit-identical results in two fresh worlds', () => {
    const run = () => {
      const world = createWorld();
      world.addBox({ halfExtents: vec3(20, 1, 20), position: vec3(0, -1, 0), motion: 'static' });
      const box = world.addBox({
        ...smallBox(4),
        rotation: { x: 0.2, y: 0.1, z: 0.3, w: Math.sqrt(1 - 0.04 - 0.01 - 0.09) },
      });
      stepFor(world, 0.5);
      return { p: box.position(), q: box.rotation(), v: box.linearVelocity() };
    };

    expect(run()).toEqual(run());
  });
});

describe('body lifetime', () => {
  it('removeBody removes and destroys the body', () => {
    const world = createWorld();
    const body = world.addBox(smallBox(0));
    expect(world.system.GetNumBodies()).toBe(1);

    world.removeBody(body);

    expect(world.system.GetNumBodies()).toBe(0);
    expect(world.bodyCount).toBe(0);
    expect(body.isRemoved).toBe(true);
    expect(() => body.position()).toThrow(/removed/);
    expect(() => world.removeBody(body)).toThrow();
  });

  it('adding and removing bodies does not leak WASM memory', () => {
    const jolt = getJolt();
    const freeMemory = () => jolt.JoltInterface.prototype.sGetFreeMemory();
    const world = createWorld();
    const cycle = () => {
      for (let i = 0; i < 100; i++) world.removeBody(world.addBox(smallBox(i)));
      world.step();
    };

    cycle(); // warm up Jolt's internal pools
    const before = freeMemory();
    for (let i = 0; i < 5; i++) cycle();

    // 500 leaked bodies would be ~500 KiB; allow a little allocator noise.
    expect(before - freeMemory()).toBeLessThan(16 * 1024);
  });

  it('dispose frees the world and rejects further use', () => {
    const world = new PhysicsWorld();
    const body = world.addBox(smallBox(0));

    world.dispose();
    world.dispose(); // idempotent

    expect(body.isRemoved).toBe(true);
    expect(() => world.step()).toThrow(/dispose/);
  });
});

describe('constraints and chain collision groups', () => {
  const hinge = (world: PhysicsWorld, a: SimBody, b: SimBody) =>
    withTemps(world.jolt, (t) => {
      const s = t.keep(new world.jolt.HingeConstraintSettings());
      s.mPoint1 = t.rvec3(vec3(0.5, 0, 0));
      s.mPoint2 = t.rvec3(vec3(0.5, 0, 0));
      return world.addConstraint(s.Create(a.jolt, b.jolt), [a, b]);
    });

  it('owns added constraints and removes them with either body', () => {
    const world = createWorld();
    const a = world.addBox(smallBox(0));
    const b = world.addBox({ ...smallBox(0), position: vec3(1, 0, 0) });
    const c = world.addBox({ ...smallBox(0), position: vec3(2, 0, 0) });
    const ab = hinge(world, a, b);
    const bc = hinge(world, b, c);
    expect(world.constraintCount).toBe(2);

    world.removeBody(a);
    expect(ab.isRemoved).toBe(true);
    expect(bc.isRemoved).toBe(false);
    expect(world.constraintCount).toBe(1);

    world.removeConstraint(bc);
    expect(world.constraintCount).toBe(0);
    expect(() => world.removeConstraint(bc)).toThrow(/not in this world/);
    expect(() => bc.jolt).toThrow(/removed/);
    world.step();
  });

  it('rejects a constraint on a body from another world', () => {
    const world = createWorld();
    const other = createWorld();
    const a = world.addBox(smallBox(0));
    const a2 = world.addBox({ ...smallBox(0), position: vec3(1, 0, 0) });
    const b = other.addBox(smallBox(0));
    const constraint = withTemps(world.jolt, (t) =>
      t.keep(new world.jolt.HingeConstraintSettings()).Create(a.jolt, a2.jolt),
    );
    // Rejected and freed (not leaked, not added).
    expect(() => world.addConstraint(constraint, [a, b])).toThrow(/not in this world/);
    expect(world.constraintCount).toBe(0);
  });

  it('hands out unique collision groups and one shared chain filter', () => {
    const world = createWorld();
    const first = world.allocateCollisionGroup();
    expect(world.allocateCollisionGroup()).not.toBe(first);
    expect(world.chainGroupFilter).toBe(world.chainGroupFilter);
    expect(world.chainGroupFilter.IsCollisionEnabled(0, 1)).toBe(false);
    expect(world.chainGroupFilter.IsCollisionEnabled(0, 2)).toBe(true);
  });

  it('building and removing sticks, and disposing worlds with them, does not leak', () => {
    const jolt = getJolt();
    const freeMemory = () => jolt.JoltInterface.prototype.sGetFreeMemory();
    const cycle = () => {
      const world = new PhysicsWorld();
      for (let i = 0; i < 10; i++) createStick(world, DEFAULT_STICK, { position: vec3(0, i, 0) });
      createStick(world, DEFAULT_STICK, { position: vec3(0, 20, 0) }).remove();
      world.step();
      world.dispose(); // with sticks (constraints, group filter) still in it
    };

    cycle();
    const before = freeMemory();
    for (let i = 0; i < 5; i++) cycle();

    expect(before - freeMemory()).toBeLessThan(16 * 1024);
  });
});
