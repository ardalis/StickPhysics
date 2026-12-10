import { MOON_GRAVITY_SI, STANDARD_GRAVITY_SI } from '../sim/units';

/**
 * Named gravities for the scene settings (#190). Gravity is still saved and applied as a number,
 * m/s². The preset select only names it: Custom labels any other typed value.
 */
export type GravityPresetId = 'earth' | 'moon' | 'custom';

export interface GravityPreset {
  readonly id: GravityPresetId;
  readonly label: string;
  /** m/s²; Custom has none. */
  readonly gravitySI?: number;
}

export const GRAVITY_PRESETS: readonly GravityPreset[] = Object.freeze([
  { id: 'earth', label: 'Earth', gravitySI: STANDARD_GRAVITY_SI },
  { id: 'moon', label: 'Moon', gravitySI: MOON_GRAVITY_SI },
  { id: 'custom', label: 'Custom' },
]);

/**
 * The preset this gravity is exactly, or Custom. Exact, so a preset's label never hides a
 * different value (9.814 is Custom, not Earth).
 */
export function gravityPresetFor(gravitySI: number): GravityPresetId {
  const match = GRAVITY_PRESETS.find((p) => p.gravitySI === gravitySI);
  return match?.id ?? 'custom';
}

/** The gravity a preset sets, or undefined for Custom (or an unknown id). */
export function gravityForPreset(id: string): number | undefined {
  return GRAVITY_PRESETS.find((p) => p.id === id)?.gravitySI;
}
