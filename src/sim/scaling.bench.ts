/**
 * Physics cost against scene size (#17): one fixed frame (`world.step()`, 1/240 s) of 10, 50, 100
 * and 250 standard sticks lying criss-cross on the ground (`testing/stick-field.ts`). Rendering
 * is timed separately, in `src/render/scaling.bench.ts`.
 *
 * - **one frame**: the default model (N = 9 segments, 16 substeps = 3840 Hz) against ADR 001's
 *   large-scene fallback (N = 7, 8 substeps = 1920 Hz). Real time needs a frame in 4.17 ms;
 *   4.17 ms over the mean is the real-time factor.
 * - **frame overhead**: the two passes `step()` runs besides Jolt's own `Step` (16 skipped-rotation
 *   passes, #34, and one non-finite guard, #87), reading through Jolt's getters as before #17
 *   (`testing/reference-step-passes.ts`) against the world's heap reads.
 *
 * Run with `npm run bench` (or `npx vitest bench --run src/sim/scaling.bench.ts`). Benchmarks
 * report numbers only; they are not part of `npm run verify`. Other processes on the machine move
 * these numbers by ±40% between runs: compare within one run, not across runs.
 */
import { test } from 'vitest';
import { ReferencePasses } from './testing/reference-step-passes';
import { STICK_COUNTS, stickField } from './testing/stick-field';
import { SUBSTEPS, type PhysicsWorld } from './world';

/** The world's private per-frame passes, called directly to time them on their own. */
interface StepPasses {
  integrateSkippedRotations(h: number): void;
  assertFiniteBodies(): void;
}

// 250 sticks take on the order of a second per frame, and building each world steps 12 frames
// first; a loaded machine can be several times slower.
const BENCH_TIMEOUT = { timeout: 900_000 };
/** Few iterations for the big scenes: each one is a whole frame. */
const runOptions = (count: number) =>
  count >= 100
    ? { iterations: 5, time: 0, warmupIterations: 1, warmupTime: 0 }
    : { iterations: 10 };

for (const count of STICK_COUNTS) {
  test(`one frame, ${count} sticks`, BENCH_TIMEOUT, async ({ bench }) => {
    const standard = stickField(count).world;
    let fallback: PhysicsWorld | undefined;
    try {
      const fast = (fallback = stickField(count, {
        segmentCount: 7,
        substeps: SUBSTEPS / 2,
      }).world);
      await bench.compare(
        bench('N = 9 at 3840 Hz (default)', () => standard.step()),
        bench('N = 7 at 1920 Hz (ADR 001 large-scene fallback)', () => fast.step()),
        runOptions(count),
      );
    } finally {
      standard.dispose();
      fallback?.dispose();
    }
  });

  test(`frame overhead besides Jolt's Step, ${count} sticks`, BENCH_TIMEOUT, async ({ bench }) => {
    const { world } = stickField(count);
    const passes = world as unknown as StepPasses;
    const reference = new ReferencePasses(world);
    const h = world.substepDt;
    try {
      await bench.compare(
        bench('before #17: Jolt getters', () => {
          for (let i = 0; i < world.substeps; i++) reference.integrateSkippedRotations(h);
          if (!reference.bodiesAreFinite()) throw new Error('non-finite body');
        }),
        bench('after: heap reads', () => {
          for (let i = 0; i < world.substeps; i++) passes.integrateSkippedRotations(h);
          passes.assertFiniteBodies();
        }),
      );
    } finally {
      reference.dispose();
      world.dispose();
    }
  });
}
