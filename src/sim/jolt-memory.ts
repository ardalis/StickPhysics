/**
 * Memory-safe helpers for Jolt's value types.
 *
 * Jolt's WebIDL binding allocates every `new Jolt.Vec3/RVec3/Quat(...)` on the WASM heap, and
 * the garbage collector never frees it. Arguments are *copied* into Jolt, so a temporary built
 * only to pass into a constructor or setter must be `Jolt.destroy`ed afterwards. Two patterns:
 *
 * - **One-off calls** (creating bodies, constraints, settings): build temporaries inside
 *   {@link withTemps}; they are destroyed when the callback returns or throws.
 * - **Hot loops** (every substep): allocate a temporary once, reuse it with `.Set(...)`, and
 *   destroy it in the owner's `dispose()`.
 *
 * Values *returned* by Jolt getters (e.g. `body.GetPosition()`) are views into Jolt-owned memory
 * that the next call may overwrite. Copy them right away with {@link readVec3} / {@link readQuat}
 * and never `destroy` them.
 */
import type { JoltModule } from './jolt';
import type { Quat, Vec3 } from './math';

type JoltVec3 = InstanceType<JoltModule['Vec3']>;
type JoltRVec3 = InstanceType<JoltModule['RVec3']>;
type JoltQuat = InstanceType<JoltModule['Quat']>;

/** Factory for Jolt temporaries that are destroyed when the enclosing {@link withTemps} ends. */
export interface Temps {
  vec3(v: Vec3): JoltVec3;
  rvec3(v: Vec3): JoltRVec3;
  quat(q: Quat): JoltQuat;
  /** Registers any other Jolt object (e.g. a settings struct) for destruction. */
  keep<T extends object>(obj: T): T;
}

/**
 * Runs `fn` with a {@link Temps} factory and destroys every temporary it made, in reverse order,
 * whether `fn` returns or throws. `fn` must be synchronous: the temporaries are gone as soon as
 * it returns, so it must not hand them to anything that outlives the call. An async callback is
 * detected (it throws) but not prevented: its code up to the first `await` has already run.
 */
export function withTemps<T>(jolt: JoltModule, fn: (temps: Temps) => T): T {
  const made: object[] = [];
  const keep = <V extends object>(obj: V): V => {
    made.push(obj);
    return obj;
  };
  const temps: Temps = {
    vec3: (v) => keep(new jolt.Vec3(v.x, v.y, v.z)),
    rvec3: (v) => keep(new jolt.RVec3(v.x, v.y, v.z)),
    quat: (q) => keep(new jolt.Quat(q.x, q.y, q.z, q.w)),
    keep,
  };
  try {
    const result = fn(temps);
    if (result instanceof Promise) {
      throw new Error('withTemps: the callback must be synchronous.');
    }
    return result;
  } finally {
    for (let i = made.length - 1; i >= 0; i--) jolt.destroy(made[i]);
  }
}

interface XYZ {
  GetX(): number;
  GetY(): number;
  GetZ(): number;
}

/** Copies a Jolt `Vec3` or `RVec3` into a plain object. */
export function readVec3(v: XYZ): Vec3 {
  return { x: v.GetX(), y: v.GetY(), z: v.GetZ() };
}

/** Copies a Jolt `Quat` into a plain object. */
export function readQuat(q: XYZ & { GetW(): number }): Quat {
  return { x: q.GetX(), y: q.GetY(), z: q.GetZ(), w: q.GetW() };
}
