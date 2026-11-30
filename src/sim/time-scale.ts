/**
 * Slow-motion limits for `SimController.timeScale` (#11), in a module of their own so the main
 * thread can clamp a time scale without loading the simulation (ADR 006: the physics runs in a
 * Web Worker). `sim-controller.ts` re-exports them.
 */

/** Slow-motion range (simulated s per real s). */
export const MIN_TIME_SCALE = 0.05;
export const MAX_TIME_SCALE = 1;

/** Clamps to [{@link MIN_TIME_SCALE}, {@link MAX_TIME_SCALE}]; rejects non-finite values. */
export function clampTimeScale(value: number): number {
  if (!Number.isFinite(value)) throw new RangeError(`timeScale must be finite, got ${value}`);
  return Math.min(Math.max(value, MIN_TIME_SCALE), MAX_TIME_SCALE);
}
