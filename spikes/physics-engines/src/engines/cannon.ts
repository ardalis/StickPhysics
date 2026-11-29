// cannon-es adapter: pure JS baseline. cannon-es has no joint springs, so each hinge applies an
// explicit spring-damper torque before every substep. Explicit springs are only stable when
// the substep is well under 2/ω of the stiffest joint, which is the point of including it.
import * as CANNON from 'cannon-es';
import {
  conjugate,
  quatMul,
  rotate,
  type BodySpec,
  type Engine,
  type HingeSpec,
  type PhysicsWorld,
  type Quat,
  type Vec3,
  type WorldSpec,
} from '../engine.ts';

export function cannonEngine(): Engine {
  return {
    id: 'cannon-es',
    packageName: 'cannon-es',
    async init() {},
    createWorld(spec: WorldSpec): PhysicsWorld {
      return new CannonWorld(spec);
    },
  };
}

interface Spring {
  a: CANNON.Body;
  b: CANNON.Body;
  axis: Vec3;
  k: number;
  c: number;
}

class CannonWorld implements PhysicsWorld {
  private readonly world: CANNON.World;
  private readonly bodies: CANNON.Body[] = [];
  private readonly springs: Spring[] = [];
  private readonly forces = new Map<number, Vec3>();
  private readonly kinematicTargets = new Map<number, Vec3>();
  private readonly spec: WorldSpec;

  constructor(spec: WorldSpec) {
    this.spec = spec;
    this.world = new CANNON.World({
      gravity: new CANNON.Vec3(spec.gravity.x, spec.gravity.y, spec.gravity.z),
    });
    this.world.allowSleep = false;
    (this.world.solver as CANNON.GSSolver).iterations = 20;
  }

  addBody(spec: BodySpec): number {
    const type =
      spec.kind === 'dynamic'
        ? CANNON.Body.DYNAMIC
        : spec.kind === 'fixed'
          ? CANNON.Body.STATIC
          : CANNON.Body.KINEMATIC;
    // Per-body materials multiply (0.4 × 0.4 = 0.16), so use the world default contact
    // material instead. Every body in these experiments shares one friction/restitution.
    this.world.defaultContactMaterial.friction = spec.friction;
    this.world.defaultContactMaterial.restitution = spec.restitution;
    const body = new CANNON.Body({
      type,
      mass: spec.kind === 'dynamic' ? (spec.mass ?? 1) : 0,
      position: new CANNON.Vec3(spec.position.x, spec.position.y, spec.position.z),
    });
    if (spec.rotation)
      body.quaternion.set(spec.rotation.x, spec.rotation.y, spec.rotation.z, spec.rotation.w);
    if (spec.shape.type === 'box') {
      const h = spec.shape.halfExtents;
      body.addShape(new CANNON.Box(new CANNON.Vec3(h.x, h.y, h.z)));
    } else {
      // A cylinder (cannon-es has no capsule) rotated so its axis is local z.
      const { radius, halfLength } = spec.shape;
      const cyl = new CANNON.Cylinder(radius, radius, 2 * halfLength, 12);
      body.addShape(
        cyl,
        new CANNON.Vec3(),
        new CANNON.Quaternion(Math.SQRT1_2, 0, 0, Math.SQRT1_2),
      );
    }
    if (spec.inertia) throw new Error('cannon-es adapter: inertia override not supported');
    this.world.addBody(body);
    this.bodies.push(body);
    return this.bodies.length - 1;
  }

  addHinge(spec: HingeSpec): void {
    const a = this.get(spec.a);
    const b = this.get(spec.b);
    const axis = new CANNON.Vec3(spec.axis.x, spec.axis.y, spec.axis.z);
    this.world.addConstraint(
      new CANNON.HingeConstraint(a, b, {
        pivotA: new CANNON.Vec3(spec.anchorA.x, spec.anchorA.y, spec.anchorA.z),
        pivotB: new CANNON.Vec3(spec.anchorB.x, spec.anchorB.y, spec.anchorB.z),
        axisA: axis,
        axisB: axis,
        collideConnected: false,
      }),
    );
    this.springs.push({ a, b, axis: spec.axis, k: spec.stiffness, c: spec.damping });
  }

  setForce(body: number, force: Vec3): void {
    this.forces.set(body, force);
  }

  moveKinematic(body: number, position: Vec3): void {
    this.kinematicTargets.set(body, position);
  }

  removeBody(body: number): void {
    this.world.removeBody(this.get(body));
    this.forces.delete(body);
  }

  step(): void {
    const h = this.spec.dt / this.spec.substeps;
    for (const [i, p] of this.kinematicTargets) {
      const b = this.get(i);
      b.velocity.set(
        (p.x - b.position.x) / this.spec.dt,
        (p.y - b.position.y) / this.spec.dt,
        (p.z - b.position.z) / this.spec.dt,
      );
    }
    this.kinematicTargets.clear();
    for (let s = 0; s < this.spec.substeps; s++) {
      for (const [i, f] of this.forces)
        this.get(i).force.vadd(new CANNON.Vec3(f.x, f.y, f.z), this.get(i).force);
      for (const sp of this.springs) this.applySpring(sp);
      this.world.step(h);
    }
  }

  private applySpring(sp: Spring): void {
    const qa = sp.a.quaternion;
    const qb = sp.b.quaternion;
    // Relative rotation a→b, its angle about the hinge axis (small-angle-safe atan2 form).
    const rel = quatMul(conjugate(qa), qb);
    const sinHalf = rel.x * sp.axis.x + rel.y * sp.axis.y + rel.z * sp.axis.z;
    const angle = 2 * Math.atan2(sinHalf, rel.w);
    const worldAxis = rotate(qa, sp.axis);
    const relSpin =
      (sp.b.angularVelocity.x - sp.a.angularVelocity.x) * worldAxis.x +
      (sp.b.angularVelocity.y - sp.a.angularVelocity.y) * worldAxis.y +
      (sp.b.angularVelocity.z - sp.a.angularVelocity.z) * worldAxis.z;
    const tau = -sp.k * angle - sp.c * relSpin;
    sp.b.torque.x += tau * worldAxis.x;
    sp.b.torque.y += tau * worldAxis.y;
    sp.b.torque.z += tau * worldAxis.z;
    sp.a.torque.x -= tau * worldAxis.x;
    sp.a.torque.y -= tau * worldAxis.y;
    sp.a.torque.z -= tau * worldAxis.z;
  }

  position(body: number): Vec3 {
    const p = this.get(body).position;
    return { x: p.x, y: p.y, z: p.z };
  }
  rotation(body: number): Quat {
    const q = this.get(body).quaternion;
    return { x: q.x, y: q.y, z: q.z, w: q.w };
  }
  linearVelocity(body: number): Vec3 {
    const v = this.get(body).velocity;
    return { x: v.x, y: v.y, z: v.z };
  }
  angularVelocity(body: number): Vec3 {
    const v = this.get(body).angularVelocity;
    return { x: v.x, y: v.y, z: v.z };
  }
  dispose(): void {}

  private get(i: number): CANNON.Body {
    const b = this.bodies[i];
    if (!b) throw new Error(`no body ${i}`);
    return b;
  }
}
