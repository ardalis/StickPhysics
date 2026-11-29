import { defineConfig } from 'vitest/config';

// Served from https://<owner>.github.io/StickPhysics/ on GitHub Pages, so every asset URL
// must be prefixed with the repository name. The dev server and preview use the same base.
export default defineConfig({
  base: '/StickPhysics/',
  build: {
    target: 'es2022',
    // Three.js's WebGLRenderer alone is ~500 kB minified (~130 kB gzip). Raise the warning
    // threshold so it flags real growth rather than the baseline renderer.
    chunkSizeWarningLimit: 700,
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
  },
});
