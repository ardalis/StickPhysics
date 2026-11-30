import { execFileSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { defineConfig, devices } from '@playwright/test';

// Every run serves its own build on its own port (#45). Several worktrees run e2e on one machine
// at once; with a fixed port and server reuse, a run would silently test another checkout's build.
//
// - `E2E_PORT` if set. Otherwise 4173 on CI (one run per runner). Otherwise a free port from the
//   OS. Playwright loads this file in the runner and again in each worker, so the runner stores
//   the port it picked in `process.env.E2E_PORT`, and the workers (which inherit the runner's
//   environment) read that instead of picking their own.
// - No server reuse unless `E2E_REUSE_SERVER=1`, which needs an explicit `E2E_PORT`. Without
//   reuse, a port that is already taken fails the run before any test starts.
// - Either way, e2e/support/global-setup.ts checks that the served page's build id matches this
//   checkout's dist/index.html, and fails the run if it does not.
// - Everything uses 127.0.0.1, not `localhost`, so the port probe, `vite preview` and the tests
//   all use one address family (on Windows `localhost` resolves to ::1 first).
const REUSE_SERVER = process.env.E2E_REUSE_SERVER === '1';
if (REUSE_SERVER && !process.env.E2E_PORT) {
  throw new Error(
    'E2E_REUSE_SERVER=1 needs E2E_PORT: the port of the `npm run preview` server to reuse.',
  );
}
process.env.E2E_PORT ??= process.env.CI ? '4173' : String(freePort());
const PORT = Number(process.env.E2E_PORT);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65_535) {
  throw new Error(`E2E_PORT must be a TCP port number, not '${process.env.E2E_PORT}'.`);
}
const HOST = '127.0.0.1';
const BASE_URL = `http://${HOST}:${PORT}/StickPhysics/`;

/**
 * Asks the OS for an unused port. The config is loaded synchronously, so this runs a short child
 * Node process that listens on port 0 and prints the port it got. Another process could still take
 * the port before `vite preview` binds it. If it is already there when Playwright starts, the
 * run fails with "already used"; if it arrives while `npm run build` runs, Playwright's readiness
 * poll sees it, and the build-id check in global setup fails the run.
 */
function freePort(): number {
  const script =
    "const s = require('node:net').createServer();" +
    "s.listen(0, '127.0.0.1', () => { process.stdout.write(String(s.address().port)); s.close(); });";
  return Number(execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' }));
}

// Headless Chromium draws WebGL in software (SwiftShader), in each browser's GPU process. A page
// that draws every frame keeps about 2 logical CPUs busy, so Playwright's default (half the
// logical CPUs) saturates the machine and the Jolt WASM compile starves: on 20 threads, engine
// start took about 12 s at 10 workers but 1.5 s at 5 (#39). Since #44 the scene renders on demand:
// it draws nothing while the engine loads (10-worker engine start: 2.0–2.3 s mean, was 10–11 s)
// or while paused. But the demo scenes start playing and draw every simulated frame, so most of a
// test still renders: the full suite took 26.6 s at 10 workers and 28.3 s at 5. That gain is too
// small to give up the headroom for other work on the machine, so locally the cap stays at one
// worker per 4 logical CPUs. CI keeps the default (2 on GitHub's 4-vCPU runners), which has
// passed without retries. `--workers=N` overrides either.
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
  globalSetup: './e2e/support/global-setup.ts',
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `npm run build && npm run preview -- --host ${HOST} --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: REUSE_SERVER,
    timeout: 120_000,
  },
});
