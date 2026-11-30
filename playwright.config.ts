import { execFileSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { defineConfig, devices } from '@playwright/test';
import { E2E_DIST_ROOT } from './e2e/support/dist-dir';
import { WELCOME_SEEN_KEY } from './src/ui/first-visit';

// Every run serves its own build on its own port (#45). Several worktrees run e2e on one machine
// at once; with a fixed port and server reuse, a run would silently test another checkout's build.
//
// - `E2E_PORT` if set. Otherwise 4173 on CI (one run per runner). Otherwise a free port from the
//   OS. Playwright loads this file in the runner and again in each worker, so the runner stores
//   the port it picked in `process.env.E2E_PORT`, and the workers (which inherit the runner's
//   environment) read that instead of picking their own.
// - No server reuse unless `E2E_REUSE_SERVER=1`, which needs an explicit `E2E_PORT`. Without
//   reuse, a port that is already taken fails the run before any test starts.
// - Either way, e2e/support/global-setup.ts checks that the served page's build id matches the
//   index.html this run built (in `E2E_DIST_DIR`), and fails the run if it does not.
// - Each local run also builds into and serves its own directory, `.e2e-dist/<port>-<pid>` (#53),
//   so two runs in the same checkout (VS Code and a terminal, say) never rebuild each other's
//   files. Keyed by pid as well as port: two runs pinned to one `E2E_PORT` both build before the
//   second fails on the taken port. CI (one run per runner) and server reuse (a `npm run preview`
//   serves `dist`) use `dist`. Shared with the workers through `process.env.E2E_DIST_DIR`, like
//   the port. global-teardown.ts deletes the directory; global setup also deletes those whose
//   runner process has exited (killed runs, or runs whose server never started).
// - Vite 8 allows one `vite build` and one `vite preview` per project at a time (its "command
//   lock"), so a second run in the same checkout would fail to start its server. Runs with their
//   own directory pass `--bypass-lock`; they share nothing the lock protects.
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
process.env.E2E_DIST_DIR ??=
  process.env.CI || REUSE_SERVER ? 'dist' : `${E2E_DIST_ROOT}/${PORT}-${process.pid}`;
const DIST_DIR = process.env.E2E_DIST_DIR;
// The variable only carries the runner's choice to the workers. `vite build` empties its outDir
// and the value goes into a shell command unquoted, so accept nothing else.
const RUN_DIR_PREFIX = `${E2E_DIST_ROOT}/`;
const isRunDirName = (dir: string) =>
  dir.startsWith(RUN_DIR_PREFIX) && /^[\w-]+$/.test(dir.slice(RUN_DIR_PREFIX.length));
if (DIST_DIR !== 'dist' && !isRunDirName(DIST_DIR)) {
  throw new Error(`E2E_DIST_DIR must be 'dist' or '${E2E_DIST_ROOT}/<name>', not '${DIST_DIR}'.`);
}
const BYPASS_LOCK = DIST_DIR === 'dist' ? '' : ' --bypass-lock';
// Playwright empties `outputDir` when a run starts, so two local runs in one checkout sharing
// `test-results/` would delete each other's traces and screenshots (#60). Runs with their own
// build directory also get their own artifacts directory, named the same way. CI keeps the
// default (`test-results/`). Local runs use the `list` reporter, so there is no HTML report folder
// to separate. Old per-run folders are left for debugging; `test-results/` is gitignored.
const OUTPUT_DIR =
  DIST_DIR === 'dist' ? undefined : `test-results/${DIST_DIR.slice(RUN_DIR_PREFIX.length)}`;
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
// or while paused. Since #58 a playing scene also stops drawing once nothing moves visibly, so
// only the moments a stick falls, bends or flies cost rendering. Re-measured then (43 tests, 20
// threads, other worktrees busy on the machine): 43 s at 5 workers against 66–108 s without #58,
// and 40–60 s at 10 workers (without #58: 53–66 s, one failure). 10 workers gains nothing over 5,
// so locally the cap stays at one worker per 4 logical CPUs. CI keeps the default (2 on GitHub's
// 4-vCPU runners), which has passed without retries. `--workers=N` overrides either.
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
  globalTeardown: './e2e/support/global-teardown.ts',
  ...(OUTPUT_DIR && { outputDir: OUTPUT_DIR }),
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    // Every spec starts as a returning visitor, so the first-visit welcome dialog (#112) never
    // covers the page; e2e/help.spec.ts clears this to test the first visit.
    storageState: {
      cookies: [],
      origins: [
        {
          origin: `http://${HOST}:${PORT}`,
          localStorage: [{ name: WELCOME_SEEN_KEY, value: '1' }],
        },
      ],
    },
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] }, testIgnore: /mobile\.spec\.ts$/ },
    // Phones (#111): only the small mobile spec, in Chromium (the one browser CI installs) with
    // each phone's viewport, touch and device scale. Portrait and landscape.
    { name: 'mobile-portrait', use: { ...devices['Pixel 7'] }, testMatch: /mobile\.spec\.ts$/ },
    {
      name: 'mobile-landscape',
      use: { ...devices['iPhone 13 landscape'], defaultBrowserType: 'chromium' },
      testMatch: /mobile\.spec\.ts$/,
    },
  ],
  webServer: {
    command:
      `npm run build -- --outDir ${DIST_DIR}${BYPASS_LOCK} && ` +
      `npm run preview -- --outDir ${DIST_DIR}${BYPASS_LOCK} --host ${HOST} --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: REUSE_SERVER,
    timeout: 120_000,
  },
});
