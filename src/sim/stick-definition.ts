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

/** Upper bound accepted for a damping ratio ζ (well past critical; anything higher is a typo). */
export const MAX_DAMPING_RATIO = 10;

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
    (keepsRoundEnds ? widthMm / 2 : Math.min(base.endRadiusMm, widthMm / 2));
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
  const positive = (key: keyof StickDefinition): void => {
    const value = def[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      errors.push(`${key} must be a positive finite number (got ${String(value)})`);
    }
  };
  const inRange = (key: keyof StickDefinition, min: number, max: number): void => {
    const value = def[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
      errors.push(`${key} must be between ${min} and ${max} (got ${String(value)})`);
    }
  };

  positive('lengthMm');
  positive('widthMm');
  positive('thicknessMm');
  positive('densityKgPerM3');
  positive('youngsModulusGPa');
  inRange('endRadiusMm', 0, def.widthMm / 2);
  inRange('dampingRatio', 0, MAX_DAMPING_RATIO);
  inRange('staticFriction', 0, 10);
  inRange('kineticFriction', 0, def.staticFriction);
  inRange('restitution', 0, 1);

  if (def.thicknessMm > def.widthMm) {
    errors.push('thicknessMm must not exceed widthMm (the stick bends about its thin axis)');
  }
  if (2 * def.endRadiusMm > def.lengthMm) {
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
