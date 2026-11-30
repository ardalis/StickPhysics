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

/** Unit quaternion for a rotation of `angle` radians about the unit vector `axis`. */
export function quatFromAxisAngle(axis: Vec3, angle: number): Quat {
  const s = Math.sin(angle / 2);
  return { x: axis.x * s, y: axis.y * s, z: axis.z * s, w: Math.cos(angle / 2) };
}

/** Rotates `v` by the unit quaternion `q`. */
export function rotateVec3(q: Quat, v: Vec3): Vec3 {
  // v' = v + 2w(u × v) + 2u × (u × v), with u = (q.x, q.y, q.z)
  const u = vec3(q.x, q.y, q.z);
  const t = scaleVec3(crossVec3(u, v), 2);
  return addVec3(addVec3(v, scaleVec3(t, q.w)), crossVec3(u, t));
}
