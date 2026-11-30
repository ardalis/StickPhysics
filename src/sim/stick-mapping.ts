/**
 * Maps a {@link StickDefinition} to the parameters of a segmented Jolt stick (ADR 001 §2).
 *
 * The stick is N rigid box segments of length ℓ = L/N, joined by N − 1 hinges about the thin
 * (width, local z) axis. Each hinge is a motor spring with
 *
 * - stiffness k = EI/ℓ (N·m/rad), and
 * - damping c = ζ·2·√(k·I_eff), where I_eff is half a segment's **scaled** bend-axis inertia
 *   about its own centre. The parallel-axis term is ignored, so the joint mode's true damping
 *   ratio is about ζ/2; tune ζ by behaviour, not by the number (ADR 001).
 *
 * Everything is computed in SI, then converted with `units.ts`. Building the bodies and
 * constraints from these values is #9's job; nothing here touches Jolt.
 *
 * Segment frame: local x along the stick, y through the thickness, z across the width.
 */
import {
  MAX_DAMPING_RATIO,
  stickDefinitionToSI,
  type StickDefinition,
  type StickPropertiesSI,
} from './stick-definition';
import {
  angularDampingToSim,
  angularStiffnessToSim,
  inertiaToSim,
  lengthToSim,
  massToSim,
} from './units';
import { vec3, type Vec3 } from './math';

/**
 * Simulation tuning constants, not material properties (ADR 001). Keep `bendInertiaScale` out
 * of mass, friction and every energy formula.
 */
export const STICK_SIM_TUNING = Object.freeze({
  /** Segments per stick by default (ℓ = 12.7 mm for the standard stick). */
  segmentCount: 9,
  /** Large-scene fallback (pairs with 1920 Hz substeps; loses ~26% of release energy). */
  largeSceneSegmentCount: 7,
  /**
   * Each segment's inertia about the bending (z) axis is this many times the ρ-derived value.
   * Lowers the stiff per-joint modes so 3840 Hz substeps are stable. Mass and the x/y inertia
   * stay physical.
   */
  bendInertiaScale: 10,
  /** Damping ratio ζ for normal play (the definition's default). */
  playDampingRatio: 0.05,
  /** Damping ratio ζ while settling a bomb into equilibrium (0.3–0.7 per ADR 001). */
  settlingDampingRatio: 0.5,
});

/** A segment's long axis (local x); hinge anchors sit at ±ℓ/2 along it. */
export const SEGMENT_LONG_AXIS: Vec3 = Object.freeze(vec3(1, 0, 0));
/** The hinge (bending) axis in each segment's local frame: z, the width direction (thin axis). */
export const SEGMENT_BEND_AXIS: Vec3 = Object.freeze(vec3(0, 0, 1));
/** Largest segment count accepted; the timestep caps useful N far lower (ADR 001: N = 17 needs 15 kHz). */
export const MAX_SEGMENT_COUNT = 64;

export interface StickSimOptions {
  /** Number of rigid segments, an integer ≥ 2. Defaults to `STICK_SIM_TUNING.segmentCount`. */
  readonly segmentCount?: number;
  /** Bend-axis inertia multiplier, ≥ 1. Defaults to `STICK_SIM_TUNING.bendInertiaScale`. */
  readonly bendInertiaScale?: number;
  /** Overrides the definition's damping ratio ζ (e.g. `STICK_SIM_TUNING.settlingDampingRatio`). */
  readonly dampingRatio?: number;
}

/** Everything #9 needs to build one segmented stick, in sim units (cm, kg, s). */
export interface StickSimParameters {
  /** The SI properties the mapping was computed from (mass, I, EI, ...). */
  readonly si: StickPropertiesSI;

  /** Number of rigid segments N. */
  readonly segmentCount: number;
  /** Number of hinges, N − 1. */
  readonly jointCount: number;
  /** Overall length L, cm. */
  readonly length: number;
  /** Segment length ℓ = L/N, cm. */
  readonly segmentLength: number;
  /** Box half extents of one segment (ℓ/2, t/2, w/2), cm. */
  readonly segmentHalfExtents: Vec3;
  /** Rounded-end radius for rendering, cm. Not part of the collision shape. */
  readonly endRadius: number;

  /** Mass of one segment, ρ·ℓ·w·t, kg (physical; never scaled). */
  readonly segmentMass: number;
  /** Physical solid-box inertia of one segment about its centre (x, y, z axes), kg·cm². */
  readonly segmentInertiaPhysical: Vec3;
  /**
   * The inertia to give Jolt (`EOverrideMassProperties_MassAndInertiaProvided`), kg·cm²: the
   * physical diagonal with z (the bending axis) × `bendInertiaScale`.
   */
  readonly segmentInertia: Vec3;
  readonly bendInertiaScale: number;

  /** Hinge spring stiffness k = EI/ℓ, sim angular stiffness (kg·cm²/s² per rad). */
  readonly jointStiffness: number;
  /** Hinge spring damping c = ζ·2·√(k·I_eff), sim angular damping (kg·cm²/s per rad). */
  readonly jointDamping: number;
  /** The ζ used for `jointDamping`. */
  readonly dampingRatio: number;

  /**
   * Jolt body friction: the definition's **static** μ. Jolt has one coefficient per body
   * (combined as √(μ₁μ₂)) and no kinetic μ.
   */
  readonly friction: number;
  readonly restitution: number;
}

/** Physical box inertia about the centre, axes along the box edges (SI in, SI out). */
function boxInertia(mass: number, x: number, y: number, z: number): Vec3 {
  return vec3(
    (mass * (y * y + z * z)) / 12,
    (mass * (x * x + z * z)) / 12,
    (mass * (x * x + y * y)) / 12,
  );
}

/** Maps `def` to segmented-stick simulation parameters. Throws a `RangeError` on bad input. */
export function mapStickToSim(
  def: StickDefinition,
  options: StickSimOptions = {},
): StickSimParameters {
  const segmentCount = options.segmentCount ?? STICK_SIM_TUNING.segmentCount;
  const bendInertiaScale = options.bendInertiaScale ?? STICK_SIM_TUNING.bendInertiaScale;
  const dampingRatio = options.dampingRatio ?? def.dampingRatio;
  if (!Number.isInteger(segmentCount) || segmentCount < 2 || segmentCount > MAX_SEGMENT_COUNT) {
    throw new RangeError(
      `segmentCount must be an integer from 2 to ${MAX_SEGMENT_COUNT} (got ${segmentCount})`,
    );
  }
  if (!Number.isFinite(bendInertiaScale) || bendInertiaScale < 1) {
    throw new RangeError(`bendInertiaScale must be a finite number ≥ 1 (got ${bendInertiaScale})`);
  }
  if (!Number.isFinite(dampingRatio) || dampingRatio < 0 || dampingRatio > MAX_DAMPING_RATIO) {
    throw new RangeError(
      `dampingRatio must be between 0 and ${MAX_DAMPING_RATIO} (got ${dampingRatio})`,
    );
  }

  const si = stickDefinitionToSI(def);

  // SI, per segment.
  const segLength = si.length / segmentCount;
  const segMass = si.mass / segmentCount;
  const physical = boxInertia(segMass, segLength, si.thickness, si.width);
  const bendInertia = physical.z * bendInertiaScale;
  const stiffness = si.bendingStiffness / segLength; // N·m/rad
  const effectiveInertia = bendInertia / 2;
  const damping = dampingRatio * 2 * Math.sqrt(stiffness * effectiveInertia); // N·m·s/rad

  return Object.freeze({
    si,
    segmentCount,
    jointCount: segmentCount - 1,
    length: lengthToSim(si.length),
    segmentLength: lengthToSim(segLength),
    segmentHalfExtents: Object.freeze(
      vec3(lengthToSim(segLength / 2), lengthToSim(si.thickness / 2), lengthToSim(si.width / 2)),
    ),
    endRadius: lengthToSim(si.endRadius),
    segmentMass: massToSim(segMass),
    segmentInertiaPhysical: Object.freeze(
      vec3(inertiaToSim(physical.x), inertiaToSim(physical.y), inertiaToSim(physical.z)),
    ),
    segmentInertia: Object.freeze(
      vec3(inertiaToSim(physical.x), inertiaToSim(physical.y), inertiaToSim(bendInertia)),
    ),
    bendInertiaScale,
    jointStiffness: angularStiffnessToSim(stiffness),
    jointDamping: angularDampingToSim(damping),
    dampingRatio,
    friction: si.staticFriction,
    restitution: si.restitution,
  });
}
