// Shared helpers for deterministic, headless physics tests (see the `physics-testing` skill).
import type { PhysicsWorld } from '../world';

/** |actual − expected| / |expected|. */
export function relativeError(actual: number, expected: number): number {
  if (expected === 0) throw new RangeError('relativeError: expected must be non-zero');
  return Math.abs(actual - expected) / Math.abs(expected);
}

/** Steps `world` for `seconds` of sim time, rounded to whole frames. Returns the frame count. */
export function stepFor(world: PhysicsWorld, seconds: number): number {
  const frames = Math.round(seconds / world.frameDt);
  for (let i = 0; i < frames; i++) world.step();
  return frames;
}

/** Steps until `done()` is true or `maxSeconds` pass. Returns whether `done()` became true. */
export function stepUntil(world: PhysicsWorld, done: () => boolean, maxSeconds: number): boolean {
  const maxFrames = Math.round(maxSeconds / world.frameDt);
  for (let i = 0; i < maxFrames; i++) {
    world.step();
    if (done()) return true;
  }
  return false;
}
