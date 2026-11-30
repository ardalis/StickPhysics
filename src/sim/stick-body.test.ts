import { afterEach, describe, expect, it } from 'vitest';
import { multiplyQuat, quatFromAxisAngle, rotateVec3, vec3 } from './math';
import { createStick, jointAnglesFromRotations } from './stick-body';
import { DEFAULT_STICK, stickDefinitionToSI } from './stick-definition';
import { MAX_SEGMENT_COUNT, STICK_SIM_TUNING, mapStickToSim } from './stick-mapping';
import { stepFor } from './testing/helpers';
import { addRoundedSupport, applyForce } from './testing/stick-fixtures';
import { forceToSim, massToSim } from './units';
import { MAX_CHAIN_LINKS, PhysicsWorld } from './world';

const worlds: PhysicsWorld[] = [];
function createWorld(...args: ConstructorParameters<typeof PhysicsWorld>): PhysicsWorld {
  const world = new PhysicsWorld(...args);
  worlds.push(world);
  return world;
}
afterEach(() => {
  for (const world of worlds.splice(0)) world.dispose();
});

const zeroGravity = { gravity: vec3(0, 0, 0) };

describe('createStick', () => {
  it('builds N segments and N − 1 hinges from mapStickToSim', () => {
    const world = createWorld(zeroGravity);
    const stick = createStick(world, DEFAULT_STICK, { position: vec3(0, 5, 0) });
    const params = mapStickToSim(DEFAULT_STICK);

    expect(stick.params).toEqual(params);
    expect(stick.segments).toHaveLength(STICK_SIM_TUNING.segmentCount);
    expect(stick.joints).toHaveLength(STICK_SIM_TUNING.segmentCount - 1);
    expect(world.bodyCount).toBe(9);
    expect(world.constraintCount).toBe(8);
  });

  it('gives each segment the mapped mass, inertia override, friction and restitution', () => {
    const world = createWorld(zeroGravity);
    const stick = createStick(world, DEFAULT_STICK, { position: vec3(0, 5, 0) });
    const p = stick.params;

    for (const segment of stick.segments) {
      const motion = segment.jolt.GetMotionProperties();
      expect(1 / motion.GetInverseMass()).toBeCloseTo(p.segmentMass, 9);
      // Body-local inverse inertia (Jolt's diagonal getter is in sorted principal axes).
      const inv = motion.GetLocalSpaceInverseInertia();
      const relative = (actual: number, expected: number) => Math.abs(actual / expected - 1);
      expect(relative(1 / inv.GetAxisX().GetX(), p.segmentInertia.x)).toBeLessThan(1e-5);
      expect(relative(1 / inv.GetAxisY().GetY(), p.segmentInertia.y)).toBeLessThan(1e-5);
      expect(relative(1 / inv.GetAxisZ().GetZ(), p.segmentInertia.z)).toBeLessThan(1e-5);
      // The bend axis carries the × 10 scale.
      expect(p.segmentInertia.z / p.segmentInertiaPhysical.z).toBeCloseTo(
        STICK_SIM_TUNING.bendInertiaScale,
        9,
      );
      expect(segment.friction).toBeCloseTo(DEFAULT_STICK.staticFriction, 6);
      expect(segment.jolt.GetRestitution()).toBeCloseTo(DEFAULT_STICK.restitution, 6);
      expect(motion.GetMaxAngularVelocity()).toBe(1e4); // applyBodyDefaults ran
    }
    // Total mass is the physical stick mass, ρ·L·w·t.
    const total = p.segmentMass * stick.segments.length;
    expect(total).toBeCloseTo(massToSim(stickDefinitionToSI(DEFAULT_STICK).mass), 9);
  });

  it('lays the segments end to end along the stick frame', () => {
    const world = createWorld(zeroGravity);
    const rotation = quatFromAxisAngle(vec3(0, 1, 0), Math.PI / 3);
    const centre = vec3(3, 4, -2);
    const stick = createStick(world, DEFAULT_STICK, { position: centre, rotation });
    const { length, segmentLength } = stick.params;
    const axis = rotateVec3(rotation, vec3(1, 0, 0));

    stick.segments.forEach((segment, i) => {
      const s = -length / 2 + segmentLength * (i + 0.5);
      const p = segment.position();
      expect(p.x).toBeCloseTo(centre.x + axis.x * s, 4);
      expect(p.y).toBeCloseTo(centre.y + axis.y * s, 4);
      expect(p.z).toBeCloseTo(centre.z + axis.z * s, 4);
    });
    expect(stick.jointAngles().every((a) => Math.abs(a) < 1e-6)).toBe(true);
  });

  it('neighbours share a collision group but do not collide; other segments do', () => {
    const world = createWorld(zeroGravity);
    const a = createStick(world, DEFAULT_STICK, { position: vec3(0, 5, 0) });
    const b = createStick(world, DEFAULT_STICK, { position: vec3(0, 10, 0) });
    expect(a.collisionGroup).not.toBe(b.collisionGroup);

    a.segments.forEach((segment, i) => {
      const group = segment.jolt.GetCollisionGroup();
      expect(group.GetGroupID()).toBe(a.collisionGroup);
      expect(group.GetSubGroupID()).toBe(i);
    });
    const filter = world.chainGroupFilter;
    expect(filter.IsCollisionEnabled(3, 4)).toBe(false);
    expect(filter.IsCollisionEnabled(4, 3)).toBe(false);
    expect(filter.IsCollisionEnabled(3, 5)).toBe(true);
  });

  it('a free straight stick stays straight and still (neighbours do not push apart)', () => {
    const world = createWorld(zeroGravity);
    const stick = createStick(world, DEFAULT_STICK, { position: vec3(0, 5, 0) });
    const before = stick.segmentPoses();

    stepFor(world, 0.25);

    expect(stick.kineticEnergy()).toBeLessThan(1e-12);
    stick.segmentPoses().forEach((pose, i) => {
      expect(pose.position.x).toBeCloseTo(before[i]!.position.x, 6);
      expect(pose.position.y).toBeCloseTo(before[i]!.position.y, 6);
    });
  });

  it('bends about the thin axis only: joint angles carry the bend and store ½kθ²', () => {
    const world = createWorld();
    const span = 10;
    addRoundedSupport(world, -span / 2, 0, DEFAULT_STICK.staticFriction);
    addRoundedSupport(world, span / 2, 0, DEFAULT_STICK.staticFriction);
    const stick = createStick(world, DEFAULT_STICK, {
      position: vec3(0, 0.101, 0),
      sim: { dampingRatio: STICK_SIM_TUNING.settlingDampingRatio },
    });
    const middle = stick.segments[4]!;
    applyForce(world, middle, () => vec3(0, -forceToSim(2), 0));

    stepFor(world, 0.5);

    const angles = stick.jointAngles();
    // Pressed down in the middle: the +x half rotates towards +y relative to the −x half.
    expect(angles.reduce((a, b) => a + b, 0)).toBeGreaterThan(0.01);
    // Symmetric load, symmetric bend.
    for (let i = 0; i < angles.length; i++) {
      expect(angles[i]!).toBeCloseTo(angles[angles.length - 1 - i]!, 3);
    }
    const k = stick.params.jointStiffness;
    expect(stick.elasticEnergy()).toBeCloseTo(
      angles.reduce((sum, a) => sum + 0.5 * k * a * a, 0),
      12,
    );
    // No twist and no sideways bend: every segment's width axis still points along z.
    for (const pose of stick.segmentPoses()) {
      expect(rotateVec3(pose.rotation, vec3(0, 0, 1)).z).toBeGreaterThan(1 - 1e-6);
    }
  });

  it('remove() takes its hinges and segments out of the world', () => {
    const world = createWorld(zeroGravity);
    const stick = createStick(world, DEFAULT_STICK, { position: vec3(0, 5, 0) });
    const other = createStick(world, DEFAULT_STICK, { position: vec3(0, 10, 0) });

    stick.remove();
    stick.remove(); // idempotent

    expect(stick.isRemoved).toBe(true);
    expect(stick.segments.every((s) => s.isRemoved)).toBe(true);
    expect(stick.joints.every((j) => j.isRemoved)).toBe(true);
    expect(world.bodyCount).toBe(other.segments.length);
    expect(world.constraintCount).toBe(other.joints.length);
    stepFor(world, 0.05); // the world still steps with the other stick
  });

  it('honours segment count, inertia scale and damping overrides', () => {
    const world = createWorld(zeroGravity);
    const stick = createStick(world, DEFAULT_STICK, {
      position: vec3(0, 5, 0),
      sim: { segmentCount: 7, bendInertiaScale: 1, dampingRatio: 0.5 },
    });
    expect(stick.segments).toHaveLength(7);
    expect(stick.joints).toHaveLength(6);
    expect(stick.params.dampingRatio).toBe(0.5);
    expect(() =>
      createStick(world, DEFAULT_STICK, { position: vec3(0, 0, 0), sim: { segmentCount: 1 } }),
    ).toThrow(RangeError);
  });
});

it('the world chain filter has a subgroup for every segment count the mapping allows', () => {
  expect(MAX_CHAIN_LINKS).toBeGreaterThanOrEqual(MAX_SEGMENT_COUNT);
});

describe('jointAnglesFromRotations', () => {
  it('returns the relative rotation about z, independent of the overall orientation', () => {
    const base = quatFromAxisAngle(vec3(0, 1, 0), 0.7);
    const bend = (a: number) =>
      [0, a, 2 * a].map((t) => multiplyQuat(base, quatFromAxisAngle(vec3(0, 0, 1), t)));
    const angles = jointAnglesFromRotations(bend(0.1));
    expect(angles).toHaveLength(2);
    expect(angles[0]).toBeCloseTo(0.1, 9);
    expect(angles[1]).toBeCloseTo(0.1, 9);
    // q and −q are the same rotation.
    const [q0, q1] = bend(-0.2);
    const negated = { x: -q1!.x, y: -q1!.y, z: -q1!.z, w: -q1!.w };
    expect(jointAnglesFromRotations([q0!, negated])[0]).toBeCloseTo(-0.2, 9);
  });
});
