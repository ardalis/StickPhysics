// Minimal engine-agnostic surface the experiments need. All values are in sim units.

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

export type BodyKind = 'dynamic' | 'fixed' | 'kinematic';

export type Shape =
  | { type: 'box'; halfExtents: Vec3 }
  /** Capsule whose axis is the body's local z axis. */
  | { type: 'capsuleZ'; halfLength: number; radius: number };

export interface BodySpec {
  shape: Shape;
  kind: BodyKind;
  position: Vec3;
  rotation?: Quat;
  /** Required for dynamic bodies. Inertia is derived from the shape unless given. */
  mass?: number;
  /** Principal moments of inertia about the local axes, overriding the shape's. */
  inertia?: Vec3;
  friction: number;
  restitution: number;
  /**
   * Segments of one stick share a group. Bodies in the same group whose indices differ by 1
   * (neighbors joined by a hinge) do not collide with each other.
   */
  chain?: { group: number; index: number };
}

export interface HingeSpec {
  a: number;
  b: number;
  /** Anchor in each body's local frame. */
  anchorA: Vec3;
  anchorB: Vec3;
  /** Hinge axis in body-local coordinates (same for both bodies). */
  axis: Vec3;
  /** Angular spring toward the rest angle 0: stiffness (torque/rad) and damping (torque·s/rad). */
  stiffness: number;
  damping: number;
}

export interface WorldSpec {
  gravity: Vec3;
  /** Frame timestep (s). One call to step() advances this much. */
  dt: number;
  /** Solver substeps per frame. */
  substeps: number;
  /** Size of a "typical" object (1 cm) in sim units, for engine tolerance tuning. */
  characteristicLength: number;
  /** Upper bound on sim-unit speeds the scenario can reach (for engines that clamp velocity). */
  maxSpeed: number;
}

export interface PhysicsWorld {
  addBody(spec: BodySpec): number;
  addHinge(spec: HingeSpec): void;
  /** Constant force at the center of mass, held until changed. */
  setForce(body: number, force: Vec3): void;
  /** Kinematic body reaches this position at the end of the next step(). */
  moveKinematic(body: number, position: Vec3): void;
  removeBody(body: number): void;
  step(): void;
  position(body: number): Vec3;
  rotation(body: number): Quat;
  linearVelocity(body: number): Vec3;
  angularVelocity(body: number): Vec3;
  dispose(): void;
}

export interface Engine {
  /** Short id used in result tables. */
  readonly id: string;
  /** npm package the adapter exercises. */
  readonly packageName: string;
  init(): Promise<void>;
  createWorld(spec: WorldSpec): PhysicsWorld;
}

// --- small math helpers -------------------------------------------------------------------

export const v3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
export const IDENTITY: Quat = { x: 0, y: 0, z: 0, w: 1 };

export function quatAxisAngle(axis: Vec3, angle: number): Quat {
  const s = Math.sin(angle / 2);
  return { x: axis.x * s, y: axis.y * s, z: axis.z * s, w: Math.cos(angle / 2) };
}

export function rotate(q: Quat, v: Vec3): Vec3 {
  // v' = v + 2w(u×v) + 2u×(u×v)
  const ux = q.x;
  const uy = q.y;
  const uz = q.z;
  const tx = 2 * (uy * v.z - uz * v.y);
  const ty = 2 * (uz * v.x - ux * v.z);
  const tz = 2 * (ux * v.y - uy * v.x);
  return {
    x: v.x + q.w * tx + (uy * tz - uz * ty),
    y: v.y + q.w * ty + (uz * tx - ux * tz),
    z: v.z + q.w * tz + (ux * ty - uy * tx),
  };
}

export function conjugate(q: Quat): Quat {
  return { x: -q.x, y: -q.y, z: -q.z, w: q.w };
}

export function quatMul(a: Quat, b: Quat): Quat {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

export const add = (a: Vec3, b: Vec3): Vec3 => v3(a.x + b.x, a.y + b.y, a.z + b.z);
export const sub = (a: Vec3, b: Vec3): Vec3 => v3(a.x - b.x, a.y - b.y, a.z - b.z);
export const scale = (a: Vec3, s: number): Vec3 => v3(a.x * s, a.y * s, a.z * s);
export const length = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);
