import { afterEach, describe, expect, it } from 'vitest';
import { multiplyQuat, quatFromAxisAngle, rotateVec3, vec3 } from './math';
import { createStick, jointAnglesFromRotations } from './stick-body';
import { DEFAULT_STICK, stickDefinitionToSI } from './stick-definition';
import {
  MAX_SEGMENT_COUNT,
  STICK_SIM_TUNING,
  STICK_TORSION,
  mapStickToSim,
  torsionConstant,
} from './stick-mapping';
import { stepFor } from './testing/helpers';
import { addRoundedSupport, applyForce } from './testing/stick-fixtures';
import { angularStiffnessFromSim, forceToSim, massToSim } from './units';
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

describe('twisting joints (torsion, ADR 004)', () => {
  it('maps k_t = G·J/ℓ and scales the long-axis inertia only when asked', () => {
    const hinge = mapStickToSim(DEFAULT_STICK);
    expect(hinge).toMatchObject({ torsion: false, twistStiffness: 0, twistInertiaScale: 1 });
    expect(hinge.segmentInertia.x).toBe(hinge.segmentInertiaPhysical.x);

    const twist = mapStickToSim(DEFAULT_STICK, { torsion: true });
    const si = twist.si;
    const g = si.youngsModulus * STICK_TORSION.shearModulusRatio;
    const kt = (g * torsionConstant(si.width, si.thickness)) / (si.length / twist.segmentCount);
    expect(angularStiffnessFromSim(twist.twistStiffness)).toBeCloseTo(kt, 12);
    // A 10 × 2 mm plank: J = w·t³·(1/3 − 0.21·0.2·(1 − 0.2⁴/12)) ≈ 2.331e-11 m⁴; with G = E/16
    // that makes k_t ≈ 0.22·k (GJ/EI).
    expect(torsionConstant(0.01, 0.002)).toBeCloseTo(2.3307e-11, 14);
    expect(twist.twistStiffness / twist.jointStiffness).toBeCloseTo(0.2185, 3);
    expect(twist.twistInertiaScale).toBe(STICK_SIM_TUNING.bendInertiaScale);
    expect(twist.segmentInertia.x).toBeCloseTo(10 * twist.segmentInertiaPhysical.x, 12);
    expect(twist.twistDamping).toBeGreaterThan(0);
  });

  it('bends a twisting-joint stick to its rest angles', () => {
    const world = createWorld({ gravity: vec3(0, 0, 0) });
    const stick = createStick(world, DEFAULT_STICK, {
      position: vec3(0, 0, 0),
      sim: { torsion: true, dampingRatio: STICK_SIM_TUNING.settlingDampingRatio },
    });
    expect(stick.joints).toHaveLength(8);
    // A rest bend of 0.02 rad per joint: the free stick curls to it (energies are measured from
    // straight, so it reads ½·k·θ² per joint).
    stick.setRestAngles(stick.joints.map(() => 0.02));
    stepFor(world, 0.5);
    for (const angle of stick.jointAngles()) expect(angle).toBeCloseTo(0.02, 4);
    for (const twist of stick.twistAngles()) expect(Math.abs(twist)).toBeLessThan(1e-4);
    const expected = 8 * 0.5 * stick.params.jointStiffness * 0.02 ** 2;
    expect(Math.abs(stick.elasticEnergy() / expected - 1)).toBeLessThan(1e-4);
  });

  it('twists by T/k_t at every joint under an end torque, and stores ½·k_t·φ²', () => {
    const world = createWorld({ gravity: vec3(0, 0, 0) });
    const stick = createStick(world, DEFAULT_STICK, {
      position: vec3(0, 0, 0),
      sim: { torsion: true, dampingRatio: STICK_SIM_TUNING.settlingDampingRatio },
    });
    const J = world.jolt;
    world.bodyInterface.SetMotionType(
      stick.segments[0]!.jolt.GetID(),
      J.EMotionType_Kinematic,
      J.EActivation_DontActivate,
    );
    const kt = stick.params.twistStiffness;
    const torque = 0.02 * kt; // 0.02 rad of twist per joint
    const tmp = new J.Vec3(torque, 0, 0);
    const stop = world.onBeforeSubstep(() =>
      world.bodyInterface.AddTorque(
        stick.segments.at(-1)!.jolt.GetID(),
        tmp,
        J.EActivation_Activate,
      ),
    );
    stepFor(world, 1);
    stop();
    J.destroy(tmp);
    for (const twist of stick.twistAngles()) expect(twist).toBeCloseTo(0.02, 3);
    for (const bend of stick.jointAngles()) expect(Math.abs(bend)).toBeLessThan(1e-4);
    const expected = 8 * 0.5 * kt * 0.02 ** 2;
    expect(Math.abs(stick.elasticEnergy() / expected - 1)).toBeLessThan(0.02);
  });

  it('changes the damping ratio at run time and rejects bad input', () => {
    const world = createWorld();
    for (const torsion of [false, true]) {
      const stick = createStick(world, DEFAULT_STICK, {
        position: vec3(0, 5, 0),
        sim: { torsion },
      });
      expect(() => stick.setDampingRatio(0.5)).not.toThrow();
      expect(() => stick.setDampingRatio(-1)).toThrow(RangeError);
      expect(() => stick.setRestAngles([0])).toThrow(RangeError);
      expect(() => stick.setRestAngles(stick.joints.map(() => Number.NaN))).toThrow(RangeError);
    }
    const J = world.jolt;
    const twisting = createStick(world, DEFAULT_STICK, {
      position: vec3(0, 12, 0),
      sim: { torsion: true },
    });
    twisting.setDampingRatio(0.5);
    const expected = mapStickToSim(DEFAULT_STICK, { torsion: true, dampingRatio: 0.5 });
    const six = J.castObject(twisting.joints[0]!.jolt, J.SixDOFConstraint);
    const axisDamping = (axis: number) =>
      six.GetMotorSettings(axis as typeof J.SixDOFConstraintSettings_EAxis_RotationX)
        .mSpringSettings.mDamping;
    expect(axisDamping(J.SixDOFConstraintSettings_EAxis_RotationZ)).toBeCloseTo(
      expected.jointDamping,
      6,
    );
    expect(axisDamping(J.SixDOFConstraintSettings_EAxis_RotationX)).toBeCloseTo(
      expected.twistDamping,
      6,
    );
    expect(() => twisting.setDampingRatio(11)).toThrow(RangeError);
    const hinge = createStick(world, DEFAULT_STICK, { position: vec3(0, 9, 0) });
    hinge.setDampingRatio(0.5);
    const damping = J.castObject(hinge.joints[0]!.jolt, J.HingeConstraint).GetMotorSettings()
      .mSpringSettings.mDamping;
    expect(damping).toBeCloseTo(
      mapStickToSim(DEFAULT_STICK, { dampingRatio: 0.5 }).jointDamping,
      6,
    );
  });

  it('reports joint bending stress against the modulus of rupture', () => {
    const world = createWorld({ gravity: vec3(0, 0, 0) });
    const stick = createStick(world, DEFAULT_STICK, { position: vec3(0, 0, 0) });
    stick.setRestAngles(stick.joints.map(() => 0.01));
    stepFor(world, 0.5);
    // The hinge's rest angle has the same sign as jointAngles().
    for (const angle of stick.jointAngles()) expect(angle).toBeCloseTo(0.01, 4);
    // σ = E·θ·(t/2)/ℓ = 12 GPa · 0.01 · 1 mm / 12.67 mm ≈ 9.5 MPa ≈ 0.095 of 100 MPa.
    for (const r of stick.jointStressRatios()) expect(r).toBeCloseTo(0.0947, 3);
  });
});

describe('SegmentedStick hold and damping (#12)', () => {
  // Held: kinematic at rest, so nothing may move it at all (float noise only).
  const HELD_DRIFT = 1e-9;
  // Semi-implicit Euler with 16 substeps per frame, float32 state (see world.test.ts).
  const FREE_FALL_TOLERANCE = 0.005;

  it('a held stick stays put under gravity; released, it falls freely from rest', () => {
    const world = createWorld();
    const stick = createStick(world, DEFAULT_STICK, { position: vec3(0, 20, 0) });
    stick.setHeld(true);
    expect(stick.held).toBe(true);
    const start = stick.centerOfMass();
    stepFor(world, 0.25);
    const held = stick.centerOfMass();
    expect(Math.abs(held.y - start.y)).toBeLessThan(HELD_DRIFT);
    expect(stick.kineticEnergy()).toBe(0);

    stick.setHeld(false);
    expect(stick.held).toBe(false);
    const t = 0.1;
    stepFor(world, t);
    const fallen = start.y - stick.centerOfMass().y;
    const expected = 0.5 * 981 * t * t;
    expect(Math.abs(fallen - expected) / expected).toBeLessThan(FREE_FALL_TOLERANCE);
  });

  it('holding a moving stick stops it', () => {
    const world = createWorld();
    const stick = createStick(world, DEFAULT_STICK, { position: vec3(0, 20, 0) });
    stepFor(world, 0.05);
    expect(stick.kineticEnergy()).toBeGreaterThan(0);
    stick.setHeld(true);
    const at = stick.centerOfMass();
    stepFor(world, 0.05);
    expect(stick.kineticEnergy()).toBe(0);
    expect(Math.abs(stick.centerOfMass().y - at.y)).toBeLessThan(HELD_DRIFT);
  });

  it('a dynamic stick rests on a held one instead of passing through it', () => {
    const world = createWorld();
    const below = createStick(world, DEFAULT_STICK, { position: vec3(0, 5, 0) });
    below.setHeld(true);
    const turned = quatFromAxisAngle(vec3(0, 1, 0), Math.PI / 2);
    const above = createStick(world, DEFAULT_STICK, { position: vec3(0, 6, 0), rotation: turned });
    stepFor(world, 0.5);
    // Resting across the held stick: centre one thickness (0.2 cm) above the held one's centre.
    expect(above.centerOfMass().y).toBeGreaterThan(5.15);
    expect(above.centerOfMass().y).toBeLessThan(5.3);
  });

  it('setDampingRatio rewrites every hinge damping, matching mapStickToSim', () => {
    const world = createWorld(zeroGravity);
    const stick = createStick(world, DEFAULT_STICK, { position: vec3(0, 5, 0) });
    const play = mapStickToSim(DEFAULT_STICK).jointDamping;
    expect(stick.dampingRatio).toBe(STICK_SIM_TUNING.playDampingRatio);
    for (const c of stick.jointDampings()) expect(c).toBeCloseTo(play, 6);

    stick.setDampingRatio(STICK_SIM_TUNING.settlingDampingRatio);
    const settling = mapStickToSim(DEFAULT_STICK, {
      dampingRatio: STICK_SIM_TUNING.settlingDampingRatio,
    }).jointDamping;
    expect(stick.dampingRatio).toBe(STICK_SIM_TUNING.settlingDampingRatio);
    // Jolt stores floats: compare relative to float32 precision.
    for (const c of stick.jointDampings())
      expect(Math.abs(c - settling) / settling).toBeLessThan(1e-6);
  });

  it('a settling damping ratio drains a bent stick faster than the play ratio', () => {
    // A cantilever: the first segment clamped (kinematic), a tip load for 20 ms, then 20 ms of
    // free ringing. The clamp keeps the energy in bending instead of rigid motion.
    const ringDown = (zeta: number) => {
      const world = createWorld(zeroGravity);
      const stick = createStick(world, DEFAULT_STICK, { position: vec3(0, 5, 0) });
      stick.setDampingRatio(zeta);
      const J = world.jolt;
      world.bodyInterface.SetMotionType(
        stick.segments[0]!.jolt.GetID(),
        J.EMotionType_Kinematic,
        J.EActivation_Activate,
      );
      const off = applyForce(world, stick.segments.at(-1)!, () => vec3(0, forceToSim(0.5), 0));
      stepFor(world, 0.02);
      off();
      const before = stick.elasticEnergy() + stick.kineticEnergy('solver');
      stepFor(world, 0.02);
      return (stick.elasticEnergy() + stick.kineticEnergy('solver')) / before;
    };
    // The clamped cantilever also loses energy numerically at any ζ, so compare the two runs
    // rather than against an analytic decay; deterministic stepping makes the order reliable.
    const play = ringDown(STICK_SIM_TUNING.playDampingRatio);
    const settling = ringDown(STICK_SIM_TUNING.settlingDampingRatio);
    expect(settling).toBeLessThan(0.95 * play);
  });

  it('throws after the stick was removed', () => {
    const world = createWorld(zeroGravity);
    const stick = createStick(world, DEFAULT_STICK, { position: vec3(0, 5, 0) });
    stick.remove();
    expect(() => stick.setHeld(true)).toThrow(/removed/);
    expect(() => stick.setDampingRatio(0.5)).toThrow(/removed/);
  });
});

describe('many freely bending sticks in one world (#87)', () => {
  // The issue's repro, unchanged: 30 sticks, none touching, each snapping towards a bent rest
  // shape. Its axis (sin i, 1, cos i) has length √2, and quatFromAxisAngle used to pass that
  // on as a non-unit quaternion. Three sticks then started at the 1e4 rad/s clamp, and one of
  // them hit stick 19 and turned it NaN at frame 135.
  function buildIssueScene(world: PhysicsWorld) {
    return Array.from({ length: 30 }, (_, i) => {
      const stick = createStick(world, DEFAULT_STICK, {
        position: vec3(15 * (i % 10), 10, 15 * Math.floor(i / 10)),
        rotation: quatFromAxisAngle(vec3(Math.sin(i), 1, Math.cos(i)), 0.1 * i),
      });
      stick.setRestAngles(stick.joints.map((_, k) => 0.05 + 0.01 * ((i + k) % 7)));
      return stick;
    });
  }

  // A stick snapping to these rest angles peaks at ≈ 28 rad/s alone (#87) and ≈ 23 rad/s in this
  // scene; the broken build pinned three sticks at the 1e4 rad/s body clamp. 200 rad/s is far
  // above any real snap here and far below the clamp.
  const MAX_PLAUSIBLE_SPIN = 200; // rad/s

  // Runs the issue's full 200 frames, past the frame-135 NaN it reported: the fixed build must
  // survive the run that failed, not just its first frames (where the clamp already showed).
  // 270 bodies × 3200 substeps: 5–11 s alone, longer under a parallel test run.
  it('stays finite and plausible for 200 frames', { timeout: 60_000 }, () => {
    const world = createWorld(zeroGravity);
    const sticks = buildIssueScene(world);
    let peakSpin = 0;
    for (let frame = 1; frame <= 200; frame++) {
      world.step(); // throws NonFiniteBodyStateError if any body goes NaN
      for (const stick of sticks) {
        for (const segment of stick.segments) {
          const w = segment.angularVelocity();
          peakSpin = Math.max(peakSpin, Math.hypot(w.x, w.y, w.z));
        }
      }
    }
    expect(peakSpin).toBeLessThan(MAX_PLAUSIBLE_SPIN);
    for (const pose of sticks[19]!.segmentPoses()) {
      expect(Number.isFinite(pose.position.x + pose.position.y + pose.position.z)).toBe(true);
    }
  });

  it('starts every stick with its segments joined end to end', () => {
    const world = createWorld(zeroGravity);
    for (const stick of buildIssueScene(world)) {
      const l = stick.params.segmentLength;
      const poses = stick.segmentPoses();
      for (let i = 0; i + 1 < poses.length; i++) {
        const a = poses[i]!.position;
        const b = poses[i + 1]!.position;
        // Jolt stores float32 positions (≈ 1e-5 cm at x ≈ 135 cm); the non-unit rotation put
        // neighbours up to |q|² ≈ 2× too far apart.
        expect(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z)).toBeCloseTo(l, 4);
      }
    }
  });

  it('createStick rejects a non-unit rotation instead of building a broken stick', () => {
    const world = createWorld(zeroGravity);
    const rotation = { x: 0, y: Math.SQRT1_2 * 1.2, z: 0, w: Math.SQRT1_2 * 1.2 };
    expect(() => createStick(world, DEFAULT_STICK, { position: vec3(0, 0, 0), rotation })).toThrow(
      /createStick: rotation must be a unit quaternion/,
    );
    expect(world.bodyCount).toBe(0);
  });
});
