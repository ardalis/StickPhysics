/**
 * Plain value types for simulation state. They hold numbers only, so rendering, tests and the
 * UI can read simulation state without touching Jolt's WASM objects (or Three.js).
 * All lengths are in sim units (see `units.ts`).
 */

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** A unit quaternion (x, y, z, w). */
export interface Quat {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

export const vec3 = (x: number, y: number, z: number): Vec3 => ({ x, y, z });

export const IDENTITY_QUAT: Quat = Object.freeze({ x: 0, y: 0, z: 0, w: 1 });

export const addVec3 = (a: Vec3, b: Vec3): Vec3 => vec3(a.x + b.x, a.y + b.y, a.z + b.z);
export const subVec3 = (a: Vec3, b: Vec3): Vec3 => vec3(a.x - b.x, a.y - b.y, a.z - b.z);
export const scaleVec3 = (v: Vec3, s: number): Vec3 => vec3(v.x * s, v.y * s, v.z * s);
export const dotVec3 = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const crossVec3 = (a: Vec3, b: Vec3): Vec3 =>
  vec3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x);
export const lengthVec3 = (v: Vec3): number => Math.hypot(v.x, v.y, v.z);

/** `v / |v|`; returns `fallback` for a (near-)zero vector. */
export function normalizeVec3(v: Vec3, fallback: Vec3 = vec3(1, 0, 0)): Vec3 {
  const n = lengthVec3(v);
  return n > 1e-12 ? scaleVec3(v, 1 / n) : fallback;
}

/** Hamilton product `a·b` (apply `b` first, then `a`). */
export function multiplyQuat(a: Quat, b: Quat): Quat {
  return {
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
  };
}

export const conjugateQuat = (q: Quat): Quat => ({ x: -q.x, y: -q.y, z: -q.z, w: q.w });

/**
 * Unit quaternion for a rotation of `angle` radians about `axis`. The axis is normalized, so any
 * non-zero length works: an unnormalized axis used to give a non-unit quaternion, which Jolt
 * accepts silently and which blew up the sticks built with it (#87).
 */
export function quatFromAxisAngle(axis: Vec3, angle: number): Quat {
  const n = lengthVec3(axis);
  if (!(n > 1e-12) || !Number.isFinite(n) || !Number.isFinite(angle)) {
    throw new RangeError(
      `quatFromAxisAngle: axis must be finite and non-zero and angle finite, got axis (${axis.x}, ${axis.y}, ${axis.z}), angle ${angle}`,
    );
  }
  const s = Math.sin(angle / 2) / n;
  return { x: axis.x * s, y: axis.y * s, z: axis.z * s, w: Math.cos(angle / 2) };
}

/**
 * How far a rotation's norm may be from 1 and still count as a unit quaternion
 * ({@link toUnitQuat}). Float32 round trips through Jolt and chains of float64 products stay
 * well under 1e-6; 1e-4 leaves room, while any real mistake (an unnormalized axis or a
 * hand-typed quaternion) is far outside it.
 */
export const UNIT_QUAT_TOLERANCE = 1e-4;

/**
 * Returns `q` normalized, for code that hands a rotation to Jolt. Throws a `RangeError` naming
 * `context` if `q` is not finite or its norm is off 1 by more than {@link UNIT_QUAT_TOLERANCE}:
 * Jolt would take a non-unit rotation as is, and constraints and contacts on that body then blow
 * up (#87).
 */
export function toUnitQuat(q: Quat, context: string): Quat {
  const n = Math.hypot(q.x, q.y, q.z, q.w);
  if (!Number.isFinite(n) || !(Math.abs(n - 1) <= UNIT_QUAT_TOLERANCE)) {
    throw new RangeError(
      `${context}: rotation must be a unit quaternion, got (${q.x}, ${q.y}, ${q.z}, ${q.w}) with norm ${n}`,
    );
  }
  return n === 1 ? q : { x: q.x / n, y: q.y / n, z: q.z / n, w: q.w / n };
}

/** Rotates `v` by the unit quaternion `q`. */
export function rotateVec3(q: Quat, v: Vec3): Vec3 {
  // v' = v + 2w(u × v) + 2u × (u × v), with u = (q.x, q.y, q.z)
  const u = vec3(q.x, q.y, q.z);
  const t = scaleVec3(crossVec3(u, v), 2);
  return addVec3(addVec3(v, scaleVec3(t, q.w)), crossVec3(u, t));
}
