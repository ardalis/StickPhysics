/**
 * Heap-growth measurement for allocation tests (#31, #36). Node-only (it uses `node:v8` and
 * `process`), which is why it lives outside `src/sim`: the simulation is type-checked without
 * Node types.
 */
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';

/** Runs a full garbage collection. */
export function collectGarbage(): void {
  setFlagsFromString('--expose-gc');
  (runInNewContext('gc') as () => void)();
}

/**
 * Heap growth per call of `run`, bytes: the smallest usable figure of a few windows of `calls`
 * calls each, every window started right after a full GC. A full GC first empties the young
 * generation, so a near-zero allocation rate cannot be hidden by a collection inside the window;
 * a collection that still lands in a window makes its growth negative (unusable), so the
 * smallest non-negative window counts. Returns NaN if no window was usable.
 *
 * Warm `run` up first (a few thousand calls) so the JIT has optimized it: interpreted code boxes
 * doubles, which would count as allocation.
 */
export function heapGrowthPerCall(run: () => void, calls: number, windows = 3): number {
  let best = NaN;
  for (let attempt = 0; attempt < windows; attempt++) {
    collectGarbage();
    const before = process.memoryUsage().heapUsed;
    for (let i = 0; i < calls; i++) run();
    const growth = (process.memoryUsage().heapUsed - before) / calls;
    if (growth >= 0 && !(growth >= best)) best = growth;
  }
  return best;
}
