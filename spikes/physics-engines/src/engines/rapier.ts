// Rapier adapter: segments are rigid cuboids, bending joints are revolute impulse joints whose
// position motor (ForceBased model) acts as an implicit angular spring.
import type RAPIER_NS from '@dimforge/rapier3d-compat';
import type {
  BodySpec,
  Engine,
  HingeSpec,
  PhysicsWorld,
  Quat,
  Vec3,
  WorldSpec,
} from '../engine.ts';

type Rapier = typeof RAPIER_NS;

export interface RapierOptions {
  id: string;
  packageName: string;
  load: () => Promise<Rapier>;
  /** Rapier's default motor model scales stiffness by effective mass; ForceBased does not. */
  motorModel?: 'force' | 'acceleration';
  solverIterations?: number;
  /**
   * Rapier contacts are soft constraints with a mass-independent natural frequency (default
   * 30 Hz). For a 0.16 g segment that is ~6 N/m of contact stiffness, so heavy loads push
   * light bodies through supports unless this is raised.
   */
  contactNaturalFrequency?: number;
}

export function rapierEngine(options: RapierOptions): Engine {
  let R: Rapier | undefined;
  return {
    id: options.id,
    packageName: options.packageName,
    async init() {
      R = await options.load();
      await R.init();
    },
    createWorld(spec: WorldSpec): PhysicsWorld {
      if (!R) throw new Error('init() first');
      return new RapierWorld(R, spec, options);
    },
  };
}

class RapierWorld implements PhysicsWorld {
  private readonly R: Rapier;
  private readonly world: RAPIER_NS.World;
  private readonly bodies: RAPIER_NS.RigidBody[] = [];
  private readonly substeps: number;
  private readonly motorModel: RAPIER_NS.MotorModel;
  private readonly kinematicTargets = new Map<number, Vec3>();

  constructor(R: Rapier, spec: WorldSpec, options: RapierOptions) {
    this.R = R;
    this.world = new R.World(spec.gravity);
    this.substeps = spec.substeps;
    this.world.timestep = spec.dt / spec.substeps;
    // Tolerances (allowed penetration, prediction distance, sleep thresholds) scale with this.
    this.world.lengthUnit = spec.characteristicLength;
    if (options.solverIterations) {
      this.world.integrationParameters.numSolverIterations = options.solverIterations;
    }
    if (options.contactNaturalFrequency) {
      this.world.integrationParameters.contact_natural_frequency = options.contactNaturalFrequency;
    }
    this.motorModel =
      options.motorModel === 'acceleration'
        ? R.MotorModel.AccelerationBased
        : R.MotorModel.ForceBased;
  }

  addBody(spec: BodySpec): number {
    const R = this.R;
    const desc =
      spec.kind === 'dynamic'
        ? R.RigidBodyDesc.dynamic()
        : spec.kind === 'fixed'
          ? R.RigidBodyDesc.fixed()
          : R.RigidBodyDesc.kinematicPositionBased();
    desc.setTranslation(spec.position.x, spec.position.y, spec.position.z);
    if (spec.rotation) desc.setRotation(spec.rotation);
    desc.setCanSleep(false); // sleeping would hide creep and jitter
    const body = this.world.createRigidBody(desc);
    let collider: RAPIER_NS.ColliderDesc;
    if (spec.shape.type === 'box') {
      const h = spec.shape.halfExtents;
      collider = R.ColliderDesc.cuboid(h.x, h.y, h.z);
    } else {
      // Rapier capsules lie along local y; rotate the collider so the axis is local z.
      collider = R.ColliderDesc.capsule(spec.shape.halfLength, spec.shape.radius).setRotation({
        x: Math.SQRT1_2,
        y: 0,
        z: 0,
        w: Math.SQRT1_2,
      });
    }
    collider.setFriction(spec.friction).setRestitution(spec.restitution);
    if (spec.kind === 'dynamic' && spec.mass !== undefined) {
      if (spec.inertia) {
        collider.setMassProperties(spec.mass, { x: 0, y: 0, z: 0 }, spec.inertia, {
          x: 0,
          y: 0,
          z: 0,
          w: 1,
        });
      } else {
        collider.setMass(spec.mass);
      }
    }
    this.world.createCollider(collider, body);
    this.bodies.push(body);
    return this.bodies.length - 1;
  }

  addHinge(spec: HingeSpec): void {
    const R = this.R;
    const data = R.JointData.revolute(spec.anchorA, spec.anchorB, spec.axis);
    const joint = this.world.createImpulseJoint(
      data,
      this.get(spec.a),
      this.get(spec.b),
      true,
    ) as RAPIER_NS.RevoluteImpulseJoint;
    joint.setContactsEnabled(false); // neighbors share an end face
    joint.configureMotorModel(this.motorModel);
    joint.configureMotorPosition(0, spec.stiffness, spec.damping);
  }

  setForce(body: number, force: Vec3): void {
    const b = this.get(body);
    b.resetForces(true);
    b.addForce(force, true); // Rapier keeps user forces until they are reset
  }

  moveKinematic(body: number, position: Vec3): void {
    this.kinematicTargets.set(body, position);
  }

  removeBody(body: number): void {
    this.world.removeRigidBody(this.get(body));
  }

  step(): void {
    // Kinematic targets are spread over the substeps so the body moves at a steady speed.
    const starts = new Map<number, Vec3>();
    for (const i of this.kinematicTargets.keys()) starts.set(i, this.position(i));
    for (let s = 0; s < this.substeps; s++) {
      const a = (s + 1) / this.substeps;
      for (const [i, p] of this.kinematicTargets) {
        const p0 = starts.get(i)!;
        this.get(i).setNextKinematicTranslation({
          x: p0.x + (p.x - p0.x) * a,
          y: p0.y + (p.y - p0.y) * a,
          z: p0.z + (p.z - p0.z) * a,
        });
      }
      this.world.step();
    }
    this.kinematicTargets.clear();
  }

  position(body: number): Vec3 {
    return this.get(body).translation();
  }
  rotation(body: number): Quat {
    return this.get(body).rotation();
  }
  linearVelocity(body: number): Vec3 {
    return this.get(body).linvel();
  }
  angularVelocity(body: number): Vec3 {
    return this.get(body).angvel();
  }
  dispose(): void {
    this.world.free();
  }

  private get(i: number): RAPIER_NS.RigidBody {
    const b = this.bodies[i];
    if (!b) throw new Error(`no body ${i}`);
    return b;
  }
}
