// Shared stick model and unit scales for the engine spike (issue #5).
// Everything here is in SI (m, kg, s, N). Scenarios convert to sim units at the boundary.

/** Standard craft stick, birch along the grain (see the stick-physics-domain skill). */
export const STANDARD_STICK = {
  length: 0.114,
  width: 0.01,
  thickness: 0.002,
  density: 650,
  youngsModulus: 12e9,
  staticFriction: 0.4,
  restitution: 0.3,
} as const;

export const GRAVITY = 9.81;

/** Second moment of area about the thin axis, I = w·t³/12 (m⁴). */
export function secondMomentThin(width: number, thickness: number): number {
  return (width * thickness ** 3) / 12;
}

/** Bending stiffness EI about the thin axis (N·m²). */
export function bendingStiffness(stick: typeof STANDARD_STICK): number {
  return stick.youngsModulus * secondMomentThin(stick.width, stick.thickness);
}

export function stickMass(stick: typeof STANDARD_STICK): number {
  return stick.density * stick.length * stick.width * stick.thickness;
}

/** Three-point bend, center load F on span L: δ = F·L³ / (48·EI). */
export function threePointDeflection(force: number, span: number, ei: number): number {
  return (force * span ** 3) / (48 * ei);
}

/** Simply supported, uniform load q (N/m) on span L: δ = 5·q·L⁴ / (384·EI). */
export function uniformLoadDeflection(q: number, span: number, ei: number): number {
  return (5 * q * span ** 4) / (384 * ei);
}

/** Energy stored by a center-loaded three-point bend at mid-span deflection δ: U = 24·EI·δ²/L³. */
export function threePointStoredEnergy(deflection: number, span: number, ei: number): number {
  return (24 * ei * deflection ** 2) / span ** 3;
}

/**
 * A unit scale maps SI quantities into sim units. Time is always seconds.
 * lengthPerMeter = sim length units per meter; massPerKg = sim mass units per kg.
 */
export interface UnitScale {
  readonly name: string;
  readonly lengthPerMeter: number;
  readonly massPerKg: number;
}

export const SCALES = {
  si: { name: 'm, kg', lengthPerMeter: 1, massPerKg: 1 },
  cmKg: { name: 'cm, kg', lengthPerMeter: 100, massPerKg: 1 },
  cmG: { name: 'cm, g', lengthPerMeter: 100, massPerKg: 1000 },
} as const satisfies Record<string, UnitScale>;

export class Units {
  readonly scale: UnitScale;
  // No parameter properties: Node's type stripping only supports erasable syntax.
  constructor(scale: UnitScale) {
    this.scale = scale;
  }
  length(m: number): number {
    return m * this.scale.lengthPerMeter;
  }
  toMeters(simLength: number): number {
    return simLength / this.scale.lengthPerMeter;
  }
  mass(kg: number): number {
    return kg * this.scale.massPerKg;
  }
  /** N → M·L/s² */
  force(n: number): number {
    return n * this.scale.massPerKg * this.scale.lengthPerMeter;
  }
  /** N·m, J, N·m/rad, kg·m² → M·L²(/s²) */
  torque(nm: number): number {
    return nm * this.scale.massPerKg * this.scale.lengthPerMeter ** 2;
  }
  toJoules(simEnergy: number): number {
    return simEnergy / (this.scale.massPerKg * this.scale.lengthPerMeter ** 2);
  }
}
