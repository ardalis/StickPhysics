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
import {
  IDENTITY_QUAT,
  addVec3,
  conjugateQuat,
  multiplyQuat,
  rotateVec3,
  vec3,
  type Quat,
  type Vec3,
} from './math';
import type { StickDefinition } from './stick-definition';
import { angularStiffnessFromSim } from './units';
import {
  SEGMENT_BEND_AXIS,
  SEGMENT_LONG_AXIS,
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
/** Modulus of rupture used by {@link SegmentedStick.jointStressRatios}, Pa (birch, domain skill). */
export const MODULUS_OF_RUPTURE_PA = 100e6;
/** Convex radius as a fraction of the half-thickness (ADR 001: ≤ 10%). */
const CONVEX_RADIUS_FRACTION = 0.1;

export interface StickPlacement {
  /** Centre of the stick, cm. */
  readonly position: Vec3;
  /** Orientation of the stick frame (x along the stick, y thickness, z width). */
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

  /** @internal Use {@link createStick}. */
  constructor(
    readonly world: PhysicsWorld,
    readonly params: StickSimParameters,
    /** Segments from the −x end to the +x end of the stick frame. */
    readonly segments: readonly SimBody[],
    /** `joints[i]` connects `segments[i]` and `segments[i + 1]`. */
    readonly joints: readonly SimConstraint[],
    readonly collisionGroup: number,
  ) {}

  get isRemoved(): boolean {
    return this.removed;
  }

  /** Current pose of every segment, in order. */
  segmentPoses(): SegmentPose[] {
    return this.segments.map((s) => ({ position: s.position(), rotation: s.rotation() }));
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
   * Changes the joints' damping ratio ζ at run time (e.g. from
   * `STICK_SIM_TUNING.settlingDampingRatio` while settling back to the definition's play value),
   * with the same formula as `mapStickToSim`. {@link params} keeps the ratio it was built with.
   */
  setDampingRatio(dampingRatio: number): void {
    if (!(dampingRatio >= 0) || !Number.isFinite(dampingRatio)) {
      throw new RangeError(`setDampingRatio: ζ must be a finite number ≥ 0, got ${dampingRatio}`);
    }
    const p = this.params;
    // c = ζ·2·√(k·I/2) with the solver inertia (as in mapStickToSim).
    const bend = dampingRatio * 2 * Math.sqrt((p.jointStiffness * p.segmentInertia.z) / 2);
    const twist = dampingRatio * 2 * Math.sqrt((p.twistStiffness * p.segmentInertia.x) / 2);
    const J = this.world.jolt;
    for (const joint of this.joints) {
      if (!p.torsion) {
        J.castObject(joint.jolt, J.HingeConstraint).GetMotorSettings().mSpringSettings.mDamping =
          bend;
        continue;
      }
      const six = J.castObject(joint.jolt, J.SixDOFConstraint);
      six.GetMotorSettings(J.SixDOFConstraintSettings_EAxis_RotationZ).mSpringSettings.mDamping =
        bend;
      six.GetMotorSettings(J.SixDOFConstraintSettings_EAxis_RotationX).mSpringSettings.mDamping =
        twist;
    }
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
   * ({@link MODULUS_OF_RUPTURE_PA}): σ = M·c/I with M = k·θ and c = t/2. 1 is where a real stick
   * would snap (the simulation does not break sticks).
   */
  jointStressRatios(): number[] {
    const si = this.params.si;
    const k = angularStiffnessFromSim(this.params.jointStiffness); // N·m/rad
    const c = si.thickness / 2;
    return this.jointAngles().map(
      (theta) => (Math.abs(k * theta) * c) / si.secondMomentOfArea / MODULUS_OF_RUPTURE_PA,
    );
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

  /** Removes the hinges and segments from the world. Safe to call twice. */
  remove(): void {
    if (this.removed) return;
    this.removed = true;
    for (const joint of this.joints) if (!joint.isRemoved) this.world.removeConstraint(joint);
    for (const segment of this.segments) if (!segment.isRemoved) this.world.removeBody(segment);
  }
}

/**
 * Splits the relative rotation of consecutive segments into swing · twist, with the twist about
 * the segment x (long) axis, as Jolt's six-DOF constraint does. q and −q fold to the same angles.
 */
function swingTwist(a: Quat, b: Quat): { bend: number; twist: number } {
  const rel = multiplyQuat(conjugateQuat(a), b);
  const sign = rel.w < 0 ? -1 : 1;
  const tx = sign * rel.x;
  const tw = sign * rel.w;
  const twist = 2 * Math.atan2(tx, tw);
  const n = Math.hypot(tx, tw);
  if (n < 1e-12) return { bend: Math.PI, twist }; // a half turn of swing; never in practice
  // swing = rel · twist⁻¹ with twist = (tx, 0, 0, tw)/n; only its z and w parts are needed.
  const qx = tx / n;
  const qw = tw / n;
  const sz = sign * (rel.z * qw + rel.y * qx);
  const sw = sign * (rel.w * qw + rel.x * qx);
  return { bend: 2 * Math.atan2(sz, sw), twist };
}

/** Bend angle about the segment z axis between consecutive rotations (the swing part), rad. */
export function jointAnglesFromRotations(rotations: readonly Quat[]): number[] {
  const angles: number[] = [];
  for (let i = 0; i + 1 < rotations.length; i++) {
    angles.push(swingTwist(rotations[i]!, rotations[i + 1]!).bend);
  }
  return angles;
}

/** Twist angle about the segment x axis between consecutive rotations, rad. */
export function twistAnglesFromRotations(rotations: readonly Quat[]): number[] {
  const angles: number[] = [];
  for (let i = 0; i + 1 < rotations.length; i++) {
    angles.push(swingTwist(rotations[i]!, rotations[i + 1]!).twist);
  }
  return angles;
}

/** Builds a straight segmented stick from `def` at `options.position`. */
export function createStick(
  world: PhysicsWorld,
  def: StickDefinition,
  options: CreateStickOptions,
): SegmentedStick {
  const params = mapStickToSim(def, options.sim);
  const J = world.jolt;
  const rotation = options.rotation ?? IDENTITY_QUAT;
  const n = params.segmentCount;
  const l = params.segmentLength;
  const h = params.segmentHalfExtents;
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
      const position = addVec3(options.position, rotateVec3(rotation, local));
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
          return world.addBodyFromSettings(settings);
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
 * A joint that bends about z and twists about x on springs (ADR 003): a six-DOF constraint with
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
