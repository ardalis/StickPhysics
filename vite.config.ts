import { randomUUID } from 'node:crypto';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/** The `<meta name>` that carries the build id. The regex in e2e/support/global-setup.ts matches it. */
const BUILD_ID_META = 'stickphysics-build';

/**
 * Stamps every production build's `index.html` with a fresh random id, so the e2e suite can
 * check that the server it tests serves this checkout's `dist` and not another worktree's (#45).
 * Random only: nothing about the build machine reaches the deployed page.
 */
function buildId(): Plugin {
  const id = randomUUID();
  return {
    name: 'stickphysics-build-id',
    apply: 'build',
    transformIndexHtml: () => [
      { tag: 'meta', attrs: { name: BUILD_ID_META, content: id }, injectTo: 'head' },
    ],
  };
}

// Served from https://<owner>.github.io/StickPhysics/ on GitHub Pages, so every asset URL
// must be prefixed with the repository name. The dev server and preview use the same base.
export default defineConfig({
  base: '/StickPhysics/',
  plugins: [buildId()],
  // Local e2e runs build into .e2e-dist/ (#53); `npm run dev` must not watch those builds.
  server: { watch: { ignored: ['**/.e2e-dist/**'] } },
  // The physics runs in a module worker (ADR 006): ES output, so it is loaded with
  // `{ type: 'module' }` and may import (or later split) like the main bundle.
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    // Three.js's WebGLRenderer alone is ~500 kB minified (~130 kB gzip), and Jolt's Emscripten
    // glue (in the physics worker's chunk since #106; the WASM itself is a separate asset) is
    // ~940 kB (~136 kB gzip). Raise the warning threshold so it flags real growth beyond those.
    chunkSizeWarningLimit: 1000,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Instantiates the Jolt WASM module once per test file, before its tests run.
    setupFiles: ['src/sim/testing/setup-jolt.ts'],
    // Many physics tests step a world for seconds of sim time and take 1–3 s alone, which is too
    // close to Vitest's 5 s default when the parallel suite shares a busy machine (#103). Machine
    // speed must not fail the gate (physics-testing skill), so the default is 30 s. Long-running
    // tests still set their own, larger timeouts.
    testTimeout: 30_000,
  },
});
