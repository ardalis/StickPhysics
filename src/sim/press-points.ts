/**
 * Press points (#10): contacts that bend a stick by pressing on it, one side or the other, and
 * that can be removed to release it.
 *
 * Each press point is a **kinematic** capsule lying across the stick (along its width, z) that
 * moves from just touching the straight stick to `depth` past its surface, over `rampTime`, and
 * then holds. They are displacement-controlled, like a finger or a pencil, rather than free
 * forces: three free forces have no stable equilibrium (the stick slides out from between
 * them), and a force press would keep pushing after its partner was removed. This is the
 * spike's release scenario (ADR 001: peak KE 100.1% of the stored energy).
 *
 * The force each one exerts is **estimated from the stick's own bending moments**
 * ({@link estimatePressForces}), so no contact listener is needed.
 *
 * A press point can also be a **guide** ({@link PressPointSpec.guide}, #55): a notched tip that
 * keeps the stick from sliding along or across it, or turning about it, while leaving the press
 * direction, bending and roll free (a six-DOF constraint between the press body and the segment
 * under it). A stick without friction needs one: see `THREE_POINT_BEND` in `demo-scene.ts`. The
 * fixture lets go as soon as any press point is removed, so a released stick flies free.
 *
 * Removing a press point **parks** its body far below the ground rather than deleting it (and
 * disables every guide), so the world keeps the same bodies and #11's saved snapshots stay usable.
 * All JS-side state follows the world: the ramp clock is the world's frame count, and {@link PressPoints.syncFromWorld}
 * re-reads which press points are parked after a snapshot is restored.
 *
 * Headless; sim units (cm, kg, s). Forces are reported in newtons for the UI.
 */
import { withTemps } from './jolt-memory';
import {
  IDENTITY_QUAT,
  addVec3,
  conjugateQuat,
  multiplyQuat,
  quatFromAxisAngle,
  rotateVec3,
  scaleVec3,
  subVec3,
  toUnitQuat,
  vec3,
  type Quat,
  type Vec3,
} from './math';
import type { SegmentedStick, StickPlacement } from './stick-body';
import { forceFromSim } from './units';
import {
  OBJECT_LAYER_MOVING,
  applyBodyDefaults,
  type PhysicsWorld,
  type SimBody,
  type SimConstraint,
} from './world';

/** Radius of a press point's rounded contact, cm (3 mm, the spike's rollers). */
export const PRESS_POINT_RADIUS = 0.3;
/** Half length of a press point across the stick, cm (wider than the 10 mm stick). */
export const PRESS_POINT_HALF_LENGTH = 0.8;
/** Default time to ramp a press point in, s. */
export const DEFAULT_PRESS_RAMP_TIME = 0.4;
/** Gap between a press point and the straight stick before it ramps in, cm (50 µm). */
const START_GAP = 0.005;
/**
 * A press point counts as touching while its surface is within this distance of the stick's, cm.
 * Resting contacts sit within the 0.01 cm penetration slop; 0.03 cm leaves room for that and the
 * speculative contact distance.
 */
const CONTACT_TOLERANCE = 0.03;
/** Friction coefficient of a press point (a fingertip or pencil on wood). */
const PRESS_POINT_FRICTION = 0.4;
/**
 * Where a removed press point is parked: this far below its spot, cm (100 m, far under the
 * ground slab, which kinematic bodies do not collide with). Anything below half of it counts as
 * parked.
 */
const PARK_DROP = 1e4;

export type PressSide = 'above' | 'below';

export interface PressPointSpec {
  /** Unique within its {@link PressPoints}; shown in the UI. */
  readonly name: string;
  /** Position along the stick from its centre, cm (stick frame x). */
  readonly x: number;
  /** `above` presses towards −y (stick frame), `below` towards +y. */
  readonly side: PressSide;
  /** How far the press point's surface ends up past the straight stick's surface, cm. */
  readonly depth: number;
  /** Ramp-in time, s. Default {@link DEFAULT_PRESS_RAMP_TIME}. */
  readonly rampTime?: number;
  /**
   * Also hold the stick where this press point touches it: no sliding along the stick (x) or
   * across it (z), and no turning about the press direction (y), until any press point is
   * removed (the bend is released). Default false.
   */
  readonly guide?: boolean;
}

/** A press point's state, plain data (sim units unless the name says otherwise). */
export interface PressPointState {
  readonly name: string;
  /** 1-based position in the list, stable for the life of the scene (keyboard shortcut). */
  readonly index: number;
  readonly side: PressSide;
  readonly x: number;
  readonly depth: number;
  /** Centre of the capsule, cm. */
  readonly position: Vec3;
  readonly rotation: Quat;
  /** Unit vector of the force it applies to the stick, world frame. */
  readonly direction: Vec3;
  /** Estimated contact force, N (0 when not touching). */
  readonly forceN: number;
  readonly touching: boolean;
  /** 0 → 1 while ramping in. */
  readonly rampProgress: number;
  readonly removed: boolean;
}

interface PressPoint {
  readonly spec: PressPointSpec;
  readonly index: number;
  readonly body: SimBody;
  readonly start: Vec3;
  readonly end: Vec3;
  readonly rampTime: number;
  /** Force direction in the stick frame (±y). */
  readonly localDirection: Vec3;
  /** Its guide constraint, if {@link PressPointSpec.guide}; enabled until any point is removed. */
  readonly guide: SimConstraint | undefined;
  removed: boolean;
}

/** Capsule axis is local y; turn it to lie along the stick's width (z). */
const CAPSULE_TO_WIDTH = quatFromAxisAngle(vec3(1, 0, 0), Math.PI / 2);

/** The press points acting on one stick. Owns its bodies; does not own the world or stick. */
export class PressPoints {
  private readonly points: PressPoint[] = [];
  private readonly stopDriving: () => void;
  private readonly rotation: Quat;
  private readonly placement: Required<StickPlacement>;
  private readonly startFrame: number;
  private disposed = false;
  private changes = 0;
  private cachedForces: { key: string; forces: Map<PressPoint, number> } | undefined;
  private cachedTouching: { frame: number; changes: number; mask: number } | undefined;

  constructor(
    readonly world: PhysicsWorld,
    readonly stick: SegmentedStick,
    /** Where the stick was built (straight); press points are placed in this frame. */
    placement: StickPlacement,
    specs: readonly PressPointSpec[],
  ) {
    this.placement = {
      position: placement.position,
      rotation: toUnitQuat(placement.rotation ?? IDENTITY_QUAT, 'PressPoints'),
    };
    this.rotation = multiplyQuat(this.placement.rotation, CAPSULE_TO_WIDTH);
    this.startFrame = world.frameCount;
    const names = new Set<string>();
    try {
      specs.forEach((spec, i) => {
        validateSpec(spec, stick.params.length);
        if (names.has(spec.name)) throw new RangeError(`duplicate press point "${spec.name}"`);
        names.add(spec.name);
        this.points.push(this.createPoint(spec, i + 1));
      });
    } catch (error) {
      // Removing a body removes its guide constraint first.
      for (const p of this.points) world.removeBody(p.body);
      throw error;
    }
    this.stopDriving = this.drive();
  }

  /** Sim time since the press points were created, s (follows the world, also on restore). */
  get time(): number {
    return Math.max(0, this.world.frameCount - this.startFrame) * this.world.frameDt;
  }

  /** True once every remaining press point has finished ramping in. */
  get rampComplete(): boolean {
    const time = this.time;
    return this.points.every((p) => p.removed || time >= p.rampTime);
  }

  /** Changes whenever a press point is removed or restored, for caches of {@link list}. */
  get version(): number {
    return this.changes;
  }

  /**
   * Which press points touch the stick, one bit per point in creation order (bit 0 = index 1).
   * Cached per frame, so it is cheap to read every display frame. Touching switches at a gap
   * threshold, so a sub-tolerance move can flip it; the renderer keys on it beside the pose
   * version (#58) so the arrow's colour and length never go stale.
   */
  get touchingMask(): number {
    const frame = this.world.frameCount;
    const c = this.cachedTouching;
    if (c?.frame === frame && c.changes === this.changes) return c.mask;
    const forces = this.forces();
    let mask = 0;
    this.points.forEach((p, i) => {
      if (forces.has(p)) mask |= 1 << i;
    });
    this.cachedTouching = { frame, changes: this.changes, mask };
    return mask;
  }

  /** Press points not yet removed. */
  get activeCount(): number {
    return this.points.filter((p) => !p.removed).length;
  }

  /** Every press point (removed ones too, flagged), in creation order. */
  list(): PressPointState[] {
    const forces = this.forces();
    const time = this.time;
    return this.points.map((p) => {
      const removed = p.removed;
      const position = removed ? p.end : p.body.position();
      return {
        name: p.spec.name,
        index: p.index,
        side: p.spec.side,
        x: p.spec.x,
        depth: p.spec.depth,
        position,
        rotation: this.rotation,
        direction: rotateVec3(this.placement.rotation, p.localDirection),
        forceN: forceFromSim(forces.get(p) ?? 0),
        touching: forces.has(p),
        rampProgress: rampFraction(time, p.rampTime),
        removed,
      };
    });
  }

  /**
   * Removes the named press point, releasing that side of the stick: its body is parked out of
   * the way (see the module comment). Returns false if absent or already removed.
   */
  remove(name: string): boolean {
    const point = this.points.find((p) => p.spec.name === name && !p.removed);
    if (!point || this.disposed) return false;
    const J = this.world.jolt;
    const id = point.body.jolt.GetID();
    // Every guide lets go of the stick: the bend is being released. (Before the body is parked,
    // or its own guide would drag the stick along; and a guide left on after a support is
    // removed would hold the falling stick on a vertical line through the press.)
    for (const p of this.points) p.guide?.jolt.SetEnabled(false);
    withTemps(J, (t) => {
      const parked = vec3(point.end.x, point.end.y - PARK_DROP, point.end.z);
      this.world.bodyInterface.SetPositionAndRotation(
        id,
        t.rvec3(parked),
        t.quat(this.rotation),
        J.EActivation_DontActivate,
      );
      const zero = t.vec3(vec3(0, 0, 0));
      this.world.bodyInterface.SetLinearAndAngularVelocity(id, zero, zero);
    });
    point.removed = true;
    this.changed();
    return true;
  }

  /** Removes the press point with this 1-based index. */
  removeIndex(index: number): boolean {
    const point = this.points.find((p) => p.index === index);
    return point ? this.remove(point.spec.name) : false;
  }

  /**
   * Re-reads which press points are removed (parked) from the world, e.g. after a saved
   * snapshot was restored (`SimController.onReset`). The ramp clock needs nothing: it is the
   * world's frame count.
   */
  syncFromWorld(): void {
    if (this.disposed) return;
    for (const p of this.points) {
      p.removed = p.body.position().y < p.end.y - PARK_DROP / 2;
    }
    // A snapshot already restores the guides' enabled state with the constraints; this keeps
    // them consistent with the parked state regardless.
    const released = this.points.some((p) => p.removed);
    for (const p of this.points) p.guide?.jolt.SetEnabled(!released);
    this.changed();
  }

  /** Stops driving and removes the press point bodies (unless the world is gone). Safe twice. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopDriving();
    if (this.world.isDisposed) return;
    for (const p of this.points) if (!p.body.isRemoved) this.world.removeBody(p.body);
  }

  private changed(): void {
    this.changes++;
    this.cachedForces = undefined;
  }

  /** Estimated force on each touching press point, sim units, cached per frame. */
  private forces(): Map<PressPoint, number> {
    const key = `${this.world.frameCount}:${this.changes}`;
    if (this.cachedForces?.key === key) return this.cachedForces.forces;
    const touching = this.points.filter((p) => !p.removed && this.isTouching(p));
    const fitted = estimatePressForces(
      this.stick.jointAngles(),
      this.stick.params.jointStiffness,
      this.stick.params.length,
      this.stick.params.segmentLength,
      touching.map((p) => p.spec.x),
    );
    const forces = new Map<PressPoint, number>();
    touching.forEach((p, i) => {
      // Upward force in the stick frame; a press point can only push.
      const along = fitted[i]! * p.localDirection.y;
      forces.set(p, Math.max(0, along));
    });
    this.cachedForces = { key, forces };
    return forces;
  }

  /** Whether the stick's surface is within {@link CONTACT_TOLERANCE} of the press point. */
  private isTouching(p: PressPoint): boolean {
    const c = p.body.position();
    const half = this.stick.params.segmentHalfExtents;
    for (const segment of this.stick.segments) {
      const q = segment.rotation();
      const local = rotateVec3(conjugateQuat(q), subVec3(c, segment.position()));
      // The radius margin on x catches a contact on the outside of a bent joint, where the
      // capsule centre lies just past both neighbouring segments' ends.
      if (
        Math.abs(local.x) > half.x + PRESS_POINT_RADIUS ||
        Math.abs(local.z) > half.z + PRESS_POINT_HALF_LENGTH
      ) {
        continue;
      }
      const gap = Math.abs(local.y) - half.y - PRESS_POINT_RADIUS;
      if (gap < CONTACT_TOLERANCE) return true;
    }
    return false;
  }

  private createPoint(spec: PressPointSpec, index: number): PressPoint {
    const J = this.world.jolt;
    const halfThickness = this.stick.params.segmentHalfExtents.y;
    const sign = spec.side === 'above' ? 1 : -1;
    // Capsule centre in the stick frame: just clear of the straight stick, then `depth` closer.
    const startY = sign * (halfThickness + PRESS_POINT_RADIUS + START_GAP);
    const endY = sign * (halfThickness + PRESS_POINT_RADIUS - spec.depth);
    const toWorld = (y: number) =>
      addVec3(this.placement.position, rotateVec3(this.placement.rotation, vec3(spec.x, y, 0)));
    const start = toWorld(startY);
    const end = toWorld(endY);
    const body = withTemps(J, (t) => {
      const shape = new J.CapsuleShape(PRESS_POINT_HALF_LENGTH, PRESS_POINT_RADIUS);
      const settings = t.keep(
        new J.BodyCreationSettings(
          shape,
          t.rvec3(start),
          t.quat(this.rotation),
          J.EMotionType_Kinematic,
          OBJECT_LAYER_MOVING,
        ),
      );
      applyBodyDefaults(settings);
      settings.mFriction = PRESS_POINT_FRICTION;
      settings.mRestitution = 0;
      return this.world.addBodyFromSettings(
        settings,
        `press point ${spec.name} on stick ${this.stick.collisionGroup}`,
      );
    });
    let guide: SimConstraint | undefined;
    try {
      guide = spec.guide ? this.createGuide(body, spec.x) : undefined;
    } catch (error) {
      this.world.removeBody(body);
      throw error;
    }
    return {
      spec,
      index,
      body,
      start,
      end,
      rampTime: spec.rampTime ?? DEFAULT_PRESS_RAMP_TIME,
      localDirection: vec3(0, -sign, 0),
      guide,
      removed: false,
    };
  }

  /**
   * A six-DOF constraint between a press body and the segment under it, at the stick's axis at
   * `x` (stick frame), with its axes along the stick frame's: translation along the stick (x) and
   * across it (z) and rotation about the press direction (y) are fixed; the press direction,
   * bending (about z) and roll (about x) are free. Pyramid swing limits, so the two swing axes
   * are independent.
   */
  private createGuide(body: SimBody, x: number): SimConstraint {
    const J = this.world.jolt;
    const segment = this.segmentAt(x);
    const toWorld = (v: Vec3) => rotateVec3(this.placement.rotation, v);
    const constraint = withTemps(J, (t) => {
      const s = t.keep(new J.SixDOFConstraintSettings());
      s.mSpace = J.EConstraintSpace_WorldSpace;
      const pin = t.rvec3(addVec3(this.placement.position, toWorld(vec3(x, 0, 0))));
      s.mPosition1 = pin;
      s.mPosition2 = pin;
      s.mAxisX1 = t.vec3(toWorld(vec3(1, 0, 0)));
      s.mAxisY1 = t.vec3(toWorld(vec3(0, 1, 0)));
      s.mAxisX2 = t.vec3(toWorld(vec3(1, 0, 0)));
      s.mAxisY2 = t.vec3(toWorld(vec3(0, 1, 0)));
      s.mSwingType = J.ESwingType_Pyramid;
      s.MakeFreeAxis(J.SixDOFConstraintSettings_EAxis_TranslationY);
      s.MakeFreeAxis(J.SixDOFConstraintSettings_EAxis_RotationX);
      s.MakeFreeAxis(J.SixDOFConstraintSettings_EAxis_RotationZ);
      s.MakeFixedAxis(J.SixDOFConstraintSettings_EAxis_TranslationX);
      s.MakeFixedAxis(J.SixDOFConstraintSettings_EAxis_TranslationZ);
      s.MakeFixedAxis(J.SixDOFConstraintSettings_EAxis_RotationY);
      return s.Create(body.jolt, segment.jolt);
    });
    return this.world.addConstraint(constraint, [body, segment]);
  }

  /** The segment of the (straight) stick that contains `x` (at a joint, the +x one), stick frame. */
  private segmentAt(x: number): SimBody {
    const { length, segmentLength } = this.stick.params;
    const n = this.stick.segments.length;
    const i = Math.min(n - 1, Math.max(0, Math.floor((x + length / 2) / segmentLength)));
    return this.stick.segments[i]!;
  }

  /** Moves every press point along its ramp before each substep. */
  private drive(): () => void {
    const J = this.world.jolt;
    const target = new J.RVec3(0, 0, 0);
    const rotation = new J.Quat(this.rotation.x, this.rotation.y, this.rotation.z, this.rotation.w);
    // Substep within the current frame (1..substeps), so the target follows the ramp inside a
    // frame too. `world.step()` always runs exactly `substeps` of them and snapshots are only
    // restored between steps, so a wrapping counter stays aligned (frameCount does not change
    // until a step's substeps are done, so it cannot mark a new frame after a restore).
    let substep = 0;
    const stop = this.world.onBeforeSubstep((h) => {
      substep = (substep % this.world.substeps) + 1;
      const next = this.time + substep * h; // where the press should be after this substep
      for (const p of this.points) {
        if (p.removed) continue;
        const a = rampFraction(next, p.rampTime);
        const pos = addVec3(p.start, scaleVec3(subVec3(p.end, p.start), a));
        target.Set(pos.x, pos.y, pos.z);
        this.world.bodyInterface.MoveKinematic(p.body.jolt.GetID(), target, rotation, h);
      }
    });
    return () => {
      stop();
      J.destroy(target);
      J.destroy(rotation);
    };
  }
}

/** Smoothstep 0 → 1 over `rampTime` (zero velocity at both ends, so the load comes in gently). */
export function rampFraction(time: number, rampTime: number): number {
  if (rampTime <= 0) return 1;
  const s = Math.min(1, Math.max(0, time / rampTime));
  return s * s * (3 - 2 * s);
}

/**
 * Estimates the forces at press points from a segmented stick's joint bend angles (statics).
 *
 * Each joint spring carries the bending moment M_i = k·θ_i at its position s_i (stick frame,
 * sagging positive). With upward forces F_j at s_j and nothing else on the stick (its weight,
 * ~0.015 N, is ignored), the moment at s_i equals both Σ_{s_j > s_i} F_j·(s_j − s_i) and
 * Σ_{s_j < s_i} F_j·(s_i − s_j). Fitting both by least squares also enforces ΣF = 0.
 *
 * Returns the upward force at each press point, sim force units (kg·cm/s²), in input order.
 */
export function estimatePressForces(
  jointAngles: readonly number[],
  jointStiffness: number,
  length: number,
  segmentLength: number,
  pressX: readonly number[],
): number[] {
  const m = pressX.length;
  if (m === 0) return [];
  const rows: number[][] = [];
  const rhs: number[] = [];
  jointAngles.forEach((theta, i) => {
    const s = -length / 2 + segmentLength * (i + 1);
    const moment = jointStiffness * theta;
    rows.push(pressX.map((x) => (x > s ? x - s : 0)));
    rhs.push(moment);
    rows.push(pressX.map((x) => (x < s ? s - x : 0)));
    rhs.push(moment);
  });
  // Normal equations (AᵀA)F = Aᵀb, with a tiny ridge so an unloaded column stays solvable.
  const ata = Array.from({ length: m }, () => new Array<number>(m).fill(0));
  const atb = new Array<number>(m).fill(0);
  rows.forEach((row, r) => {
    for (let a = 0; a < m; a++) {
      atb[a]! += row[a]! * rhs[r]!;
      for (let b = 0; b < m; b++) ata[a]![b]! += row[a]! * row[b]!;
    }
  });
  const trace = ata.reduce((sum, row, i) => sum + row[i]!, 0);
  for (let i = 0; i < m; i++) ata[i]![i]! += 1e-9 * (trace / m || 1);
  return solveLinear(ata, atb);
}

/** Gaussian elimination with partial pivoting (small dense systems). */
function solveLinear(a: number[][], b: number[]): number[] {
  const n = b.length;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(a[r]![col]!) > Math.abs(a[pivot]![col]!)) pivot = r;
    }
    [a[col], a[pivot]] = [a[pivot]!, a[col]!];
    [b[col], b[pivot]] = [b[pivot]!, b[col]!];
    const d = a[col]![col]!;
    if (d === 0) continue;
    for (let r = col + 1; r < n; r++) {
      const f = a[r]![col]! / d;
      for (let c = col; c < n; c++) a[r]![c]! -= f * a[col]![c]!;
      b[r]! -= f * b[col]!;
    }
  }
  const x = new Array<number>(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let sum = b[r]!;
    for (let c = r + 1; c < n; c++) sum -= a[r]![c]! * x[c]!;
    const d = a[r]![r]!;
    x[r] = d === 0 ? 0 : sum / d;
  }
  return x;
}

function validateSpec(spec: PressPointSpec, stickLength: number): void {
  const fail = (what: string) => {
    throw new RangeError(`press point "${spec.name}": ${what}`);
  };
  if (!spec.name) fail('name is required');
  if (!Number.isFinite(spec.x) || Math.abs(spec.x) > stickLength / 2) {
    fail(`x must be within the stick (±${stickLength / 2} cm), got ${spec.x}`);
  }
  if (!Number.isFinite(spec.depth) || spec.depth < 0) fail(`depth must be ≥ 0, got ${spec.depth}`);
  if (spec.rampTime !== undefined && !(spec.rampTime >= 0 && Number.isFinite(spec.rampTime))) {
    fail(`rampTime must be ≥ 0, got ${spec.rampTime}`);
  }
}
