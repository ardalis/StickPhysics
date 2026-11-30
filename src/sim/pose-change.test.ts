import { afterEach, describe, expect, it } from 'vitest';
import { DemoScene } from './demo-scene';
import { boundingRadius } from './equilibrium';
import { withTemps } from './jolt-memory';
import { conjugateQuat, multiplyQuat, vec3, type Quat, type Vec3 } from './math';
import { DEFAULT_POSE_TOLERANCE, PoseChangeTracker } from './pose-change';
import { stepFor, stepUntil } from './testing/helpers';
import { PhysicsWorld, type SimBody } from './world';

// These tests step seconds of sim time at 3840 Hz with nine-segment sticks.
const SLOW_TEST = { timeout: 60_000 };
/**
 * Largest press force change allowed while the pose version stands still, N. The arrow is
 * 2 mm/N (`ARROW_METRES_PER_NEWTON`, scene.ts), so 0.05 N is a 0.1 mm change in its length: far
 * below a pixel at the default camera distance.
 */
const FORCE_DRIFT_N = 0.05;

const cleanup: { dispose(): void }[] = [];
afterEach(() => {
  for (const item of cleanup.splice(0).reverse()) item.dispose();
});

/** A world without gravity holding one 2 × 1 × 2 cm box, moving at `velocity` and spinning at `spin`. */
function driftingBox(velocity: Vec3, spin: Vec3 = vec3(0, 0, 0)) {
  const world = new PhysicsWorld();
  cleanup.push(world);
  world.setGravity(vec3(0, 0, 0));
  world.addBox({ halfExtents: vec3(50, 1, 50), position: vec3(0, -20, 0), motion: 'static' });
  const box = world.addBox({
    halfExtents: vec3(1, 0.5, 1),
    position: vec3(0, 5, 0),
    motion: 'dynamic',
    mass: 0.01,
  });
  withTemps(world.jolt, (t) => {
    world.bodyInterface.SetLinearAndAngularVelocity(
      box.jolt.GetID(),
      t.vec3(velocity),
      t.vec3(spin),
    );
  });
  return { world, box };
}

const distance = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
/** Angle between two rotations, rad (atan2, which stays accurate for tiny angles; acos does not). */
function angleBetween(a: Quat, b: Quat): number {
  const d = multiplyQuat(a, conjugateQuat(b));
  return 2 * Math.atan2(Math.hypot(d.x, d.y, d.z), Math.abs(d.w));
}

function scene(...args: ConstructorParameters<typeof DemoScene>): DemoScene {
  const s = new DemoScene(...args);
  cleanup.push(s);
  return s;
}

/** Steps `seconds` and counts the frames on which `tracker` bumped. */
function bumpsOver(world: PhysicsWorld, tracker: PoseChangeTracker, seconds: number): number {
  let bumps = 0;
  const frames = Math.round(seconds / world.frameDt);
  for (let i = 0; i < frames; i++) {
    world.step();
    if (tracker.update()) bumps++;
  }
  return bumps;
}

describe('PoseChangeTracker', () => {
  it('rejects a tolerance that is not a positive number', () => {
    const world = new PhysicsWorld();
    cleanup.push(world);
    for (const tolerance of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => new PoseChangeTracker(world, { tolerance })).toThrow(RangeError);
    }
  });

  it('bumps on the first update, then only when something moved', () => {
    const { world } = driftingBox(vec3(0, 0, 0));
    const tracker = new PoseChangeTracker(world);
    expect(tracker.update()).toBe(true);
    const version = tracker.version;
    expect(bumpsOver(world, tracker, 0.5)).toBe(0);
    expect(tracker.version).toBe(version);
  });

  it('bumps every frame while a body moves further than the tolerance per frame', () => {
    // 1 cm/s is 42 µm per 1/240 s frame, four times the tolerance.
    const { world } = driftingBox(vec3(1, 0, 0));
    const tracker = new PoseChangeTracker(world);
    tracker.update();
    expect(bumpsOver(world, tracker, 0.25)).toBe(60);
  });

  it('bumps once per tolerance travelled by a slow creep, never letting it drift unseen', () => {
    // 0.06 cm/s is 2.5 µm per frame: a bump every fourth frame.
    const { world, box } = driftingBox(vec3(0.06, 0, 0));
    const tracker = new PoseChangeTracker(world);
    tracker.update();
    let reference = box.position();
    let bumps = 0;
    for (let i = 0; i < 240; i++) {
      world.step();
      const position = box.position();
      const bumped = tracker.update();
      // Bumps exactly when the body is further than the tolerance from where it last bumped
      // (decided only away from the threshold itself: single-precision positions).
      const moved = distance(position, reference);
      if (Math.abs(moved - DEFAULT_POSE_TOLERANCE) > 1e-6) {
        expect(bumped, `frame ${i}: moved ${moved}`).toBe(moved > DEFAULT_POSE_TOLERANCE);
      }
      if (bumped) {
        reference = position;
        bumps++;
      }
    }
    // 0.06 cm travelled in 1 s: 60 tolerances, less the remainder of each step.
    expect(bumps).toBeGreaterThanOrEqual(40);
    expect(bumps).toBeLessThanOrEqual(60);
  });

  it('bumps when a body turns its far points further than the tolerance, in place', () => {
    const { world, box } = driftingBox(vec3(0, 0, 0), vec3(0, 0.05, 0));
    const radius = boundingRadius(box);
    const tracker = new PoseChangeTracker(world);
    tracker.update();
    let reference = box.rotation();
    let bumps = 0;
    for (let i = 0; i < 240; i++) {
      world.step();
      const rotation = box.rotation();
      const bumped = tracker.update();
      const swept = angleBetween(rotation, reference) * radius;
      // Single-precision rotations: decide only away from the threshold itself.
      if (Math.abs(swept - DEFAULT_POSE_TOLERANCE) > 1e-5) {
        expect(bumped, `frame ${i}: swept ${swept}`).toBe(swept > DEFAULT_POSE_TOLERANCE);
      }
      if (bumped) {
        reference = rotation;
        bumps++;
      }
    }
    // 0.05 rad/s × 1.5 cm over 1 s sweeps 0.075 cm: tens of bumps, not one per frame.
    expect(bumps).toBeGreaterThan(30);
    expect(bumps).toBeLessThan(120);
  });

  it('bumps when the world gains or loses a body', () => {
    const { world } = driftingBox(vec3(0, 0, 0));
    const tracker = new PoseChangeTracker(world);
    tracker.update();
    const extra = world.addBox({
      halfExtents: vec3(1, 1, 1),
      position: vec3(10, 5, 0),
      motion: 'dynamic',
      mass: 0.01,
    });
    expect(tracker.update()).toBe(true);
    expect(tracker.update()).toBe(false);
    world.removeBody(extra);
    expect(tracker.update()).toBe(true);
    expect(tracker.update()).toBe(false);
  });

  it('ignores static bodies and bodies that fell out of the world (#83)', () => {
    const world = new PhysicsWorld();
    cleanup.push(world);
    world.addBox({ halfExtents: vec3(50, 1, 50), position: vec3(0, -1, 0), motion: 'static' });
    // Already far below the ground and falling: it keeps speeding up forever.
    const gone: SimBody = world.addBox({
      halfExtents: vec3(1, 1, 1),
      position: vec3(0, -500, 0),
      motion: 'dynamic',
      mass: 0.01,
    });
    const tracker = new PoseChangeTracker(world);
    tracker.update();
    expect(bumpsOver(world, tracker, 0.5)).toBe(0);
    expect(gone.linearVelocity().y).toBeLessThan(-100);
  });

  it(
    'a dropped stick bumps while it falls and stops once it rests on the ground',
    SLOW_TEST,
    () => {
      const s = scene({ preset: 'drop' });
      const tracker = new PoseChangeTracker(s.world);
      tracker.update();
      expect(bumpsOver(s.world, tracker, 0.1)).toBe(24); // falling: every frame
      stepFor(s.world, 3); // lands, bounces and settles
      tracker.update();
      expect(bumpsOver(s.world, tracker, 2)).toBe(0);
    },
  );

  it(
    'a held three-point bend stops bumping, its press forces stand still, and a release bumps again',
    SLOW_TEST,
    () => {
      const s = scene({ preset: 'three-point-bend' });
      const press = s.pressPoints!;
      expect(stepUntil(s.world, () => press.rampComplete, 2)).toBe(true);
      stepFor(s.world, 2); // the bend settles under the press points
      const tracker = new PoseChangeTracker(s.world);
      tracker.update();
      const forces = () => press.list().map((p) => p.forceN);
      const held = forces();
      expect(held.every((f) => f > 1)).toBe(true);
      // All three touch (bits in creation order: left, right, centre), as the renderer keys it.
      expect(press.touchingMask).toBe(0b111);
      let drift = 0;
      for (let i = 0; i < 480; i++) {
        s.world.step();
        expect(tracker.update()).toBe(false);
        forces().forEach((f, j) => (drift = Math.max(drift, Math.abs(f - held[j]!))));
      }
      // The arrows the renderer would draw from these forces have not visibly changed.
      expect(drift).toBeLessThan(FORCE_DRIFT_N);

      expect(press.remove('Centre press')).toBe(true);
      expect(press.touchingMask & 0b100).toBe(0);
      s.world.step();
      expect(tracker.update()).toBe(true);
      expect(bumpsOver(s.world, tracker, 0.05)).toBeGreaterThan(5);
    },
  );
});
