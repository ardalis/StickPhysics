import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { FullConfig } from '@playwright/test';
import { E2E_DIST_ROOT_PATH, isRunDir, runDirPid, runDistDir } from './dist-dir';

// Fails the run when the server under test is not serving this checkout's build (#45).
// Playwright starts the `webServer` and waits for its URL before global setup runs.
// The local build is the one this run made and serves (`E2E_DIST_DIR`, #53).

/** Matches vite.config.ts, which stamps each production build with a random id. */
const BUILD_ID = /<meta\s+name="stickphysics-build"\s+content="([^"]+)"/;

/** How long to wait for the served page; locally there is no global timeout to stop a hang. */
const FETCH_TIMEOUT_MS = 10_000;

export default async function globalSetup(config: FullConfig): Promise<void> {
  await pruneStaleRunDirs();

  const distIndex = join(runDistDir(), 'index.html');
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) throw new Error('playwright.config.ts must set use.baseURL.');
  const reusing = process.env.E2E_REUSE_SERVER === '1';
  const otherServer = reusing
    ? 'Rebuild and restart the preview server on E2E_PORT, or unset E2E_REUSE_SERVER.'
    : 'Another process took the port while this run was building; run the tests again.';

  let localHtml: string;
  try {
    localHtml = await readFile(distIndex, 'utf8');
  } catch (error) {
    throw new Error(
      `Cannot read ${distIndex}, so the served build cannot be checked. ${otherServer}`,
      { cause: error },
    );
  }
  const local = BUILD_ID.exec(localHtml)?.[1];
  if (!local) {
    throw new Error(
      `${distIndex} has no build-id meta tag; run the tests again (or, when reusing, rebuild with \`npm run build\`).`,
    );
  }

  const response = await fetch(baseURL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${baseURL} answered ${response.status}.`);
  const served = BUILD_ID.exec(await response.text())?.[1];

  if (served !== local) {
    throw new Error(
      `The server at ${baseURL} is not serving this checkout's build: it reports build id ` +
        `'${served ?? 'none'}', but ${distIndex} has '${local}'. ${otherServer}`,
    );
  }
}

/**
 * Deletes `.e2e-dist` run directories whose runner process has exited: runs that were killed, or
 * whose server failed to start, never reach global teardown.
 */
async function pruneStaleRunDirs(): Promise<void> {
  let names: string[];
  try {
    names = await readdir(E2E_DIST_ROOT_PATH);
  } catch {
    return; // No `.e2e-dist` yet (CI, or reuse).
  }
  const own = runDistDir();
  for (const name of names) {
    const dir = join(E2E_DIST_ROOT_PATH, name);
    const pid = runDirPid(dir);
    if (dir === own || !isRunDir(dir) || pid === undefined || isAlive(pid)) continue;
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    } catch {
      // Another run pruned it first, or a file is locked; the next run tries again.
    }
  }
}

/** Signal 0 checks that a process exists without touching it. EPERM means it exists. */
function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}
