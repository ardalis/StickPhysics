import { availableParallelism } from 'node:os';
import { defineConfig, devices } from '@playwright/test';

const PORT = 4173;
const BASE_URL = `http://localhost:${PORT}/StickPhysics/`;

// Headless Chromium draws WebGL in software (SwiftShader), and the scene redraws every frame, so
// each worker's GPU process keeps about 2 logical CPUs busy. Playwright's default (half the
// logical CPUs) therefore saturates the machine, and the Jolt WASM compile starves: on 20 threads,
// engine start took about 12 s at 10 workers but 1.5 s at 5 (#39). Physics and the WASM download
// are not the bottleneck. Locally, allow one worker per 4 logical CPUs. CI keeps the default (2 on
// GitHub's 4-vCPU runners). That is at the edge by this estimate, but CI has passed without
// retries; rendering on demand (#44) is the real fix. `--workers=N` overrides either.
const LOCAL_WORKERS = Math.max(1, Math.floor(availableParallelism() / 4));

// E2E tests run against the production build (`vite preview`) so they exercise the same
// `/StickPhysics/` base path that GitHub Pages serves.
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  ...(!process.env.CI && { workers: LOCAL_WORKERS }),
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npm run build && npm run preview -- --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
