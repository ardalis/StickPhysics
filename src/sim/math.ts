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
