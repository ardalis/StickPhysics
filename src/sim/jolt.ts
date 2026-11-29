/**
 * Loading the Jolt Physics WASM module (ADR 001: `jolt-physics`, single-threaded build).
 *
 * We use the `jolt-physics/wasm` flavour, which loads a separate `.wasm` file:
 * - In Node (Vitest), Emscripten reads `jolt-physics.wasm.wasm` from next to its JS file, so
 *   `loadJolt()` needs no arguments.
 * - In the browser, the app passes the URL Vite resolved for the `.wasm` asset (see
 *   `src/main.ts`), so it is served from under the `/StickPhysics/` base on GitHub Pages.
 *   `src/sim` itself never uses Vite-specific imports.
 *
 * Do not switch to the `*-multithread` builds: they need COOP/COEP headers, which GitHub Pages
 * cannot send.
 */
import initJolt from 'jolt-physics/wasm';

/** The initialized Jolt module: every Jolt class, enum and `destroy` hang off this object. */
export type JoltModule = Awaited<ReturnType<typeof initJolt>>;

export interface LoadJoltOptions {
  /**
   * URL of `jolt-physics.wasm.wasm`. Required in the browser when the asset is bundled under a
   * different name or path; omit it in Node.
   */
  readonly wasmUrl?: string;
}

let loading: Promise<JoltModule> | undefined;
let loaded: JoltModule | undefined;

/**
 * Instantiates Jolt once and returns the same module on every later call. Options only apply to
 * the first call. If instantiation fails, the next call tries again.
 */
export function loadJolt(options: LoadJoltOptions = {}): Promise<JoltModule> {
  if (!loading) {
    const { wasmUrl } = options;
    const moduleArg =
      wasmUrl === undefined
        ? {}
        : {
            locateFile: (path: string, prefix: string) =>
              path.endsWith('.wasm') ? wasmUrl : prefix + path,
          };
    loading = initJolt(moduleArg).then(
      (jolt) => {
        loaded = jolt;
        return jolt;
      },
      (error: unknown) => {
        loading = undefined;
        throw error;
      },
    );
  }
  return loading;
}

/** The module loaded by {@link loadJolt}. Throws if it has not finished loading yet. */
export function getJolt(): JoltModule {
  if (!loaded) {
    throw new Error('Jolt is not loaded yet: await loadJolt() first.');
  }
  return loaded;
}
