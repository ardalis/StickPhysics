/**
 * The per-frame passes of `PhysicsWorld.step` as they were before #17, reading every value
 * through Jolt's getters: the skipped-rotation pass (#34) and the non-finite guard (#87). The
 * world now reads the same floats straight from Jolt's heap; `world-step-passes.test.ts`
 * checks that both give bit-identical trajectories, and `scaling.bench.ts` times one against
 * the other. Test and bench code only.
 */
import { JOLT_MIN_ROTATION_STEP, type PhysicsWorld } from '../world';

/** The world's private passes, swapped out by {@link useReferencePasses}. */
interface StepPasses {
  integrateSkippedRotations(h: number): void;
  assertFiniteBodies(): void;
}

/** `integrateSkippedRotations` before #17. Returns how many bodies it rotated. */
export function referenceIntegrateSkippedRotations(world: PhysicsWorld, h: number): number {
  const J = world.jolt;
  const limit = JOLT_MIN_ROTATION_STEP * (1 - 1e-6);
  const temp = new J.Quat(0, 0, 0, 1);
  let rotated = 0;
  try {
    for (const body of world.allBodies()) {
      const b = body.jolt;
      if (!b.IsDynamic()) continue;
      const w = b.GetAngularVelocity();
      const wx = w.GetX();
      const wy = w.GetY();
      const wz = w.GetZ();
      const speed = Math.hypot(wx, wy, wz);
      const angle = speed * h;
      if (angle === 0 || angle > limit) continue;
      const s = Math.sin(angle / 2) / speed;
      const dx = wx * s;
      const dy = wy * s;
      const dz = wz * s;
      const dw = Math.cos(angle / 2);
      const q = b.GetRotation();
      const qx = q.GetX();
      const qy = q.GetY();
      const qz = q.GetZ();
      const qw = q.GetW();
      const nx = dw * qx + dx * qw + dy * qz - dz * qy;
      const ny = dw * qy - dx * qz + dy * qw + dz * qx;
      const nz = dw * qz + dx * qy - dy * qx + dz * qw;
      const nw = dw * qw - dx * qx - dy * qy - dz * qz;
      const n = Math.hypot(nx, ny, nz, nw);
      temp.Set(nx / n, ny / n, nz / n, nw / n);
      world.bodyInterface.SetRotation(b.GetID(), temp, J.EActivation_DontActivate);
      rotated++;
    }
  } finally {
    J.destroy(temp);
  }
  return rotated;
}

/** `assertFiniteBodies` before #17, returning whether every non-static body is finite. */
export function referenceBodiesAreFinite(world: PhysicsWorld): boolean {
  for (const body of world.allBodies()) {
    const b = body.jolt;
    if (b.IsStatic()) continue;
    const p = b.GetPosition();
    if (!Number.isFinite(p.GetX() + p.GetY() + p.GetZ())) return false;
    const q = b.GetRotation();
    if (!Number.isFinite(q.GetX() + q.GetY() + q.GetZ() + q.GetW())) return false;
    const v = b.GetLinearVelocity();
    if (!Number.isFinite(v.GetX() + v.GetY() + v.GetZ())) return false;
    const w = b.GetAngularVelocity();
    if (!Number.isFinite(w.GetX() + w.GetY() + w.GetZ())) return false;
  }
  return true;
}

/**
 * Makes `world.step()` run the pre-#17 passes instead of its own (an own property shadows the
 * prototype method). The reference guard only reports, so this one throws a plain error.
 * Returns a counter of the bodies the reference rotation pass has rotated so far.
 */
export function useReferencePasses(world: PhysicsWorld): { rotated: number } {
  const counter = { rotated: 0 };
  const passes = world as unknown as StepPasses;
  passes.integrateSkippedRotations = (h) => {
    counter.rotated += referenceIntegrateSkippedRotations(world, h);
  };
  passes.assertFiniteBodies = () => {
    if (!referenceBodiesAreFinite(world)) throw new Error('reference guard: non-finite body');
  };
  return counter;
}
