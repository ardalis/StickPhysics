import { afterEach, describe, expect, it } from 'vitest';
import { withTemps } from './jolt-memory';
import { vec3 } from './math';
import { stepFor } from './testing/helpers';
import { PhysicsWorld, type SimBody } from './world';

const worlds: PhysicsWorld[] = [];
function createWorld(): PhysicsWorld {
  const world = new PhysicsWorld();
  worlds.push(world);
  return world;
}

afterEach(() => {
  for (const world of worlds.splice(0)) world.dispose();
});

/** Ground plus a tilted box that lands at ≈ 0.14 s, so contacts exist after that. */
function dropScene(world: PhysicsWorld): SimBody {
  world.addBox({ halfExtents: vec3(50, 1, 50), position: vec3(0, -1, 0), motion: 'static' });
  return world.addBox({
    halfExtents: vec3(5.7, 0.1, 0.5),
    position: vec3(0, 10, 0),
    rotation: { x: 0, y: 0, z: 0.0499792, w: 0.99875026 }, // ≈ 5.7° about z
    motion: 'dynamic',
    mass: 0.0015,
  });
}

/** A box hanging from a static anchor by a point constraint, swinging. Returns the constraint. */
function pendulum(world: PhysicsWorld) {
  const J = world.jolt;
  const anchor = world.addBox({
    halfExtents: vec3(1, 1, 1),
    position: vec3(0, 20, 0),
    motion: 'static',
  });
  const bob = world.addBox({
    halfExtents: vec3(1, 1, 1),
    position: vec3(8, 20, 0),
    motion: 'dynamic',
    mass: 0.05,
  });
  const constraint = withTemps(J, (t) => {
    const settings = t.keep(new J.PointConstraintSettings());
    settings.mSpace = J.EConstraintSpace_WorldSpace;
    settings.mPoint1 = t.rvec3(vec3(0, 20, 0));
    settings.mPoint2 = t.rvec3(vec3(0, 20, 0));
    return settings.Create(anchor.jolt, bob.jolt);
  });
  return { bob, constraint: world.addConstraint(constraint, [anchor, bob]) };
}

const pose = (body: SimBody) => ({
  position: body.position(),
  rotation: body.rotation(),
  linearVelocity: body.linearVelocity(),
  angularVelocity: body.angularVelocity(),
});

describe('PhysicsWorld snapshots', () => {
  it('restores the saved state exactly, and re-stepping reproduces the original run', () => {
    const world = createWorld();
    const box = dropScene(world);
    stepFor(world, 0.2); // past first contact, so the contact cache matters too
    const atSave = pose(box);
    const snapshot = world.saveState();
    expect(snapshot.frameCount).toBe(world.frameCount);
    expect(snapshot.time).toBeCloseTo(world.time, 12);

    stepFor(world, 0.5);
    const original = pose(box);
    const originalFrames = world.frameCount;

    world.restoreState(snapshot);
    expect(world.frameCount).toBe(snapshot.frameCount);
    expect(pose(box)).toEqual(atSave);

    stepFor(world, 0.5);
    // Bit-exact: Jolt's snapshots exist for deterministic re-simulation.
    expect(pose(box)).toEqual(original);
    expect(world.frameCount).toBe(originalFrames);
  });

  it('can be restored more than once', () => {
    const world = createWorld();
    const box = dropScene(world);
    const snapshot = world.saveState();
    stepFor(world, 0.3);
    const first = pose(box);
    world.restoreState(snapshot);
    stepFor(world, 0.3);
    world.restoreState(snapshot);
    stepFor(world, 0.3);
    expect(pose(box)).toEqual(first);
  });

  it('keeps the current gravity and friction, which are user settings', () => {
    const world = createWorld();
    const box = dropScene(world);
    const snapshot = world.saveState();
    world.setGravity(vec3(0, -162, 0));
    box.friction = 0.9;
    stepFor(world, 0.1);

    world.restoreState(snapshot);
    expect(world.gravity().y).toBeCloseTo(-162, 4);
    expect(box.friction).toBeCloseTo(0.9, 6);
  });

  it('rejects a snapshot taken before a body was added or removed', () => {
    const world = createWorld();
    dropScene(world);
    const beforeAdd = world.saveState();
    const extra = world.addBox({
      halfExtents: vec3(1, 1, 1),
      position: vec3(20, 5, 0),
      motion: 'dynamic',
      mass: 0.01,
    });
    expect(beforeAdd.isCompatible(world)).toBe(false);
    expect(() => world.restoreState(beforeAdd)).toThrow(/older than a body change/);

    const beforeRemove = world.saveState();
    world.removeBody(extra);
    expect(beforeRemove.isCompatible(world)).toBe(false);
  });

  it('restores constraint state exactly', () => {
    const world = createWorld();
    const { bob } = pendulum(world);
    stepFor(world, 0.2);
    const snapshot = world.saveState();
    stepFor(world, 0.3);
    const original = pose(bob);
    // The constraint holds: the bob stays 8 cm from the anchor.
    const p = original.position;
    expect(Math.hypot(p.x, p.y - 20, p.z)).toBeCloseTo(8, 1);

    world.restoreState(snapshot);
    stepFor(world, 0.3);
    expect(pose(bob)).toEqual(original);
  });

  it('rejects a snapshot taken before a constraint was added or removed', () => {
    const world = createWorld();
    const beforeAdd = world.saveState();
    const { constraint } = pendulum(world);
    const withConstraint = world.saveState();
    expect(beforeAdd.isCompatible(world)).toBe(false);

    world.removeConstraint(constraint);
    // Jolt would fail part-way through restoring a different constraint set.
    expect(withConstraint.isCompatible(world)).toBe(false);
    expect(() => world.restoreState(withConstraint)).toThrow(/older than a body change/);
  });

  it('rejects snapshots from another world', () => {
    const a = createWorld();
    const b = createWorld();
    dropScene(a);
    dropScene(b);
    const fromA = a.saveState();
    expect(fromA.isCompatible(b)).toBe(false);
    expect(() => b.restoreState(fromA)).toThrow();
  });

  it('is freed by dispose, by its world, and rejected afterwards', () => {
    const world = createWorld();
    dropScene(world);
    const disposed = world.saveState();
    disposed.dispose();
    disposed.dispose(); // safe twice
    expect(disposed.isDisposed).toBe(true);
    expect(() => world.restoreState(disposed)).toThrow();

    const leftOver = world.saveState();
    world.dispose();
    expect(leftOver.isDisposed).toBe(true);
    expect(world.isDisposed).toBe(true);
  });
});
