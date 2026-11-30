/**
 * The per-frame passes of `PhysicsWorld.step` as they were before #17, reading every value
 * through Jolt's getters: the skipped-rotation pass (#34) and the non-finite guard (#87). The
 * world now reads the same floats straight from Jolt's heap; `world-step-passes.test.ts`
 * checks that both give bit-identical trajectories, and `scaling.bench.ts` times one against
 * the other. Test and bench code only.
 */
import type { JoltModule } from '../jolt';
import { JOLT_MIN_ROTATION_STEP, type PhysicsWorld, type SimBody } from '../world';

/** The world's private passes, swapped out by {@link useReferencePasses}. */
interface StepPasses {
  integrateSkippedRotations(h: number): void;
  assertFiniteBodies(): void;
}

/**
 * The pre-#17 passes for one world. Like the world did then, they reuse one rotation temp and
 * walk the bodies without copying them per pass (the list is refreshed only when the world's
 * topology changes), so a benchmark against them times the getter reads, not test overhead.
 * Call {@link dispose} when done.
 */
export class ReferencePasses {
  /** Bodies the rotation pass has rotated so far. */
  rotated = 0;
  private readonly temp: InstanceType<JoltModule['Quat']>;
  private bodyList: readonly SimBody[] = [];
  private bodyListTopology = -1;

  constructor(private readonly world: PhysicsWorld) {
    this.temp = new world.jolt.Quat(0, 0, 0, 1);
  }

  private get bodies(): readonly SimBody[] {
    if (this.bodyListTopology !== this.world.topologyVersion) {
      this.bodyList = this.world.allBodies();
      this.bodyListTopology = this.world.topologyVersion;
    }
    return this.bodyList;
  }

  /** `integrateSkippedRotations` before #17. */
  integrateSkippedRotations(h: number): void {
    const world = this.world;
    const limit = JOLT_MIN_ROTATION_STEP * (1 - 1e-6);
    for (const body of this.bodies) {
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
      this.temp.Set(nx / n, ny / n, nz / n, nw / n);
      world.bodyInterface.SetRotation(b.GetID(), this.temp, world.jolt.EActivation_DontActivate);
      this.rotated++;
    }
  }

  /** `assertFiniteBodies` before #17, returning whether every non-static body is finite. */
  bodiesAreFinite(): boolean {
    for (const body of this.bodies) {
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

  dispose(): void {
    this.world.jolt.destroy(this.temp);
  }
}

/**
 * Makes `world.step()` run the pre-#17 passes instead of its own (an own property shadows the
 * prototype method). The reference guard only reports, so this one throws a plain error.
 * Returns the passes, for their {@link ReferencePasses.rotated} count; dispose them before the
 * world.
 */
export function useReferencePasses(world: PhysicsWorld): ReferencePasses {
  const reference = new ReferencePasses(world);
  const passes = world as unknown as StepPasses;
  passes.integrateSkippedRotations = (h) => reference.integrateSkippedRotations(h);
  passes.assertFiniteBodies = () => {
    if (!reference.bodiesAreFinite()) throw new Error('reference guard: non-finite body');
  };
  return reference;
}
