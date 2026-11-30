// Loads the Jolt physics engine in the browser. Lives outside `src/sim` because it uses a
// Vite-specific `?url` import: Vite copies the `.wasm` into `dist/assets/` with a hashed name and
// returns its URL under the `/StickPhysics/` base, which we hand to Emscripten's `locateFile`.
import joltWasmUrl from 'jolt-physics/jolt-physics.wasm.wasm?url';
import type { StickPhysicsTestHook } from './test-hook';

export type SimModule = typeof import('./sim');

/**
 * Loads the sim module (and Jolt with it) in a separate chunk, so the scene renders before the
 * ~0.9 MiB (gzip) engine downloads. Reports progress on the test hook.
 */
export async function loadPhysics(hook: StickPhysicsTestHook): Promise<SimModule> {
  hook.physics = 'loading';
  try {
    const sim = await import('./sim');
    await sim.loadJolt({ wasmUrl: joltWasmUrl });
    hook.physics = 'ready';
    return sim;
  } catch (error) {
    hook.physics = 'error';
    throw error;
  }
}
