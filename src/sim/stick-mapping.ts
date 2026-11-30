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
  STICK_LIMITS,
  STICK_PRESETS,
  stickDefinitionErrors,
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
  /**
   * Segments per stick by default, and the most {@link simTuningFor} picks (ℓ = 12.7 mm for the
   * standard stick). Sticks whose joints would be too stiff at this N get fewer (ADR 002).
   */
  segmentCount: 9,
  /** Large-scene fallback (pairs with 1920 Hz substeps; loses ~26% of release energy). */
  largeSceneSegmentCount: 7,
  /**
   * Each segment's inertia about the bending (z) axis is this many times the ρ-derived value.
   * Lowers the stiff per-joint modes so 3840 Hz substeps are stable. Mass and the x/y inertia
   * stay physical.
   */
  bendInertiaScale: 10,
  /**
   * The largest bend-inertia scale {@link simTuningFor} uses before it drops to fewer segments
   * (ADR 002). A scale s adds about (s − 1)/N² to the stick's spin inertia about its width axis.
   */
  maxBendInertiaScale: 20,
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
  /** Number of rigid segments, an integer ≥ 2. Defaults to {@link simTuningFor}'s choice. */
  readonly segmentCount?: number;
  /**
   * Bend-axis inertia multiplier, ≥ 1. Defaults to {@link bendInertiaScaleFor} at the segment
   * count in use (`STICK_SIM_TUNING.bendInertiaScale` unless the joints need more).
   */
  readonly bendInertiaScale?: number;
  /** Overrides the definition's damping ratio ζ (e.g. `STICK_SIM_TUNING.settlingDampingRatio`). */
  readonly dampingRatio?: number;
  /**
   * Let the joints twist about the stick's long axis on a torsion spring (k = GJ/ℓ), as well as
   * bend (ADR 004). Off by default (ADR 001's hinges lock twist), and it stays off (ADR 005).
   * Woven sticks need it: without twist, sloped planks meet edge to face where they cross and the
   * weave rolls apart. It is on for `buildWeave` (unless told otherwise) and for the builder's
   * bent sticks (`createStickOnProfile` via the scene description); every straight stick, press
   * point scene and validated preset uses hinges. Twist joints also twist a planar bend by a few
   * mrad and slow a stick's roll with × 10 long-axis inertia, so do not turn them on for sticks
   * that do not cross other sticks.
   *
   * A stick with fewer than {@link MIN_TWIST_SEGMENT_COUNT} segments gets hinges even when this is
   * true (#86); `StickSimParameters.torsion` says which joint was built.
   */
  readonly torsion?: boolean;
}

/**
 * The fewest segments a stick needs to get twisting joints (#86, ADR 005). With fewer, as for
 * the very short or stiff sticks {@link simTuningFor} gives three segments, `torsion: true` builds
 * hinges instead. Such a stick's joints run near the joint-frequency ceiling (h·ω ≈ 2.5–4.4), so
 * it springs free within a substep or two and its launch comes from one substep's contact
 * impulses. Those depend on the segments' long-axis inertia (contact points across the width
 * have a lever arm about the long axis), and the twisting joints' inertia (× 10 or more) made the
 * contacts absorb most of the release: 0.07–0.14 of the stored energy against 0.18–0.51 on hinges
 * (peak, in the same release as `stick-bounds.test.ts` but sampled every substep).
 */
export const MIN_TWIST_SEGMENT_COUNT = 5;

/** Torsion (twist) joint constants, for {@link StickSimOptions.torsion} (ADR 004). */
export const STICK_TORSION = Object.freeze({
  /**
   * Shear modulus along the grain as a fraction of Young's modulus. Birch: G_LT ≈ 0.6–0.9 GPa
   * against E_L ≈ 12 GPa, so ≈ 1/16 (Wood Handbook, FPL-GTR-282, table 5-1: G_LR/E_L ≈ 0.068
   * for yellow birch).
   */
  shearModulusRatio: 1 / 16,
});

/**
 * Saint-Venant torsion constant of a solid w × t rectangle (t ≤ w), m⁴:
 * J ≈ w·t³·(1/3 − 0.21·(t/w)·(1 − t⁴/(12·w⁴))) (Roark, table 10.7).
 */
export function torsionConstant(width: number, thickness: number): number {
  const w = Math.max(width, thickness);
  const t = Math.min(width, thickness);
  const r = t / w;
  return w * t ** 3 * (1 / 3 - 0.21 * r * (1 - r ** 4 / 12));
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
   * Whether the joints also twist (ADR 004): `StickSimOptions.torsion`, except that a stick with
   * fewer than {@link MIN_TWIST_SEGMENT_COUNT} segments always gets hinges (#86). The twist values
   * below are 0 when false.
   */
  readonly torsion: boolean;
  /** Twist spring stiffness k_t = G·J/ℓ, sim angular stiffness. */
  readonly twistStiffness: number;
  /** Twist spring damping c_t = ζ·2·√(k_t·I_x/2), sim angular damping. */
  readonly twistDamping: number;
  /**
   * Long-axis (x) inertia multiplier applied to `segmentInertia.x` (1 without torsion):
   * max(`STICK_SIM_TUNING.bendInertiaScale`, the scale that keeps the twist joint at or below
   * {@link MAX_JOINT_FREQUENCY}). A smaller scale left woven sticks moving (ADR 004).
   */
  readonly twistInertiaScale: number;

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
  // With no segment count given, both defaults come from the rule; with one given, the default
  // scale follows the rule for that N.
  const tuning: Partial<StickSimTuning> =
    options.segmentCount === undefined ? simTuningFor(def) : { segmentCount: options.segmentCount };
  const segmentCount = tuning.segmentCount ?? STICK_SIM_TUNING.segmentCount;
  assertSegmentCount(segmentCount);
  const bendInertiaScale =
    options.bendInertiaScale ?? tuning.bendInertiaScale ?? bendInertiaScaleFor(def, segmentCount);
  const dampingRatio = options.dampingRatio ?? def.dampingRatio;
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

  // Twist (ADR 004): k_t = G·J/ℓ; the long-axis inertia gets the same × 10 floor as bending, or
  // more if the joint frequency ceiling needs it. Not below MIN_TWIST_SEGMENT_COUNT (#86).
  const torsion = options.torsion === true && segmentCount >= MIN_TWIST_SEGMENT_COUNT;
  const twistStiffness = torsion
    ? (STICK_TORSION.shearModulusRatio *
        si.youngsModulus *
        torsionConstant(si.width, si.thickness)) /
      segLength
    : 0;
  const twistInertiaScale = torsion
    ? Math.max(
        STICK_SIM_TUNING.bendInertiaScale,
        twistStiffness / physical.x / MAX_JOINT_FREQUENCY ** 2, // rad/s: the same in SI
      )
    : 1;
  const twistInertia = physical.x * twistInertiaScale;
  const twistDamping = torsion
    ? dampingRatio * 2 * Math.sqrt(twistStiffness * (twistInertia / 2))
    : 0;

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
      vec3(inertiaToSim(twistInertia), inertiaToSim(physical.y), inertiaToSim(bendInertia)),
    ),
    bendInertiaScale,
    jointStiffness: angularStiffnessToSim(stiffness),
    jointDamping: angularDampingToSim(damping),
    dampingRatio,
    torsion,
    twistStiffness: angularStiffnessToSim(twistStiffness),
    twistDamping: angularDampingToSim(twistDamping),
    twistInertiaScale,
    friction: si.staticFriction,
    restitution: si.restitution,
  });
}

function assertSegmentCount(segmentCount: number): void {
  if (!Number.isInteger(segmentCount) || segmentCount < 2 || segmentCount > MAX_SEGMENT_COUNT) {
    throw new RangeError(
      `segmentCount must be an integer from 2 to ${MAX_SEGMENT_COUNT} (got ${segmentCount})`,
    );
  }
}

/**
 * Hinge damping c = ζ·2·√(k·I_eff), sim units (kg·cm²/s per rad), for a stick already mapped
 * with {@link mapStickToSim}: the same formula, so a stick can switch between the play and
 * settling ratios at run time (`SegmentedStick.setDampingRatio`, #12).
 */
export function jointDampingFor(
  params: Pick<StickSimParameters, 'jointStiffness' | 'segmentInertia'>,
  dampingRatio: number,
): number {
  if (!Number.isFinite(dampingRatio) || dampingRatio < 0 || dampingRatio > MAX_DAMPING_RATIO) {
    throw new RangeError(
      `dampingRatio must be between 0 and ${MAX_DAMPING_RATIO} (got ${dampingRatio})`,
    );
  }
  return dampingRatio * 2 * Math.sqrt((params.jointStiffness * params.segmentInertia.z) / 2);
}

/**
 * Natural frequency of one hinge, ω = √(k/I_z), rad/s, from the spring stiffness and the
 * **solver** (scaled) bend-axis inertia. This stiff mode limits the substep: Jolt goes unstable
 * abruptly once it rises too far for the step (ADR 001, ADR 002).
 */
export function jointFrequency(
  params: Pick<StickSimParameters, 'jointStiffness' | 'segmentInertia'>,
): number {
  return Math.sqrt(params.jointStiffness / params.segmentInertia.z);
}

/**
 * The highest joint frequency the default tuning allows, rad/s (≈ 1.67e4, so h·ω ≈ 4.4 at
 * 3840 Hz): the standard stick at N = 9 and bend inertia × 10, the configuration ADR 001
 * validated at the world's 3840 Hz substep rate. {@link simTuningFor} keeps every stick at or
 * below it (ADR 002).
 */
export const MAX_JOINT_FREQUENCY = jointFrequency(
  mapStickToSim(STICK_PRESETS.standard, {
    segmentCount: STICK_SIM_TUNING.segmentCount,
    bendInertiaScale: STICK_SIM_TUNING.bendInertiaScale,
    // The bend frequency does not depend on twist, and the twist branch reads this constant.
    torsion: false,
  }),
);

/**
 * The bend-inertia scale `def` needs at `segmentCount` to keep its joints at or below
 * {@link MAX_JOINT_FREQUENCY}, and never less than `STICK_SIM_TUNING.bendInertiaScale`. Since
 * ω² ∝ 1/scale, the needed scale is (ω at × 1 / ω_max)².
 */
export function bendInertiaScaleFor(def: StickDefinition, segmentCount: number): number {
  assertSegmentCount(segmentCount);
  const unscaled = jointFrequency(
    mapStickToSim(def, { segmentCount, bendInertiaScale: 1, torsion: false }),
  );
  return Math.max(STICK_SIM_TUNING.bendInertiaScale, (unscaled / MAX_JOINT_FREQUENCY) ** 2);
}

/** A stick's default segment count and bend-inertia scale, from {@link simTuningFor}. */
export interface StickSimTuning {
  readonly segmentCount: number;
  readonly bendInertiaScale: number;
}

/** Fewest segments {@link simTuningFor} picks: three, so one segment still sits at mid-span. */
export const MIN_DEFAULT_SEGMENT_COUNT = 3;

/**
 * The default segment count and bend-inertia scale for `def` (ADR 002). The rule keeps every
 * stick's joints at or below {@link MAX_JOINT_FREQUENCY}, so the world's single 3840 Hz substep
 * rate stays stable whatever sticks a scene mixes:
 *
 * 1. Take the largest **odd** N from `STICK_SIM_TUNING.segmentCount` (9) down to 3 whose needed
 *    scale ({@link bendInertiaScaleFor}) is at most `STICK_SIM_TUNING.maxBendInertiaScale` (20).
 *    Odd, so a segment sits at mid-span under a centred load or press.
 * 2. Use that scale: max(10, needed).
 * 3. If even N = 3 needs more than 20, the stick is too stiff to simulate: throw a `RangeError`
 *    ({@link stickSimulationErrors} reports it up front). ADR 002 first fell back to N = 3 with
 *    the needed scale, but that released more energy than it stored from × 80 up (#41).
 *
 * The presets get: standard and jumbo 9 × 10, mini 7 × 19.45.
 */
export function simTuningFor(def: StickDefinition): StickSimTuning {
  const maxOdd = STICK_SIM_TUNING.segmentCount - (1 - (STICK_SIM_TUNING.segmentCount % 2));
  let segmentCount = maxOdd;
  let bendInertiaScale = bendInertiaScaleFor(def, segmentCount);
  while (
    segmentCount > MIN_DEFAULT_SEGMENT_COUNT &&
    bendInertiaScale > STICK_SIM_TUNING.maxBendInertiaScale
  ) {
    segmentCount -= 2;
    bendInertiaScale = bendInertiaScaleFor(def, segmentCount);
  }
  if (bendInertiaScale > STICK_SIM_TUNING.maxBendInertiaScale) {
    throw new RangeError(`Invalid stick definition "${def.name}": ${tooStiffError(def)}`);
  }
  return Object.freeze({ segmentCount, bendInertiaScale });
}

/**
 * How many segments a woven stick gets (#99, ADR 004's amendment), where the widest stick that
 * crosses it is `crossingWidth` cm wide: {@link simTuningFor}'s count if that stick fits on one
 * segment (ℓ > `crossingWidth`), otherwise the largest count below it, in steps of two (so a
 * centred crossing stays on a segment's middle), that it fits on, down to
 * {@link MIN_TWIST_SEGMENT_COUNT} (a woven stick needs twisting joints). If none fits, the
 * default count stands.
 *
 * Why: a crossing wider than a segment always covers a joint, and it can split into a loaded
 * contact and lightly loaded slivers on the next segment that sit at the friction limit, so the
 * weave's tips chatter for good instead of coming to rest. The jumbo stick (18 mm wide, 16.7 mm
 * segments at N = 9) is the case: its woven bomb never armed, and at N = 7 (21.4 mm) it arms in
 * 1 s. Not every such weave chatters (a 114 × 16 mm or 150 × 20 mm stick's bomb arms at N = 9 as
 * well as at 7), but none measured did worse on fewer segments (ADR 004's #99 amendment). The
 * standard (10 mm on 12.7 mm) and mini (6 mm on 9.3 mm) sticks keep their counts.
 *
 * The width is compared as if the sticks cross square: a stick crossing at angle θ covers
 * w / sin θ along this one, and this does not check where along the stick a crossing falls.
 *
 * Throws a `RangeError` if `def` is invalid or `crossingWidth` is not a finite number ≥ 0.
 */
export function wovenSegmentCount(def: StickDefinition, crossingWidth: number): number {
  if (!Number.isFinite(crossingWidth) || crossingWidth < 0) {
    throw new RangeError(`crossingWidth must be a finite number ≥ 0 cm (got ${crossingWidth})`);
  }
  const { segmentCount } = simTuningFor(def);
  const length = lengthToSim(stickDefinitionToSI(def).length);
  const fits = (n: number) => length / n > crossingWidth;
  for (let n = segmentCount; n >= MIN_TWIST_SEGMENT_COUNT; n -= 2) {
    if (fits(n)) return n;
  }
  return segmentCount;
}

/**
 * The thickest `def` could be, its other values unchanged, for {@link simTuningFor} to find a
 * tuning (mm); `Infinity` if any thickness would do. With ℓ = L/3 and no inertia scale, a joint
 * runs at ω² = E·t²/(ρ·ℓ²·(ℓ² + t²)) (ADR 002). Allowing ω² ≤ C = s_max·ω_max² and solving for t:
 * t_max = ℓ²·√(C·ρ / (E − C·ρ·ℓ²)), unbounded when E ≤ C·ρ·ℓ². Throws if `def` is invalid.
 */
export function maxThicknessFor(def: StickDefinition): number {
  const si = stickDefinitionToSI(def);
  const l = si.length / MIN_DEFAULT_SEGMENT_COUNT;
  const allowed = STICK_SIM_TUNING.maxBendInertiaScale * MAX_JOINT_FREQUENCY ** 2;
  const margin = si.youngsModulus - allowed * si.density * l * l;
  if (margin <= 0) return Number.POSITIVE_INFINITY;
  return l * l * Math.sqrt((allowed * si.density) / margin) * 1000;
}

function tooStiffError(def: StickDefinition): string {
  // Rounded down to the panel's 0.1 mm step (less a rounding error), so the value shown is
  // itself accepted.
  const max = Math.floor(maxThicknessFor(def) * 10 - 1e-9) / 10;
  return (
    `thicknessMm must be at most ${max} mm for this lengthMm, youngsModulusGPa and ` +
    `densityKgPerM3, or the stick is too stiff for the simulation to run stably`
  );
}

/**
 * Everything that keeps `def` from being simulated: {@link stickDefinitionErrors} (field ranges
 * and relations), then the stiffness ceiling of {@link simTuningFor} (#41). Empty when the stick
 * can be built. Use this, not `stickDefinitionErrors` alone, to check a stick before building it.
 */
export function stickSimulationErrors(def: StickDefinition): string[] {
  const errors = stickDefinitionErrors(def);
  // The ceiling depends on these four values only (not the width, ADR 002), so check it whenever
  // they are valid, alongside any unrelated errors: a stick with only those four of `def`.
  const core: StickDefinition = {
    ...STICK_PRESETS.standard,
    name: def.name,
    lengthMm: def.lengthMm,
    thicknessMm: def.thicknessMm,
    youngsModulusGPa: def.youngsModulusGPa,
    densityKgPerM3: def.densityKgPerM3,
    widthMm: STICK_LIMITS.widthMm.max,
    endRadiusMm: 0,
  };
  if (stickDefinitionErrors(core).length > 0) return errors;
  const needed = bendInertiaScaleFor(core, MIN_DEFAULT_SEGMENT_COUNT);
  return needed > STICK_SIM_TUNING.maxBendInertiaScale ? [...errors, tooStiffError(core)] : errors;
}
