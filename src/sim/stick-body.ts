/**
 * A flexible stick: N rigid Jolt box segments joined by N − 1 spring hinges (ADR 001 §2), built
 * from the parameters `mapStickToSim` computes (#8).
 *
 * - Each segment is a `BoxShape` (convex radius 10% of the half-thickness) with mass and inertia
 *   given explicitly (`EOverrideMassProperties_MassAndInertiaProvided`): physical mass and x/y
 *   inertia, bend-axis (z) inertia × `bendInertiaScale`.
 * - Each hinge sits at the shared end of two neighbours, in `EConstraintSpace_LocalToBodyCOM`,
 *   about the segment z axis (the width direction, i.e. bending about the thin axis). Its motor
 *   runs in `EMotorState_Position` with target angle 0 and a `StiffnessAndDamping` spring
 *   (k = EI/ℓ, c from ζ), which is the beam's bending stiffness.
 * - Neighbouring segments overlap at their joint, so they must not collide: every segment gets
 *   the world's chain group filter, a group ID per stick and its index as subgroup.
 *
 * Everything is in sim units (cm, kg, s). Energies use the **physical** inertia: the inertia
 * scale is a solver tweak and stays out of energy accounting (ADR 001).
 */
import { withTemps } from './jolt-memory';
import { SEGMENT_POSE_STRIDE } from './pose-buffer';
import {
  IDENTITY_QUAT,
  addVec3,
  conjugateQuat,
  rotateVec3,
  toUnitQuat,
  vec3,
  type Quat,
  type Vec3,
} from './math';
import type { StickDefinition } from './stick-definition';
import {
  jointAnglesFromRotations,
  stressRatioPerRadian,
  twistAnglesFromRotations,
} from './tension';
import {
  SEGMENT_BEND_AXIS,
  SEGMENT_LONG_AXIS,
  jointDampingFor,
  mapStickToSim,
  type StickSimOptions,
  type StickSimParameters,
} from './stick-mapping';
import {
  MAX_CHAIN_LINKS,
  OBJECT_LAYER_MOVING,
  applyBodyDefaults,
  type PhysicsWorld,
  type SimBody,
  type SimConstraint,
} from './world';

/** The six-DOF twist joint's y axis: through the thickness. */
const SEGMENT_THICKNESS_AXIS: Vec3 = Object.freeze(vec3(0, 1, 0));
/** Any perpendicular to the hinge axis works as the hinge's zero-angle reference. */
const SEGMENT_NORMAL_AXIS: Vec3 = SEGMENT_LONG_AXIS;
/** Convex radius as a fraction of the half-thickness (ADR 001: ≤ 10%). */
const CONVEX_RADIUS_FRACTION = 0.1;

export interface StickPlacement {
  /** Centre of the stick, cm. */
  readonly position: Vec3;
  /**
   * Orientation of the stick frame (x along the stick, y thickness, z width): a unit quaternion
   * (see `toUnitQuat`; a non-unit one throws).
   */
  readonly rotation?: Quat;
}

export interface CreateStickOptions extends StickPlacement {
  /** Passed to `mapStickToSim` (segment count, inertia scale, damping ratio). */
  readonly sim?: StickSimOptions;
}

/** A segment's pose in sim units. */
export interface SegmentPose {
  readonly position: Vec3;
  readonly rotation: Quat;
}

/** A segmented stick in a {@link PhysicsWorld}. It does not own the world. */
export class SegmentedStick {
  private removed = false;
  private isHeld = false;
  private zeta: number;

  /** @internal Use {@link createStick}. */
  constructor(
    readonly world: PhysicsWorld,
    readonly params: StickSimParameters,
    /** Segments from the −x end to the +x end of the stick frame. */
    readonly segments: readonly SimBody[],
    /** `joints[i]` connects `segments[i]` and `segments[i + 1]`. */
    readonly joints: readonly SimConstraint[],
    readonly collisionGroup: number,
  ) {
    this.zeta = params.dampingRatio;
  }

  /** Whether the stick is held in place (see {@link setHeld}). */
  get held(): boolean {
    return this.isHeld;
  }

  /**
   * Holds the stick where it is, or releases it (#12). A held stick's segments are kinematic and
   * at rest: gravity and contacts do not move them, but dynamic bodies still collide with them.
   * Releasing makes them dynamic again with their current velocities, which for a held stick
   * are zero (or whatever a just-restored snapshot set). Jolt snapshots do not record motion
   * types, so after a restore the owner re-applies this (see `SceneSettler`).
   */
  setHeld(held: boolean): void {
    this.assertAlive();
    const J = this.world.jolt;
    const bodies = this.world.bodyInterface;
    withTemps(J, (t) => {
      const zero = t.vec3(vec3(0, 0, 0));
      for (const segment of this.segments) {
        const id = segment.jolt.GetID();
        if (held) {
          bodies.SetLinearAndAngularVelocity(id, zero, zero);
          bodies.SetMotionType(id, J.EMotionType_Kinematic, J.EActivation_Activate);
        } else {
          bodies.SetMotionType(id, J.EMotionType_Dynamic, J.EActivation_Activate);
        }
      }
    });
    this.isHeld = held;
  }

  /** The hinges' current damping ratio ζ (see {@link setDampingRatio}). */
  get dampingRatio(): number {
    return this.zeta;
  }

  /**
   * Sets the hinges' damping ratio ζ, e.g. `STICK_SIM_TUNING.settlingDampingRatio` while a bomb
   * settles and `playDampingRatio` afterwards (#12). Stiffness is unchanged. Jolt snapshots do not
   * record spring settings, so after a restore the owner re-applies this.
   */
  setDampingRatio(dampingRatio: number): void {
    this.assertAlive();
    const p = this.params;
    const damping = jointDampingFor(p, dampingRatio);
    const J = this.world.jolt;
    if (!p.torsion) {
      for (const joint of this.joints) {
        J.castObject(joint.jolt, J.HingeConstraint).GetMotorSettings().mSpringSettings.mDamping =
          damping;
      }
    } else {
      // Twisting joints (ADR 004): the same formula about the long axis, c_t = ζ·2·√(k_t·I_x/2).
      const twist = dampingRatio * 2 * Math.sqrt((p.twistStiffness * p.segmentInertia.x) / 2);
      for (const joint of this.joints) {
        const six = J.castObject(joint.jolt, J.SixDOFConstraint);
        six.GetMotorSettings(J.SixDOFConstraintSettings_EAxis_RotationZ).mSpringSettings.mDamping =
          damping;
        six.GetMotorSettings(J.SixDOFConstraintSettings_EAxis_RotationX).mSpringSettings.mDamping =
          twist;
      }
    }
    this.zeta = dampingRatio;
  }

  /** The joints' bend spring damping as Jolt has it, sim units; for tests and diagnostics. */
  jointDampings(): number[] {
    const J = this.world.jolt;
    return this.joints.map((joint) =>
      this.params.torsion
        ? J.castObject(joint.jolt, J.SixDOFConstraint).GetMotorSettings(
            J.SixDOFConstraintSettings_EAxis_RotationZ,
          ).mSpringSettings.mDamping
        : J.castObject(joint.jolt, J.HingeConstraint).GetMotorSettings().mSpringSettings.mDamping,
    );
  }

  get isRemoved(): boolean {
    return this.removed;
  }

  /** Current pose of every segment, in order. */
  segmentPoses(): SegmentPose[] {
    return this.segments.map((s) => ({ position: s.position(), rotation: s.rotation() }));
  }

  /** Number of segments (the length of {@link segmentPoses}). */
  get segmentCount(): number {
    return this.segments.length;
  }

  /**
   * Writes the same poses as {@link segmentPoses} into `out`, {@link SEGMENT_POSE_STRIDE} doubles
   * per segment in order, without creating any objects (#36: the render loop calls this every
   * frame). Returns the segment count. `out` needs at least `segmentCount × SEGMENT_POSE_STRIDE`
   * elements; it is reused by the caller, so the values are only valid until the next call.
   */
  readSegmentPoses(out: Float64Array): number {
    this.assertAlive();
    const n = this.segments.length;
    if (out.length < n * SEGMENT_POSE_STRIDE) {
      throw new RangeError(
        `readSegmentPoses: need ${n * SEGMENT_POSE_STRIDE} elements, got ${out.length}`,
      );
    }
    const stride = SEGMENT_POSE_STRIDE; // read once: the loop touches no imports
    for (let i = 0; i < n; i++) {
      const body = this.segments[i]!.jolt;
      const o = i * stride;
      // Jolt getters return views into its memory (jolt-memory.ts): read them right away.
      const p = body.GetPosition();
      out[o] = p.GetX();
      out[o + 1] = p.GetY();
      out[o + 2] = p.GetZ();
      const q = body.GetRotation();
      out[o + 3] = q.GetX();
      out[o + 4] = q.GetY();
      out[o + 5] = q.GetZ();
      out[o + 6] = q.GetW();
    }
    return n;
  }

  /**
   * Bend angle at each joint, rad: the rotation of segment i + 1 relative to segment i about the
   * bend axis (the swing part, if the joint also twists). Positive bends the +x end towards +y.
   */
  jointAngles(): number[] {
    return jointAnglesFromRotations(this.segments.map((s) => s.rotation()));
  }

  /** Twist angle at each joint about the long axis, rad (≈ 0 for hinge joints, which lock it). */
  twistAngles(): number[] {
    return twistAnglesFromRotations(this.segments.map((s) => s.rotation()));
  }

  /**
   * Sets each joint's rest bend angle (the spring's target, rad, same sign as
   * {@link jointAngles}): 0 is straight. A bent rest shape stores no energy, so a stick can be
   * built bent and then tensioned by ramping its rest angles back to 0 (see `weave.ts`).
   * Energies stay measured from straight. Rest twist is always 0.
   */
  setRestAngles(angles: readonly number[]): void {
    if (angles.length !== this.joints.length) {
      throw new RangeError(
        `setRestAngles: expected ${this.joints.length} angles, got ${angles.length}`,
      );
    }
    if (!angles.every(Number.isFinite)) {
      throw new RangeError('setRestAngles: angles must be finite');
    }
    const J = this.world.jolt;
    if (!this.params.torsion) {
      this.joints.forEach((joint, i) => {
        J.castObject(joint.jolt, J.HingeConstraint).SetTargetAngle(angles[i]!);
      });
      return;
    }
    withTemps(J, (t) => {
      const target = t.quat(IDENTITY_QUAT);
      this.joints.forEach((joint, i) => {
        const half = angles[i]! / 2;
        target.Set(0, 0, Math.sin(half), Math.cos(half));
        J.castObject(joint.jolt, J.SixDOFConstraint).SetTargetOrientationCS(target);
      });
    });
  }

  /**
   * Elastic energy stored in each joint's springs, ½·k·θ² (+ ½·k_t·φ² for twist), sim energy
   * units (1e-4 J), in joint order.
   */
  jointEnergies(): number[] {
    const k = this.params.jointStiffness;
    const kt = this.params.twistStiffness;
    const twist = this.params.torsion ? this.twistAngles() : undefined;
    return this.jointAngles().map(
      (theta, i) => 0.5 * k * theta * theta + (twist ? 0.5 * kt * twist[i]! ** 2 : 0),
    );
  }

  /** Elastic energy stored in the joint springs, Σ {@link jointEnergies}, sim energy units. */
  elasticEnergy(): number {
    return this.jointEnergies().reduce((sum, e) => sum + e, 0);
  }

  /**
   * Peak bending stress at each joint as a fraction of birch's modulus of rupture
   * (`MODULUS_OF_RUPTURE_PA`, `tension.ts`): σ = M·c/I with M = k·θ and c = t/2. 1 is where a real stick
   * would snap (the simulation does not break sticks).
   */
  jointStressRatios(): number[] {
    const perRadian = stressRatioPerRadian(this.params);
    return this.jointAngles().map((theta) => Math.abs(theta) * perRadian);
  }

  /**
   * Kinetic energy of all segments, sim energy units (1e-4 J). By default with the **physical**
   * inertia, for energy accounting; `'solver'` uses the scaled bend inertia Jolt integrates, to
   * judge whether the solver state is at rest.
   */
  kineticEnergy(inertiaModel: 'physical' | 'solver' = 'physical'): number {
    const m = this.params.segmentMass;
    const inertia =
      inertiaModel === 'physical' ? this.params.segmentInertiaPhysical : this.params.segmentInertia;
    let ke = 0;
    for (const segment of this.segments) {
      const v = segment.linearVelocity();
      const w = rotateVec3(conjugateQuat(segment.rotation()), segment.angularVelocity());
      ke += 0.5 * m * (v.x * v.x + v.y * v.y + v.z * v.z);
      ke += 0.5 * (inertia.x * w.x * w.x + inertia.y * w.y * w.y + inertia.z * w.z * w.z);
    }
    return ke;
  }

  /** Centre of mass, cm (segments have equal mass). */
  centerOfMass(): Vec3 {
    let sum = vec3(0, 0, 0);
    for (const segment of this.segments) sum = addVec3(sum, segment.position());
    const n = this.segments.length;
    return vec3(sum.x / n, sum.y / n, sum.z / n);
  }

  private assertAlive(): void {
    if (this.removed) throw new Error('SegmentedStick: stick was removed from its world.');
  }

  /** Removes the hinges and segments from the world. Safe to call twice. */
  remove(): void {
    if (this.removed) return;
    this.removed = true;
    for (const joint of this.joints) if (!joint.isRemoved) this.world.removeConstraint(joint);
    for (const segment of this.segments) if (!segment.isRemoved) this.world.removeBody(segment);
  }
}

export { SEGMENT_POSE_STRIDE, jointAnglesFromRotations, twistAnglesFromRotations };

/** Builds a straight segmented stick from `def` at `options.position`. */
export function createStick(
  world: PhysicsWorld,
  def: StickDefinition,
  options: CreateStickOptions,
): SegmentedStick {
  return createStickFromParams(world, mapStickToSim(def, options.sim), options);
}

/**
 * Builds a straight segmented stick from already-mapped `params` at `placement.position`. One
 * segment is allowed here (no joints: a rigid body, such as a tower block, #176); `mapStickToSim`
 * itself never maps fewer than two.
 */
export function createStickFromParams(
  world: PhysicsWorld,
  params: StickSimParameters,
  placement: StickPlacement,
): SegmentedStick {
  const J = world.jolt;
  const rotation = toUnitQuat(placement.rotation ?? IDENTITY_QUAT, 'createStick');
  const n = params.segmentCount;
  const l = params.segmentLength;
  const h = params.segmentHalfExtents;
  if (!Number.isInteger(n) || n < 1) {
    throw new RangeError(`createStick: at least one segment (got ${n})`);
  }
  if (n > MAX_CHAIN_LINKS) {
    // The world's chain filter has one subgroup per link; more would read past its table.
    throw new RangeError(`createStick: at most ${MAX_CHAIN_LINKS} segments (got ${n})`);
  }
  const group = world.allocateCollisionGroup();
  const filter = world.chainGroupFilter;

  const segments: SimBody[] = [];
  const joints: SimConstraint[] = [];
  try {
    for (let i = 0; i < n; i++) {
      const local = vec3(-params.length / 2 + l * (i + 0.5), 0, 0);
      const position = addVec3(placement.position, rotateVec3(rotation, local));
      segments.push(
        withTemps(J, (t) => {
          const shape = new J.BoxShape(t.vec3(h), CONVEX_RADIUS_FRACTION * h.y);
          const settings = t.keep(
            new J.BodyCreationSettings(
              shape,
              t.rvec3(position),
              t.quat(rotation),
              J.EMotionType_Dynamic,
              OBJECT_LAYER_MOVING,
            ),
          );
          applyBodyDefaults(settings);
          settings.mFriction = params.friction;
          settings.mRestitution = params.restitution;
          settings.mOverrideMassProperties = J.EOverrideMassProperties_MassAndInertiaProvided;
          settings.mMassPropertiesOverride.mMass = params.segmentMass;
          // sScaleVec3 returns a diagonal matrix; assigning copies it into the settings.
          settings.mMassPropertiesOverride.mInertia = J.Mat44.prototype.sScaleVec3(
            t.vec3(params.segmentInertia),
          );
          settings.mCollisionGroup.SetGroupFilter(filter);
          settings.mCollisionGroup.SetGroupID(group);
          settings.mCollisionGroup.SetSubGroupID(i);
          return world.addBodyFromSettings(settings, `stick ${group} segment ${i}`);
        }),
      );
    }

    for (let i = 0; i + 1 < n; i++) {
      const a = segments[i]!;
      const b = segments[i + 1]!;
      if (params.torsion) {
        joints.push(world.addConstraint(createTwistJoint(J, params, a, b), [a, b]));
        continue;
      }
      const constraint = withTemps(J, (t) => {
        const s = t.keep(new J.HingeConstraintSettings());
        s.mSpace = J.EConstraintSpace_LocalToBodyCOM;
        s.mPoint1 = t.rvec3(vec3(l / 2, 0, 0));
        s.mPoint2 = t.rvec3(vec3(-l / 2, 0, 0));
        s.mHingeAxis1 = t.vec3(SEGMENT_BEND_AXIS);
        s.mHingeAxis2 = t.vec3(SEGMENT_BEND_AXIS);
        s.mNormalAxis1 = t.vec3(SEGMENT_NORMAL_AXIS);
        s.mNormalAxis2 = t.vec3(SEGMENT_NORMAL_AXIS);
        const spring = s.mMotorSettings.mSpringSettings;
        spring.mMode = J.ESpringMode_StiffnessAndDamping;
        spring.mStiffness = params.jointStiffness;
        spring.mDamping = params.jointDamping;
        const hinge = J.castObject(s.Create(a.jolt, b.jolt), J.HingeConstraint);
        try {
          hinge.SetMotorState(J.EMotorState_Position);
          hinge.SetTargetAngle(0);
        } catch (error) {
          J.destroy(hinge); // not yet owned by the world
          throw error;
        }
        return hinge;
      });
      joints.push(world.addConstraint(constraint, [a, b]));
    }
  } catch (error) {
    for (const joint of joints) world.removeConstraint(joint);
    for (const segment of segments) world.removeBody(segment);
    throw error;
  }

  return new SegmentedStick(world, params, segments, joints, group);
}

/**
 * A joint that bends about z and twists about x on springs (ADR 004): a six-DOF constraint with
 * every translation and the stiff width-wise bend (y) locked, and position motors with
 * `StiffnessAndDamping` springs on x (k_t = GJ/ℓ) and z (k = EI/ℓ). Same anchors and space as
 * the hinge.
 */
function createTwistJoint(
  J: PhysicsWorld['jolt'],
  params: StickSimParameters,
  a: SimBody,
  b: SimBody,
) {
  const l = params.segmentLength;
  return withTemps(J, (t) => {
    const s = t.keep(new J.SixDOFConstraintSettings());
    s.mSpace = J.EConstraintSpace_LocalToBodyCOM;
    s.mPosition1 = t.rvec3(vec3(l / 2, 0, 0));
    s.mPosition2 = t.rvec3(vec3(-l / 2, 0, 0));
    s.mAxisX1 = t.vec3(SEGMENT_LONG_AXIS);
    s.mAxisY1 = t.vec3(SEGMENT_THICKNESS_AXIS);
    s.mAxisX2 = t.vec3(SEGMENT_LONG_AXIS);
    s.mAxisY2 = t.vec3(SEGMENT_THICKNESS_AXIS);
    s.MakeFixedAxis(J.SixDOFConstraintSettings_EAxis_TranslationX);
    s.MakeFixedAxis(J.SixDOFConstraintSettings_EAxis_TranslationY);
    s.MakeFixedAxis(J.SixDOFConstraintSettings_EAxis_TranslationZ);
    s.MakeFreeAxis(J.SixDOFConstraintSettings_EAxis_RotationX);
    s.MakeFixedAxis(J.SixDOFConstraintSettings_EAxis_RotationY);
    s.MakeFreeAxis(J.SixDOFConstraintSettings_EAxis_RotationZ);
    const springs: [typeof J.SixDOFConstraintSettings_EAxis_RotationX, number, number][] = [
      [J.SixDOFConstraintSettings_EAxis_RotationX, params.twistStiffness, params.twistDamping],
      [J.SixDOFConstraintSettings_EAxis_RotationZ, params.jointStiffness, params.jointDamping],
    ];
    for (const [axis, stiffness, damping] of springs) {
      const spring = s.get_mMotorSettings(axis).mSpringSettings;
      spring.mMode = J.ESpringMode_StiffnessAndDamping;
      spring.mStiffness = stiffness;
      spring.mDamping = damping;
    }
    const joint = J.castObject(s.Create(a.jolt, b.jolt), J.SixDOFConstraint);
    try {
      joint.SetMotorState(J.SixDOFConstraintSettings_EAxis_RotationX, J.EMotorState_Position);
      joint.SetMotorState(J.SixDOFConstraintSettings_EAxis_RotationZ, J.EMotorState_Position);
      joint.SetTargetOrientationCS(t.quat(IDENTITY_QUAT));
    } catch (error) {
      J.destroy(joint); // not yet owned by the world
      throw error;
    }
    return joint;
  });
}
