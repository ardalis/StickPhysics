// Jolt adapter: segments are rigid boxes joined by hinge constraints whose position motor uses a
// StiffnessAndDamping spring (an implicit angular spring in N·m/rad).
import initJolt from 'jolt-physics';
import type {
  BodySpec,
  Engine,
  HingeSpec,
  PhysicsWorld,
  Quat,
  Vec3,
  WorldSpec,
} from '../engine.ts';

type JoltModule = Awaited<ReturnType<typeof initJolt>>;
type JBody = InstanceType<JoltModule['Body']>;

const LAYER_STATIC = 0;
const LAYER_MOVING = 1;
const MAX_CHAIN_LENGTH = 64;

export interface JoltOptions {
  velocitySteps?: number;
  positionSteps?: number;
  /** Fraction of position error corrected per step (Jolt default 0.2). */
  baumgarte?: number;
}

export function joltEngine(options: JoltOptions = {}): Engine {
  let J: JoltModule | undefined;
  return {
    id: 'jolt',
    packageName: 'jolt-physics',
    async init() {
      J = await initJolt();
    },
    createWorld(spec: WorldSpec): PhysicsWorld {
      if (!J) throw new Error('init() first');
      return new JoltWorld(J, spec, options);
    },
  };
}

class JoltWorld implements PhysicsWorld {
  private readonly J: JoltModule;
  private readonly jolt: InstanceType<JoltModule['JoltInterface']>;
  private readonly bi: InstanceType<JoltModule['BodyInterface']>;
  private readonly system: InstanceType<JoltModule['PhysicsSystem']>;
  private readonly bodies: JBody[] = [];
  private readonly forces = new Map<number, Vec3>();
  private readonly kinematicTargets = new Map<number, Vec3>();
  private readonly groupFilter: InstanceType<JoltModule['GroupFilterTable']>;
  private readonly spec: WorldSpec;
  // Reused per-step temporaries: every `new J.Vec3` is WASM heap memory until destroyed.
  private readonly tmpForce: InstanceType<JoltModule['Vec3']>;
  private readonly tmpPos: InstanceType<JoltModule['RVec3']>;

  constructor(J: JoltModule, spec: WorldSpec, options: JoltOptions) {
    this.J = J;
    this.spec = spec;
    const settings = new J.JoltSettings();
    const objectFilter = new J.ObjectLayerPairFilterTable(2);
    objectFilter.EnableCollision(LAYER_STATIC, LAYER_MOVING);
    objectFilter.EnableCollision(LAYER_MOVING, LAYER_MOVING);
    const bpInterface = new J.BroadPhaseLayerInterfaceTable(2, 2);
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_STATIC, new J.BroadPhaseLayer(0));
    bpInterface.MapObjectToBroadPhaseLayer(LAYER_MOVING, new J.BroadPhaseLayer(1));
    settings.mObjectLayerPairFilter = objectFilter;
    settings.mBroadPhaseLayerInterface = bpInterface;
    settings.mObjectVsBroadPhaseLayerFilter = new J.ObjectVsBroadPhaseLayerFilterTable(
      settings.mBroadPhaseLayerInterface,
      2,
      settings.mObjectLayerPairFilter,
      2,
    );
    this.jolt = new J.JoltInterface(settings);
    J.destroy(settings);
    this.system = this.jolt.GetPhysicsSystem();
    this.bi = this.system.GetBodyInterface();
    const gravity = new J.Vec3(spec.gravity.x, spec.gravity.y, spec.gravity.z);
    this.system.SetGravity(gravity);
    J.destroy(gravity);

    // Jolt's defaults assume 1 unit = 1 m and objects ~1 m. Scale the length tolerances to
    // the stick (characteristicLength = 1 cm in sim units), and never sleep.
    const ps = this.system.GetPhysicsSettings();
    const c = spec.characteristicLength;
    ps.mPenetrationSlop = 0.01 * c; // 0.1 mm
    ps.mSpeculativeContactDistance = 0.1 * c; // 1 mm
    ps.mLinearCastThreshold = 0.1 * c;
    ps.mManifoldTolerance = 0.001 * c;
    ps.mMaxPenetrationDistance = 0.2 * c;
    ps.mAllowSleeping = false;
    if (options.velocitySteps) ps.mNumVelocitySteps = options.velocitySteps;
    if (options.positionSteps !== undefined) ps.mNumPositionSteps = options.positionSteps;
    if (options.baumgarte !== undefined) ps.mBaumgarte = options.baumgarte;
    this.system.SetPhysicsSettings(ps);

    this.tmpForce = new J.Vec3(0, 0, 0);
    this.tmpPos = new J.RVec3(0, 0, 0);
    this.groupFilter = new J.GroupFilterTable(MAX_CHAIN_LENGTH);
    for (let i = 0; i + 1 < MAX_CHAIN_LENGTH; i++) this.groupFilter.DisableCollision(i, i + 1);
  }

  /**
   * Jolt's WebIDL binding copies value types (Vec3, RVec3, Quat) passed to constructors and
   * setters, so each `new` here is WASM heap memory that must be destroyed afterwards.
   */
  private temps<T>(make: (keep: <V>(v: V) => V) => T): T {
    const made: unknown[] = [];
    try {
      return make((v) => {
        made.push(v);
        return v;
      });
    } finally {
      for (const v of made) this.J.destroy(v);
    }
  }

  addBody(spec: BodySpec): number {
    return this.temps((t) => this.addBodyWith(spec, t));
  }

  private addBodyWith(spec: BodySpec, t: <V>(v: V) => V): number {
    const J = this.J;
    let shape;
    if (spec.shape.type === 'box') {
      const h = spec.shape.halfExtents;
      // Convex radius must stay well under the 1 mm half-thickness.
      const radius = Math.min(h.x, h.y, h.z) * 0.1;
      shape = new J.BoxShape(t(new J.Vec3(h.x, h.y, h.z)), radius);
    } else {
      // Jolt capsules lie along local y; wrap in a rotation so the axis is local z.
      const capsule = new J.CapsuleShapeSettings(spec.shape.halfLength, spec.shape.radius);
      const rotated = new J.RotatedTranslatedShapeSettings(
        t(new J.Vec3(0, 0, 0)),
        t(new J.Quat(Math.SQRT1_2, 0, 0, Math.SQRT1_2)),
        capsule,
      );
      shape = rotated.Create().Get();
    }
    const motion =
      spec.kind === 'dynamic'
        ? J.EMotionType_Dynamic
        : spec.kind === 'fixed'
          ? J.EMotionType_Static
          : J.EMotionType_Kinematic;
    const layer = spec.kind === 'fixed' ? LAYER_STATIC : LAYER_MOVING;
    const q = spec.rotation ?? { x: 0, y: 0, z: 0, w: 1 };
    const cs = new J.BodyCreationSettings(
      shape,
      t(new J.RVec3(spec.position.x, spec.position.y, spec.position.z)),
      t(new J.Quat(q.x, q.y, q.z, q.w)),
      motion,
      layer,
    );
    cs.mFriction = spec.friction;
    cs.mRestitution = spec.restitution;
    cs.mAllowSleeping = false;
    // Defaults clamp to 500 units/s and 47 rad/s, too low for a released stick in cm units.
    cs.mMaxLinearVelocity = this.spec.maxSpeed;
    cs.mMaxAngularVelocity = 1e4;
    // Jolt defaults to 0.05/s linear and angular body damping; Rapier and cannon-es use 0 here.
    cs.mLinearDamping = 0;
    cs.mAngularDamping = 0;
    if (spec.kind === 'dynamic' && spec.mass !== undefined) {
      if (spec.inertia) {
        cs.mOverrideMassProperties = J.EOverrideMassProperties_MassAndInertiaProvided;
        const diag = t(new J.Vec3(spec.inertia.x, spec.inertia.y, spec.inertia.z));
        cs.mMassPropertiesOverride.mInertia = J.Mat44.prototype.sScaleVec3(diag);
      } else {
        cs.mOverrideMassProperties = J.EOverrideMassProperties_CalculateInertia;
      }
      cs.mMassPropertiesOverride.mMass = spec.mass;
    }
    if (spec.chain) {
      cs.mCollisionGroup.SetGroupFilter(this.groupFilter);
      cs.mCollisionGroup.SetGroupID(spec.chain.group);
      cs.mCollisionGroup.SetSubGroupID(spec.chain.index);
    }
    const body = this.bi.CreateBody(cs);
    J.destroy(cs);
    this.bi.AddBody(body.GetID(), J.EActivation_Activate);
    this.bodies.push(body);
    return this.bodies.length - 1;
  }

  addHinge(spec: HingeSpec): void {
    this.temps((t) => this.addHingeWith(spec, t));
  }

  private addHingeWith(spec: HingeSpec, t: <V>(v: V) => V): void {
    const J = this.J;
    const a = this.get(spec.a);
    const b = this.get(spec.b);
    const s = new J.HingeConstraintSettings();
    s.mSpace = J.EConstraintSpace_LocalToBodyCOM;
    s.mPoint1 = t(new J.RVec3(spec.anchorA.x, spec.anchorA.y, spec.anchorA.z));
    s.mPoint2 = t(new J.RVec3(spec.anchorB.x, spec.anchorB.y, spec.anchorB.z));
    const axis = t(new J.Vec3(spec.axis.x, spec.axis.y, spec.axis.z));
    // Any axis perpendicular to the hinge axis works as the normal (zero-angle reference).
    const normal = t(Math.abs(spec.axis.x) < 0.9 ? new J.Vec3(1, 0, 0) : new J.Vec3(0, 1, 0));
    s.mHingeAxis1 = axis;
    s.mHingeAxis2 = axis;
    s.mNormalAxis1 = normal;
    s.mNormalAxis2 = normal;
    const spring = s.mMotorSettings.mSpringSettings;
    spring.mMode = J.ESpringMode_StiffnessAndDamping;
    spring.mStiffness = spec.stiffness;
    spring.mDamping = spec.damping;
    const constraint = J.castObject(s.Create(a, b), J.HingeConstraint);
    J.destroy(s);
    constraint.SetMotorState(J.EMotorState_Position);
    constraint.SetTargetAngle(0);
    this.system.AddConstraint(constraint);
  }

  setForce(body: number, force: Vec3): void {
    this.forces.set(body, force); // Jolt clears forces every step; re-applied in step()
  }

  moveKinematic(body: number, position: Vec3): void {
    this.kinematicTargets.set(body, position);
  }

  removeBody(body: number): void {
    const id = this.get(body).GetID();
    this.bi.RemoveBody(id);
    this.bi.DestroyBody(id);
    this.forces.delete(body);
  }

  step(): void {
    const J = this.J;
    const n = this.spec.substeps;
    const h = this.spec.dt / n;
    const starts = new Map<number, Vec3>();
    for (const i of this.kinematicTargets.keys()) starts.set(i, this.position(i));
    // One Jolt.Step per substep: Step(dt, many collision steps) exhausts Jolt's job pool
    // ("No jobs available, stalling!") beyond ~64 steps. Forces are cleared after every Step.
    for (let s = 0; s < n; s++) {
      for (const [i, f] of this.forces) {
        this.tmpForce.Set(f.x, f.y, f.z);
        this.bi.AddForce(this.get(i).GetID(), this.tmpForce, J.EActivation_Activate);
      }
      const a = (s + 1) / n;
      for (const [i, p] of this.kinematicTargets) {
        const body = this.get(i);
        const p0 = starts.get(i)!;
        this.tmpPos.Set(p0.x + (p.x - p0.x) * a, p0.y + (p.y - p0.y) * a, p0.z + (p.z - p0.z) * a);
        this.bi.MoveKinematic(body.GetID(), this.tmpPos, body.GetRotation(), h);
      }
      this.jolt.Step(h, 1);
    }
    for (const i of this.kinematicTargets.keys()) {
      this.tmpForce.Set(0, 0, 0);
      this.bi.SetLinearVelocity(this.get(i).GetID(), this.tmpForce);
    }
    this.kinematicTargets.clear();
  }

  position(body: number): Vec3 {
    const p = this.get(body).GetPosition();
    return { x: p.GetX(), y: p.GetY(), z: p.GetZ() };
  }
  rotation(body: number): Quat {
    const q = this.get(body).GetRotation();
    return { x: q.GetX(), y: q.GetY(), z: q.GetZ(), w: q.GetW() };
  }
  linearVelocity(body: number): Vec3 {
    const v = this.get(body).GetLinearVelocity();
    return { x: v.GetX(), y: v.GetY(), z: v.GetZ() };
  }
  angularVelocity(body: number): Vec3 {
    const v = this.get(body).GetAngularVelocity();
    return { x: v.GetX(), y: v.GetY(), z: v.GetZ() };
  }
  dispose(): void {
    this.J.destroy(this.tmpForce);
    this.J.destroy(this.tmpPos);
    this.J.destroy(this.jolt);
  }

  private get(i: number): JBody {
    const b = this.bodies[i];
    if (!b) throw new Error(`no body ${i}`);
    return b;
  }
}
