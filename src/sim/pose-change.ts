/**
 * A cheap "did any rendered pose change" signal (#58). Rendering on demand (#44) needs to know
 * when a playing scene has come to rest, so it can stop drawing. Jolt's sleeping would say so,
 * but it is off in this project (`PhysicsSettings.allowSleeping`, ADR 008), so instead the tracker keeps a
 * reference pose for every body and a {@link PoseChangeTracker.version} that bumps only when some
 * body has moved visibly away from its reference since the last bump.
 *
 * "Visibly" is {@link DEFAULT_POSE_TOLERANCE}: a body counts as moved when its centre moved
 * further than the tolerance, or when it turned by more than the tolerance over its bounding
 * radius (the same radius the equilibrium detector uses, #13). No point of a body therefore
 * moves more than about twice the tolerance without a bump. A bump re-references every body, so
 * a slow creep bumps once per tolerance travelled, never on each frame and never not at all.
 *
 * Static bodies never move and are skipped; bodies that fell out of the world (below
 * `OUT_OF_WORLD_HEIGHT`, #83) are skipped like in the equilibrium detector, as they fall forever.
 * The body list is rebuilt (and the version bumps) when the world's topology changes.
 *
 * Headless and allocation-free per {@link PoseChangeTracker.update} while the topology stands
 * still: Jolt's getters are read straight into preallocated buffers. Sim units (cm).
 */
import { boundingRadius } from './equilibrium';
import { OUT_OF_WORLD_HEIGHT } from './ground';
import type { PhysicsWorld, SimBody } from './world';

/**
 * Default tolerance, cm (10 µm). At the closest camera zoom (3 cm away, 40° field of view) a
 * 720 CSS px tall canvas shows about 30 µm per CSS px, so a pose that has not bumped is drawn at
 * most about 2/3 CSS px (1.3 device px at the capped pixel ratio of 2) from where it is. It sits above the resting jitter of a stick on the ground
 * (about 4 µm, #9), so a resting scene stops bumping.
 */
export const DEFAULT_POSE_TOLERANCE = 0.001;

/** Values per body in the reference buffer: position x, y, z, then rotation x, y, z, w. */
const STRIDE = 7;

export interface PoseChangeOptions {
  /** cm. Default {@link DEFAULT_POSE_TOLERANCE}. */
  readonly tolerance?: number;
}

export class PoseChangeTracker {
  readonly tolerance: number;
  private bumps = 0;
  private topology = Number.NaN;
  private bodies: SimBody[] = [];
  /** Reference poses, {@link STRIDE} per body; rotations normalized. */
  private reference = new Float64Array(0);
  /** Per body: the rotation threshold on 1 − |q·q_ref| (see {@link update}). */
  private turnLimits = new Float64Array(0);
  private readonly toleranceSquared: number;

  constructor(
    private readonly world: PhysicsWorld,
    options: PoseChangeOptions = {},
  ) {
    this.tolerance = options.tolerance ?? DEFAULT_POSE_TOLERANCE;
    if (!(this.tolerance > 0) || !Number.isFinite(this.tolerance)) {
      throw new RangeError(`tolerance must be a positive number, got ${this.tolerance}`);
    }
    this.toleranceSquared = this.tolerance * this.tolerance;
  }

  /** Bumps whenever some body moved visibly since the last bump (see the module comment). */
  get version(): number {
    return this.bumps;
  }

  /**
   * Compares every body's current pose with its reference. If any moved further than the
   * tolerance (or the world's bodies changed), bumps {@link version}, makes every current pose the
   * new reference and returns true. The first call always bumps.
   */
  update(): boolean {
    if (this.world.topologyVersion !== this.topology) {
      this.rebuild();
      return true;
    }
    if (!this.moved()) return false;
    this.capture();
    this.bumps++;
    return true;
  }

  private moved(): boolean {
    const ref = this.reference;
    const tol2 = this.toleranceSquared;
    const limits = this.turnLimits;
    for (let i = 0, o = 0; i < this.bodies.length; i++, o += STRIDE) {
      const body = this.bodies[i]!.jolt;
      // Jolt getters return views into its memory (jolt-memory.ts): read them right away.
      const p = body.GetPosition();
      const x = p.GetX();
      const y = p.GetY();
      const z = p.GetZ();
      // Out of the world, now and at the reference: it fell off the ground and keeps falling.
      if (y < OUT_OF_WORLD_HEIGHT && ref[o + 1]! < OUT_OF_WORLD_HEIGHT) continue;
      const dx = x - ref[o]!;
      const dy = y - ref[o + 1]!;
      const dz = z - ref[o + 2]!;
      // NaN (never expected: the world stops at a non-finite pose, #87) counts as moved.
      if (!(dx * dx + dy * dy + dz * dz <= tol2)) return true;
      const q = body.GetRotation();
      const qx = q.GetX();
      const qy = q.GetY();
      const qz = q.GetZ();
      const qw = q.GetW();
      // A turn by θ leaves |q·q_ref| = cos(θ/2) for unit quaternions, so 1 − |dot| grows with θ
      // (see rebuild()). Jolt's quaternions are single precision, only unit to about 1e-7, the
      // size of the limit itself: divide by |q| (the reference is stored normalized).
      const dot = qx * ref[o + 3]! + qy * ref[o + 4]! + qz * ref[o + 5]! + qw * ref[o + 6]!;
      const length = Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
      if (!(1 - Math.abs(dot) / length <= limits[i]!)) return true;
    }
    return false;
  }

  private capture(): void {
    const ref = this.reference;
    for (let i = 0, o = 0; i < this.bodies.length; i++, o += STRIDE) {
      const body = this.bodies[i]!.jolt;
      const p = body.GetPosition();
      ref[o] = p.GetX();
      ref[o + 1] = p.GetY();
      ref[o + 2] = p.GetZ();
      const q = body.GetRotation();
      const qx = q.GetX();
      const qy = q.GetY();
      const qz = q.GetZ();
      const qw = q.GetW();
      const inverse = 1 / Math.sqrt(qx * qx + qy * qy + qz * qz + qw * qw);
      ref[o + 3] = qx * inverse;
      ref[o + 4] = qy * inverse;
      ref[o + 5] = qz * inverse;
      ref[o + 6] = qw * inverse;
    }
  }

  private rebuild(): void {
    this.topology = this.world.topologyVersion;
    this.bodies = this.world.allBodies().filter((b) => !b.isRemoved && !b.jolt.IsStatic());
    const n = this.bodies.length;
    this.reference = new Float64Array(n * STRIDE);
    this.turnLimits = new Float64Array(n);
    this.bodies.forEach((body, i) => {
      // The largest turn whose far points move at most the tolerance: θ = tolerance / radius,
      // as a limit on 1 − cos(θ/2). A body with no extent may turn freely.
      const radius = boundingRadius(body);
      const angle = radius > 0 ? Math.min(this.tolerance / radius, Math.PI) : Math.PI;
      this.turnLimits[i] = 1 - Math.cos(angle / 2);
    });
    this.capture();
    this.bumps++;
  }
}
