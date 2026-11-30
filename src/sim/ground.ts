/**
 * Ground surfaces and how their friction maps onto Jolt.
 *
 * Friction is a property of a *pair* of surfaces (wood on carpet), but Jolt stores one
 * coefficient per body and combines a pair as √(μ₁μ₂) (ADR 001 §4). So a surface preset records
 * the pair's static coefficient against a stick (from the `stick-physics-domain` table), and the
 * ground body's own coefficient is solved from the stick's: μ_ground = μ_pair² / μ_stick.
 */
import { vec3, type Vec3 } from './math';

export interface SurfacePreset {
  readonly id: SurfaceId;
  readonly label: string;
  /** Static friction coefficient of a wooden stick on this surface. */
  readonly stickPairFriction: number;
}

export type SurfaceId = 'table' | 'wood-floor' | 'carpet';

export const SURFACES: Readonly<Record<SurfaceId, SurfacePreset>> = Object.freeze({
  table: { id: 'table', label: 'Table (laminate)', stickPairFriction: 0.35 },
  'wood-floor': { id: 'wood-floor', label: 'Wood floor', stickPairFriction: 0.4 },
  carpet: { id: 'carpet', label: 'Carpet', stickPairFriction: 0.6 },
});

export const DEFAULT_SURFACE: SurfaceId = 'table';

/** Ground slab size, cm: 200 × 200 cm, 2 cm thick, with its top face at y = 0. */
export const GROUND_HALF_EXTENTS: Vec3 = Object.freeze(vec3(100, 1, 100));

/** The coefficient Jolt uses for a contact between bodies with coefficients `a` and `b`. */
export function combinedFriction(a: number, b: number): number {
  return Math.sqrt(a * b);
}

/**
 * The ground body's coefficient that makes a body with coefficient `stickFriction` see
 * `pairFriction` against it.
 */
export function groundFrictionFor(pairFriction: number, stickFriction: number): number {
  if (!(stickFriction > 0)) {
    throw new RangeError(`stickFriction must be positive, got ${stickFriction}`);
  }
  if (!(pairFriction >= 0)) {
    throw new RangeError(`pairFriction must be ≥ 0, got ${pairFriction}`);
  }
  return (pairFriction * pairFriction) / stickFriction;
}

export function isSurfaceId(value: string): value is SurfaceId {
  return Object.hasOwn(SURFACES, value);
}
