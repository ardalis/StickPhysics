// Loads the Jolt physics engine in the browser. Lives outside `src/sim` because it uses a
// Vite-specific `?url` import: Vite copies the `.wasm` into `dist/assets/` with a hashed name and
// returns its URL under the `/StickPhysics/` base, which we hand to Emscripten's `locateFile`.
import joltWasmUrl from 'jolt-physics/jolt-physics.wasm.wasm?url';
import type { JoltModule } from './sim';

export type PhysicsStatus = 'loading' | 'ready' | 'error';

/** Test hook read by the Playwright tests (see the `physics-testing` skill). */
export interface StickPhysicsTestHook {
  physics: PhysicsStatus;
}

declare global {
  interface Window {
    __stickPhysics?: StickPhysicsTestHook;
  }
}

/**
 * Loads the sim module (and Jolt with it) in a separate chunk, so the placeholder scene renders
 * before the ~0.9 MiB (gzip) engine downloads. The physics loop that uses it is #7.
 */
export async function loadPhysics(): Promise<JoltModule> {
  const hook: StickPhysicsTestHook = { physics: 'loading' };
  window.__stickPhysics = hook;
  try {
    const { loadJolt } = await import('./sim');
    const jolt = await loadJolt({ wasmUrl: joltWasmUrl });
    hook.physics = 'ready';
    return jolt;
  } catch (error) {
    hook.physics = 'error';
    throw error;
  }
}
