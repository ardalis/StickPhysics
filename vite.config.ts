import { defineConfig } from 'vitest/config';

// Served from https://<owner>.github.io/StickPhysics/ on GitHub Pages, so every asset URL
// must be prefixed with the repository name. The dev server and preview use the same base.
export default defineConfig({
  base: '/StickPhysics/',
  build: {
    target: 'es2022',
    // Three.js's WebGLRenderer alone is ~500 kB minified (~130 kB gzip), and Jolt's Emscripten
    // glue (the lazy-loaded `sim` chunk; the WASM itself is a separate asset) is ~940 kB
    // (~136 kB gzip). Raise the warning threshold so it flags real growth beyond those.
    chunkSizeWarningLimit: 1000,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    // Instantiates the Jolt WASM module once per test file, before its tests run.
    setupFiles: ['src/sim/testing/setup-jolt.ts'],
  },
});
