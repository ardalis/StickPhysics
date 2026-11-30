/**
 * Popsicle stick definitions in real-world units (issue #8, story #1).
 *
 * This is the only place outside the UI that holds real-world units (mm, kg/m³, GPa). Use
 * {@link stickDefinitionToSI} to convert a definition to SI and compute its derived beam
 * properties, then `stick-mapping.ts` to get the simulation (Jolt) parameters in sim units.
 *
 * The stick's frame: length along x, thickness along y, width along z. It bends about its thin
 * axis (z, the width direction), with second moment of area I = w·t³/12.
 *
 * A definition holds material and geometry only. How many segments a stick is simulated with,
 * and its bend-inertia scale, are simulation tuning chosen per definition by `simTuningFor` in
 * `stick-mapping.ts` (ADR 002): standard and jumbo get N = 9, mini gets N = 7.
 */

export interface StickDefinition {
  /** Display name, e.g. "Standard". */
  readonly name: string;
  /** Overall length, end to end, mm. */
  readonly lengthMm: number;
  /** Width, mm. */
  readonly widthMm: number;
  /** Thickness, mm. Must not exceed the width: the stick bends about its thin axis. */
  readonly thicknessMm: number;
  /** Radius of the rounded ends in the length-width plane, mm (≤ width/2; width/2 = fully round). */
  readonly endRadiusMm: number;
  /** Density, kg/m³ (birch ≈ 650). */
  readonly densityKgPerM3: number;
  /** Young's modulus along the grain, GPa (birch ≈ 12). */
  readonly youngsModulusGPa: number;
  /**
   * Bending damping ratio ζ (unitless), used for the hinge damping c = ζ·2·√(k·I_eff).
   * 0.05 for normal play; see `STICK_SIM_TUNING` for the settling value.
   */
  readonly dampingRatio: number;
  /**
   * Static friction coefficient μs, stick on stick (wood on wood ≈ 0.4). This is what Jolt uses.
   * Jolt combines two bodies' μ as √(μ₁μ₂), so stick-on-ground friction is set on the ground
   * body, not here (see the ground-friction follow-up issue under story #1).
   */
  readonly staticFriction: number;
  /** Kinetic friction coefficient μk (≤ μs). Jolt has no separate kinetic μ; kept for the model. */
  readonly kineticFriction: number;
  /** Coefficient of restitution, 0–1 (birch ≈ 0.3). */
  readonly restitution: number;
}

/** The inclusive range a numeric definition field accepts. */
export interface StickFieldLimit {
  readonly min: number;
  readonly max: number;
}

/**
 * The range of each numeric field (#41): plausible craft sticks, widened for "what if" play, and
 * kept to what the simulation runs stably at its 3840 Hz substeps (measured headless; see
 * `docs/plans/2026-11-29-issue-041-stick-value-bounds.md` and ADR 002). Relations between fields
 * are checked too: thickness ≤ width, end radius ≤ width/2 and ≤ length/2, μk ≤ μs. The
 * simulation adds one more rule, a stiffness ceiling (`stickSimulationErrors` in
 * `stick-mapping.ts`).
 */
export const STICK_LIMITS: Readonly<
  Record<Exclude<keyof StickDefinition, 'name'>, StickFieldLimit>
> = Object.freeze({
  /** Mini is 65 mm and jumbo 150; 300 is a ruler. */
  lengthMm: { min: 40, max: 300 },
  /** A coffee stirrer to past a tongue depressor. The joint frequency does not depend on width. */
  widthMm: { min: 3, max: 30 },
  /** 0.5 mm is 5× the world's 0.1 mm penetration slop. Also at most the width. */
  thicknessMm: { min: 0.5, max: 5 },
  /** At most width/2 (fully round) as well; 15 is half the widest stick. */
  endRadiusMm: { min: 0, max: 15 },
  /** Balsa (≈ 150) to dense hardwoods and plastics. */
  densityKgPerM3: { min: 100, max: 1200 },
  /** Balsa (≈ 3), birch (12), bamboo (≈ 20). E = 1 GPa at ρ = 1500 flopped about on release. */
  youngsModulusGPa: { min: 2, max: 30 },
  /** Well past critical; ζ = 0 and ζ = 10 both settle. */
  dampingRatio: { min: 0, max: 10 },
  /** Rubber on rubber is about 1–2 (wood on wood 0.4). */
  staticFriction: { min: 0, max: 2 },
  /** At most μs as well. */
  kineticFriction: { min: 0, max: 2 },
  /** A restitution of 1 never settles: the stick bounces for good (birch ≈ 0.3). */
  restitution: { min: 0, max: 0.9 },
});

/** Upper bound accepted for a damping ratio ζ (well past critical; anything higher is a typo). */
export const MAX_DAMPING_RATIO = STICK_LIMITS.dampingRatio.max;

/** Birch, along the grain, dry (the `stick-physics-domain` defaults). */
export const BIRCH_MATERIAL = Object.freeze({
  densityKgPerM3: 650,
  youngsModulusGPa: 12,
  dampingRatio: 0.05,
  staticFriction: 0.4,
  kineticFriction: 0.3,
  restitution: 0.3,
});

export type StickPresetId = 'standard' | 'jumbo' | 'mini';

const preset = (
  name: string,
  lengthMm: number,
  widthMm: number,
  thicknessMm: number,
): StickDefinition =>
  Object.freeze({
    name,
    lengthMm,
    widthMm,
    thicknessMm,
    endRadiusMm: widthMm / 2,
    ...BIRCH_MATERIAL,
  });

/** Common craft-stick sizes, birch, with fully rounded ends. */
export const STICK_PRESETS: Readonly<Record<StickPresetId, StickDefinition>> = Object.freeze({
  standard: preset('Standard', 114, 10, 2),
  jumbo: preset('Jumbo', 150, 18, 1.8),
  mini: preset('Mini', 65, 6, 1.5),
});

export const DEFAULT_STICK: StickDefinition = STICK_PRESETS.standard;

/**
 * A custom stick: `base` (the standard preset by default) with `overrides` applied. If the
 * width changes and no end radius is given, the end stays fully rounded (r = width/2).
 * Throws a `RangeError` if the result is invalid.
 */
export function createStickDefinition(
  overrides: Partial<StickDefinition> = {},
  base: StickDefinition = DEFAULT_STICK,
): StickDefinition {
  const def = mergeStickDefinition(overrides, base);
  validateStickDefinition(def);
  return def;
}

/**
 * What {@link createStickDefinition} builds, without validating it: lets a form check a
 * candidate with {@link stickDefinitionErrors} before applying it.
 */
export function mergeStickDefinition(
  overrides: Partial<StickDefinition> = {},
  base: StickDefinition = DEFAULT_STICK,
): StickDefinition {
  const widthMm = overrides.widthMm ?? base.widthMm;
  const keepsRoundEnds = base.endRadiusMm === base.widthMm / 2;
  const endRadiusMm =
    overrides.endRadiusMm ??
    // A followed radius stays within its own limit, so a width typed out of range is the only
    // error reported.
    Math.min(
      keepsRoundEnds ? widthMm / 2 : Math.min(base.endRadiusMm, widthMm / 2),
      STICK_LIMITS.endRadiusMm.max,
    );
  return Object.freeze({
    ...base,
    name: 'Custom',
    ...overrides,
    widthMm,
    endRadiusMm,
  });
}

/** Returns a list of problems with `def`; empty when it is valid. */
export function stickDefinitionErrors(def: StickDefinition): string[] {
  const errors: string[] = [];
  const inRange = (
    key: keyof typeof STICK_LIMITS,
    unit = '',
    // A field also bounded by another one gets the tighter of the two upper limits.
    max = STICK_LIMITS[key].max,
  ): void => {
    const value = def[key];
    const { min } = STICK_LIMITS[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      errors.push(`${key} must be between ${min} and ${max}${unit} (got ${String(value)})`);
    }
  };

  const withinLimits = (key: keyof typeof STICK_LIMITS): boolean => {
    const value = def[key];
    const { min, max } = STICK_LIMITS[key];
    return typeof value === 'number' && value >= min && value <= max;
  };

  inRange('lengthMm', ' mm');
  inRange('widthMm', ' mm');
  inRange('thicknessMm', ' mm');
  // A field bounded by another one too uses it only while that one is in range, so one bad value
  // gets one message (a round end follows a width typed out of range).
  const endRadiusMax = STICK_LIMITS.endRadiusMm.max;
  inRange(
    'endRadiusMm',
    ' mm',
    withinLimits('widthMm') ? Math.min(endRadiusMax, def.widthMm / 2) : endRadiusMax,
  );
  inRange('densityKgPerM3', ' kg/m³');
  inRange('youngsModulusGPa', ' GPa');
  inRange('dampingRatio');
  inRange('staticFriction');
  const kineticMax = STICK_LIMITS.kineticFriction.max;
  inRange(
    'kineticFriction',
    '',
    withinLimits('staticFriction') ? Math.min(kineticMax, def.staticFriction) : kineticMax,
  );
  inRange('restitution');

  // Relations between fields, only once both are in range (else the range error says it).
  const both = (a: keyof typeof STICK_LIMITS, b: keyof typeof STICK_LIMITS) =>
    withinLimits(a) && withinLimits(b);
  if (both('thicknessMm', 'widthMm') && def.thicknessMm > def.widthMm) {
    errors.push('thicknessMm must not exceed widthMm (the stick bends about its thin axis)');
  }
  if (both('endRadiusMm', 'lengthMm') && 2 * def.endRadiusMm > def.lengthMm) {
    errors.push('endRadiusMm must be at most half of lengthMm');
  }
  return errors;
}

/** Throws a `RangeError` listing every problem if `def` is invalid. */
export function validateStickDefinition(def: StickDefinition): void {
  const errors = stickDefinitionErrors(def);
  if (errors.length > 0) {
    throw new RangeError(`Invalid stick definition "${def.name}": ${errors.join('; ')}`);
  }
}

/** Millimetres → metres. */
export const mmToMetres = (mm: number): number => mm / 1000;
/** Gigapascals → pascals. */
export const gpaToPascals = (gpa: number): number => gpa * 1e9;

/** A stick definition in SI units, with its derived beam properties. */
export interface StickPropertiesSI {
  /** m */
  readonly length: number;
  /** m */
  readonly width: number;
  /** m */
  readonly thickness: number;
  /** m */
  readonly endRadius: number;
  /** kg/m³ */
  readonly density: number;
  /** Pa */
  readonly youngsModulus: number;
  readonly dampingRatio: number;
  readonly staticFriction: number;
  readonly kineticFriction: number;
  readonly restitution: number;
  /**
   * kg, ρ·L·w·t: the mass of the box the segments are built from. The rounded ends are a
   * rendering detail and are not subtracted.
   */
  readonly mass: number;
  /** Second moment of area about the thin (bending) axis, w·t³/12, m⁴. */
  readonly secondMomentOfArea: number;
  /** Bending stiffness E·I, N·m². */
  readonly bendingStiffness: number;
}

/** Converts `def` to SI and computes mass, I and EI. Throws if `def` is invalid. */
export function stickDefinitionToSI(def: StickDefinition): StickPropertiesSI {
  validateStickDefinition(def);
  const length = mmToMetres(def.lengthMm);
  const width = mmToMetres(def.widthMm);
  const thickness = mmToMetres(def.thicknessMm);
  const youngsModulus = gpaToPascals(def.youngsModulusGPa);
  const secondMomentOfArea = (width * thickness ** 3) / 12;
  return Object.freeze({
    length,
    width,
    thickness,
    endRadius: mmToMetres(def.endRadiusMm),
    density: def.densityKgPerM3,
    youngsModulus,
    dampingRatio: def.dampingRatio,
    staticFriction: def.staticFriction,
    kineticFriction: def.kineticFriction,
    restitution: def.restitution,
    mass: def.densityKgPerM3 * length * width * thickness,
    secondMomentOfArea,
    bendingStiffness: youngsModulus * secondMomentOfArea,
  });
}
